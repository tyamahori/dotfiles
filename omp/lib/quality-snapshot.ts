import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { QualityFailure } from "./quality.ts";

const ROOT = "\0root";
const HEAD = "\0head";
const LIMIT = 128 * 1024;
const OUTPUT_LIMIT = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

function git(cwd: string, args: string[], allowed: number[] = [0]): string {
  const result = spawnSync(
    "/usr/bin/git",
    ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        HOME: "/dev/null",
        LC_ALL: "C",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  if (result.error || result.status === null || !allowed.includes(result.status)) {
    throw new Error("Unable to capture workspace Git state");
  }
  return decoder.decode(result.stdout);
}

function rootOf(cwd: string): string | undefined {
  const result = spawnSync("/usr/bin/git", ["--no-optional-locks", "rev-parse", "--show-toplevel"], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: "/dev/null",
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
    timeout: 5000,
    maxBuffer: 64 * 1024,
  });
  if (result.error || result.status === null) throw new Error("Unable to locate workspace Git root");
  if (result.status !== 0) {
    if (result.status === 128 && result.stderr.toString().includes("not a git repository")) return undefined;
    throw new Error("Unable to locate workspace Git root");
  }
  const root = decoder.decode(result.stdout).replace(/\n$/, "");
  if (!isAbsolute(root) || root.includes("\n")) throw new Error("Invalid workspace Git root");
  return root;
}

function inside(root: string, path: string): boolean {
  const name = relative(root, path);
  return name !== "" && name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name);
}

function sensitive(name: string): boolean {
  return name
    .split(/[\\/]/)
    .some(
      (part) =>
        /^\.env/i.test(part) ||
        /(?:^|[._-])(credentials?|secrets?|tokens?|passwords?|keys?|private[._-]?key|id_rsa|id_ed25519)(?:[._-]|$)/i.test(
          part,
        ) ||
        /\.(?:pem|key|p12|pfx|keystore)$/i.test(part) ||
        /^\.git$/i.test(part),
    );
}

function content(root: string, name: string): string | undefined {
  if (sensitive(name)) throw new Error("Sensitive workspace change cannot be inspected");
  const path = resolve(root, name);
  if (!inside(root, path)) throw new Error("Workspace path escapes its root");
  let current = root;
  for (const part of relative(root, path).split(sep)) {
    current = resolve(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error("Symlink workspace change cannot be inspected");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
  return readText(path);
}

function readText(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > LIMIT) throw new Error("Unsupported workspace change");
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size !== stat.size || buffer.subarray(0, size).includes(0)) throw new Error("Unsupported workspace change");
    return decoder.decode(buffer.subarray(0, size));
  } finally {
    closeSync(fd);
  }
}

function fingerprint(text: string | undefined): string {
  return text === undefined ? "deleted" : createHash("sha256").update(text).digest("hex");
}

function status(cwd: string): string[] {
  const output = git(cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
    "--",
    ".",
    ":(top,exclude).agent-msgs",
  ]);
  return output
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      if (entry.length < 4 || entry[2] !== " ") throw new Error("Invalid workspace Git status");
      return entry.slice(3);
    });
}

export function snapshot(cwd: string): Map<string, string> {
  const root = rootOf(cwd);
  if (!root) return new Map();
  const state = new Map<string, string>([
    [ROOT, root],
    [HEAD, git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], [0, 1]).trim()],
  ]);
  for (const name of status(cwd)) {
    try {
      state.set(name, fingerprint(content(root, name)));
    } catch {
      // Compare metadata without following or transmitting an unrelated binary, symlink or secret.
      const stat = lstatSync(resolve(root, name), { bigint: true, throwIfNoEntry: false });
      state.set(name, stat ? `opaque:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}` : "opaque:missing");
    }
  }
  return state;
}

function committed(cwd: string, before: Map<string, string>, after: Map<string, string>): string[] {
  const oldHead = before.get(HEAD);
  const newHead = after.get(HEAD);
  if (oldHead === newHead) return [];
  if (oldHead === undefined || !newHead) throw new Error("Cannot compare workspace revisions");
  const base = oldHead || git(cwd, ["hash-object", "-t", "tree", "--stdin"]).trim();
  return git(cwd, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--name-only",
    "-z",
    base,
    newHead,
    "--",
    ".",
  ])
    .split("\0")
    .filter(Boolean);
}

function ignored(root: string, name: string) {
  return git(root, ["check-ignore", "--", `./${name}`], [0, 1]) !== "";
}

const threshold = "model_post_turn_compact_threshold_percent";

function codexState(path: string) {
  if (path !== resolve(homedir(), ".codex/config.toml")) throw new QualityFailure("evidence/external_unverified");
  const text = readText(path);
  const config = Bun.TOML.parse(text);
  if (!Object.hasOwn(config, threshold)) return { value: "unset", rest: fingerprint(text) };
  const value = config[threshold];
  const line = /^[ \t]*model_post_turn_compact_threshold_percent[ \t]*=[ \t]*(\d{1,3})[ \t]*(?:\r?\n|$)/m;
  const match = line.exec(text);
  if (!match || value !== Number(match[1]) || value < 1 || value > 100) {
    throw new QualityFailure("evidence/external_unverified");
  }
  // Hash every other byte locally; a lookalike line inside a TOML string must not count.
  const rest = text.replace(line, "");
  if (Object.hasOwn(Bun.TOML.parse(rest), threshold)) throw new QualityFailure("evidence/external_unverified");
  return { value: String(value), rest: fingerprint(rest) };
}

function externalBaseline(path: string): string {
  // write creates missing directories only after tool_call.
  let parent = dirname(path);
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent);
  if (realpathSync(parent) !== parent) return "";
  const root = rootOf(parent);
  if (!root) {
    const { value, rest } = codexState(path);
    return `codex\0${value}\0${rest}`;
  }
  return gitBaseline(root, path);
}

function gitBaseline(root: string, path: string) {
  if (!inside(root, path)) return "";
  const name = relative(root, path);
  if (sensitive(name)) return "";
  if (git(root, ["status", "--porcelain", "--ignored", "--", `:(literal)${name}`])) return "";
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (!existing && ignored(root, name)) return "";
  const head = existing ? git(root, ["rev-parse", "--verify", "HEAD"]).trim() : "new";
  return `${root}\0${head}`;
}

// Only a successful, explicit edit can opt another worktree's file into review. Never scan its neighbors.
export function rememberExternal(cwd: string, before: Map<string, string>, edited: string[]) {
  for (const path of edited) {
    const absolute = resolve(cwd, path);
    const key = `\0external:${absolute}`;
    if (inside(cwd, absolute) || before.has(key)) continue;
    try {
      before.set(key, externalBaseline(absolute));
    } catch {
      // A tool_call error would veto the write. Refuse completion instead if it succeeds.
      before.set(key, "");
    }
  }
}

function patchFor(root: string, name: string, head: string) {
  const patch = git(root, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--unified=3",
    head,
    "--",
    `:(literal)${name}`,
  ]);
  if (patch.includes("\n@@ ") && !patch.includes("\nnew file mode ")) return patch;
}

function fileRecord(root: string, name: string, text: string | undefined, head?: string) {
  if (text === undefined) return `${name}: [deleted]`;
  const patch = head ? patchFor(root, name, head) : undefined;
  return `${name}:\n${patch ?? text}`;
}

function codexRecord(path: string, previous: string, rest: string) {
  const current = codexState(path);
  if (current.rest !== rest || current.value === previous || current.value === "unset") {
    throw new QualityFailure("evidence/external_unverified");
  }
  return `~/.codex/config.toml: ${threshold} = ${current.value} (was ${previous})`;
}

function externalRecord(path: string, baseline?: string) {
  if (!baseline) throw new QualityFailure("evidence/external_unverified", "Unverified edit outside cwd");
  const [root, head, rest] = baseline.split("\0");
  const parent = dirname(path);
  if (realpathSync(parent) !== parent) throw new QualityFailure("evidence/external_unverified");
  const currentRoot = rootOf(parent);
  if (root === "codex" && !currentRoot) return codexRecord(path, head, rest);
  if (currentRoot !== root) throw new Error("Workspace root changed");
  return externalGitRecord(root, relative(root, path), head);
}

function externalGitRecord(root: string, name: string, head: string) {
  if (head === "new" && ignored(root, name)) throw new Error("Ignored external file");
  const text = content(root, name);
  const label = `${basename(root)}/${name}`;
  if (text === undefined && head !== "new") return `${label}: [deleted]`;
  const change = head === "new" ? text : patchFor(root, name, head);
  if (change === undefined) throw new Error("No verifiable external patch");
  return `${label}:\n${change}`;
}

type Workspace = { root: string; base: string; before: Map<string, string>; after: Map<string, string> };

function currentText(workspace: Workspace, name: string) {
  const old = workspace.before.get(name);
  const current = workspace.after.get(name);
  if (old?.startsWith("opaque:") || current?.startsWith("opaque:")) throw new Error("Uninspectable workspace change");
  const text = content(workspace.root, name);
  if (text === undefined && !old && !current) throw new Error("Missing workspace evidence");
  return text;
}

function changedRecord(workspace: Workspace, name: string, edited: boolean) {
  const { root, base, before, after } = workspace;
  const path = resolve(root, name);
  if (!inside(base, path)) return externalRecord(path, before.get(`\0external:${path}`));
  const old = before.get(name);
  if (!edited && old !== undefined && old === after.get(name)) return;
  const text = currentText(workspace, name);
  if (!edited && old === fingerprint(text)) return;
  return fileRecord(root, name, text, old ? undefined : before.get(HEAD));
}

export function changes(
  cwd: string,
  before: Map<string, string>,
  after: Map<string, string>,
  edited: string[],
): string[] {
  // Git returns a physical root even when macOS gives the caller /var instead of /private/var.
  const base = realpathSync(cwd);
  const root = after.get(ROOT) ?? base;
  if (before.get(ROOT) !== after.get(ROOT)) throw new Error("Workspace Git root changed");
  const paths = new Set(
    [...before.keys(), ...after.keys(), ...committed(cwd, before, after)].filter((name) => !name.startsWith("\0")),
  );
  const explicitlyEdited = new Set(
    edited.map((path) => {
      const absolute = resolve(cwd, path);
      const physical = inside(cwd, absolute) ? resolve(base, relative(cwd, absolute)) : absolute;
      return relative(root, physical);
    }),
  );
  for (const name of explicitlyEdited) paths.add(name);
  const records: string[] = [];
  const workspace = { root, base, before, after };
  let total = 0;
  for (const name of paths) {
    const record = changedRecord(workspace, name, explicitlyEdited.has(name));
    if (!record) continue;
    total += Buffer.byteLength(record);
    if (total > OUTPUT_LIMIT) throw new Error("Workspace evidence is too large");
    records.push(record);
  }
  return records;
}
