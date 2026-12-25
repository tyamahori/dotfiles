import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { type FileRecord, QualityFailure, rejectPrivateKey, rejectRestricted } from "./quality.ts";

const ROOT = "\0root";
const HEAD = "\0head";
const LIMIT = 128 * 1024;
const OUTPUT_LIMIT = 1024 * 1024;
const GIT_LIMIT = 2 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
// Preserve a leading BOM in the bytes bound to the full lock verdict.
const lockDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function git(cwd: string, args: string[], allowed: number[] = [0], fileLimit?: number): string {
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
        GIT_NO_LAZY_FETCH: "1",
      },
      timeout: 5000,
      maxBuffer: fileLimit ?? GIT_LIMIT,
    },
  );
  if (fileLimit && (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS")
    throw new QualityFailure("evidence/file_oversized");
  if (result.error || result.status === null || !allowed.includes(result.status)) {
    throw new QualityFailure("evidence/git_failed");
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
  if (result.error || result.status === null) throw new QualityFailure("evidence/git_failed");
  if (result.status !== 0) {
    if (result.status === 128 && result.stderr.toString().includes("not a git repository")) return undefined;
    throw new QualityFailure("evidence/git_failed");
  }
  const root = decoder.decode(result.stdout).replace(/\n$/, "");
  if (!isAbsolute(root) || root.includes("\n")) throw new QualityFailure("evidence/git_failed");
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

function readLimit(path: string) {
  return basename(path) === "composer.lock" ? OUTPUT_LIMIT : LIMIT;
}

function readText(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Unsupported workspace change");
    if (stat.size > readLimit(path)) throw new QualityFailure("evidence/file_oversized");
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size !== stat.size || buffer.subarray(0, size).includes(0)) throw new Error("Unsupported workspace change");
    const utf8 = basename(path) === "composer.lock" ? lockDecoder : decoder;
    return utf8.decode(buffer.subarray(0, size));
  } finally {
    closeSync(fd);
  }
}

function fingerprint(text: string | undefined): string {
  return text === undefined ? "deleted" : createHash("sha256").update(text).digest("hex");
}

const excludedDir = ".agent-msgs";

function status(cwd: string): string[] {
  const output = git(cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
    "--",
    ".",
    `:(top,exclude)${excludedDir}`,
  ]);
  return output
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      if (entry.length < 4 || entry[2] !== " ") throw new QualityFailure("evidence/git_failed");
      return entry.slice(3);
    });
}

export class Snapshot extends Map<string, string> {
  // null proves absence before the first edit; undefined means no retained image.
  readonly originals = new Map<string, string | null | undefined>();
  private remaining = OUTPUT_LIMIT;

  remember(name: string, text: string | undefined) {
    if (text === undefined) {
      this.originals.set(name, name.startsWith(`${excludedDir}/`) ? null : undefined);
      return;
    }
    const bytes = Buffer.byteLength(text);
    const retain = bytes <= this.remaining;
    if (retain) this.remaining -= bytes;
    this.originals.set(name, retain ? text : undefined);
  }
}

export function snapshot(cwd: string, retainOriginals = true) {
  const state = new Snapshot();
  const root = rootOf(cwd);
  if (!root) return state;
  state.set(ROOT, root);
  state.set(HEAD, git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], [0, 1]).trim());
  for (const name of status(cwd)) {
    try {
      const text = content(root, name);
      state.set(name, fingerprint(text));
      if (retainOriginals) state.remember(name, text);
    } catch (error) {
      // Compare metadata without following or transmitting an unrelated binary, symlink or secret.
      const stat = lstatSync(resolve(root, name), { bigint: true, throwIfNoEntry: false });
      const reason = error instanceof QualityFailure ? error.code : "evidence/unreadable";
      const stamp = stat ? `${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}` : "missing";
      state.set(name, `opaque:${reason}:${stamp}`);
    }
  }
  return state;
}

// A command is only a hint to start watching. Read refs from this checkout, never from shell arguments.
export function trackingRefs(cwd: string) {
  const refs = git(cwd, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes/"]);
  const result = new Map<string, string>();
  for (const line of refs.trimEnd().split("\n")) {
    const [name, oid] = line.split(" ");
    if (oid) result.set(name, oid);
  }
  return result;
}

function lastUpdate(cwd: string, ref: string, head: string) {
  const entry = git(cwd, ["reflog", "show", "-1", "--format=%H%x00%gs", ref, "--"]).trimEnd();
  const [oid, reason] = entry.split("\0");
  return oid === head ? reason : undefined;
}

export type PushProof = {
  head: string;
  branch: string;
  ref: string;
  target: "origin (same branch)" | "configured upstream";
};

export function pushedHead(cwd: string, before: Map<string, string>): PushProof | undefined {
  const branch = git(cwd, ["symbolic-ref", "--quiet", "HEAD"], [0, 1]).trim();
  if (!branch.startsWith("refs/heads/")) return;
  const [head, upstream] = git(cwd, ["for-each-ref", "--format=%(objectname) %(upstream)", branch])
    .trimEnd()
    .split(" ");
  const origin = `refs/remotes/origin/${branch.slice("refs/heads/".length)}`;
  const after = trackingRefs(cwd);
  for (const ref of [origin, upstream]) {
    if (!ref?.startsWith("refs/remotes/") || before.get(ref) === head || after.get(ref) !== head) continue;
    if (lastUpdate(cwd, ref, head) === "update by push") {
      return { head, branch, ref, target: ref === origin ? "origin (same branch)" : "configured upstream" };
    }
  }
}

function stillPushed(cwd: string, head: string, push: PushProof) {
  if (push.head !== head || git(cwd, ["symbolic-ref", "--quiet", "HEAD"], [0, 1]).trim() !== push.branch) return false;
  const oid = git(cwd, ["rev-parse", "--quiet", "--verify", push.ref], [0, 1]).trim();
  return oid === head && lastUpdate(cwd, push.ref, head) === "update by push";
}

function workingTreeState(before: Snapshot, after: Snapshot) {
  let dirty = false;
  for (const [name, value] of after) {
    if (name.startsWith("\0")) continue;
    if (before.get(name) !== value) return "changed";
    dirty = true;
  }
  return dirty ? "preexisting" : "clean";
}

function committedHead(cwd: string, before: Snapshot, head: string) {
  return before.get(HEAD) !== head && /^commit(?: \([^)]+\))?:/.test(lastUpdate(cwd, "HEAD", head) ?? "");
}

export function gitEvidence(cwd: string, before: Snapshot, after: Snapshot, push?: PushProof) {
  const head = after.get(HEAD);
  // A pushed commit cannot substantiate a later edit left in the working tree.
  if (!head || (!push && before.get(HEAD) === head)) return;
  const state = workingTreeState(before, after);
  if (state === "changed") return;
  const facts: string[] = [];
  if (committedHead(cwd, before, head)) facts.push("Git commit recorded at current HEAD");
  if (push && stillPushed(cwd, head, push)) {
    facts.push(`Git push verified locally: ${push.target} tracking ref updated by push to current HEAD`);
  }
  if (!facts.length) return;
  if (state === "preexisting") facts.push("Pre-existing working tree changes remain outside this proof");
  return facts.join(". ");
}

function committed(cwd: string, before: Map<string, string>, after: Map<string, string>): string[] {
  const oldHead = before.get(HEAD);
  const newHead = after.get(HEAD);
  if (oldHead === newHead) return [];
  if (oldHead === undefined || !newHead) throw new QualityFailure("evidence/git_failed");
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

function rememberLocal(before: Snapshot, base: string, path: string) {
  const root = before.get(ROOT) ?? base;
  const name = relative(root, path);
  if (before.has(name) || before.originals.has(name)) return;
  // Tracked files must still include any shell changes made before the first editor call.
  try {
    if (before.has(ROOT) && !ignored(root, name)) {
      // status excludes this directory even without a repository ignore rule.
      if (!name.startsWith(`${excludedDir}/`)) return;
      const head = before.get(HEAD);
      if (head && git(root, ["ls-tree", "-z", head, "--", `:(literal)${name}`])) return;
    }
    before.remember(name, content(root, name));
  } catch {
    before.originals.set(name, undefined);
  }
}

// Only a successful, explicit edit can opt another worktree's file into review. Never scan its neighbors.
export function rememberEdits(cwd: string, before: Snapshot, edited: string[]) {
  if (!edited.length) return;
  const base = realpathSync(cwd);
  for (const path of edited) {
    const absolute = resolve(cwd, path);
    const physical = inside(cwd, absolute) ? resolve(base, relative(cwd, absolute)) : absolute;
    if (inside(base, physical)) {
      rememberLocal(before, base, physical);
      continue;
    }
    const key = `\0external:${absolute}`;
    if (before.has(key)) continue;
    try {
      before.set(key, externalBaseline(absolute));
    } catch {
      // A tool_call error would veto the write. Refuse completion instead if it succeeds.
      before.set(key, "");
    }
  }
}

function patchFor(root: string, name: string, head: string, text: string) {
  rejectPrivateKey(text);
  const patch = git(
    root,
    [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--unified=3",
      ...(basename(name) === "composer.lock" ? ["--text"] : []),
      head,
      "--",
      `:(literal)${name}`,
    ],
    [0],
    GIT_LIMIT,
  );
  if (patch.includes("\0")) throw new Error("Binary workspace patch");
  if (!patch.includes("\n@@ ") || patch.includes("\nnew file mode ")) return;
  rejectPrivateKey(git(root, ["cat-file", "blob", `${head}:${name}`], [0], readLimit(name)));
  return patch;
}

function localPatch(original: string, text: string) {
  // The key header may be outside the hunk on either side of the edit.
  rejectPrivateKey(original);
  rejectPrivateKey(text);
  if (original === text) return "[unchanged]";
  return Bun.diff.createPatch(original, text, { context: 3 });
}

// Keep every JSON token, including duplicate keys and exact numbers. An unquoted
// @N is unambiguous because it cannot occur outside a string in valid JSON.
function compactLock(text: string) {
  rejectRestricted(text);
  const lock: unknown = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
  if (!lock || typeof lock !== "object" || !("packages" in lock) || !Array.isArray(lock.packages))
    throw new Error("Invalid Composer lock");
  const seen = new Set<string>();
  const refs = new Map<string, number>();
  const json = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (token) => {
    if (!token.startsWith('"')) return "";
    const value = JSON.stringify(JSON.parse(token));
    if (value.length >= 8 && seen.has(value) && !refs.has(value)) refs.set(value, refs.size);
    seen.add(value);
    return value;
  });
  // Check the decoded spelling too, before references can separate a key from its value.
  rejectRestricted(json);
  const body = json.replace(/"(?:[^"\\]|\\.)*"/g, (value) => {
    const index = refs.get(value);
    return index === undefined ? value : `@${index}`;
  });
  const dictionary = [...refs.keys()].join(",");
  return `Composer lock SHA256 ${fingerprint(text)}; unquoted @N = strings[N] (zero-based)\nstrings=[${dictionary}]\n${body}`;
}

function sourceRecord(name: string, text: string, patch?: string): FileRecord {
  let body = patch || text;
  if (basename(name) === "composer.lock" && Buffer.byteLength(body) > LIMIT) {
    // A large patch must not turn into a full file exposing unrelated local content.
    if (patch) throw new QualityFailure("evidence/file_oversized", "Composer lock patch too large");
    body = compactLock(text);
    if (Buffer.byteLength(body) > LIMIT)
      throw new QualityFailure("evidence/file_oversized", "Composer lock evidence too large");
  }
  return { kind: patch ? "patch" : "full", text: `${name}:\n${body}` };
}

function fileRecord({ before, root }: Workspace, name: string, text: string | undefined): FileRecord {
  const original = before.originals.get(name);
  if (text === undefined) {
    if (original === null) return { kind: "deleted", text: `${name}: [absent before edit and at verification]` };
    return { kind: "deleted", text: `${name}: [deleted]` };
  }
  const head = before.has(name) ? undefined : before.get(HEAD);
  const patch = typeof original === "string" ? localPatch(original, text) : head && patchFor(root, name, head, text);
  return sourceRecord(name, text, patch);
}

function codexRecord(path: string, previous: string, rest: string) {
  const current = codexState(path);
  if (current.rest !== rest || current.value === previous || current.value === "unset") {
    throw new QualityFailure("evidence/external_unverified");
  }
  return { kind: "setting", text: `~/.codex/config.toml: ${threshold} = ${current.value} (was ${previous})` } as const;
}

function externalRecord(path: string, baseline?: string) {
  if (!baseline) throw new QualityFailure("evidence/external_unverified", "Unverified edit outside cwd");
  const [root, head, rest] = baseline.split("\0");
  const parent = dirname(path);
  try {
    if (realpathSync(parent) !== parent) throw new QualityFailure("evidence/external_unverified");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new QualityFailure("evidence/file_missing");
    throw error;
  }
  const currentRoot = rootOf(parent);
  if (root === "codex" && !currentRoot) return codexRecord(path, head, rest);
  if (currentRoot !== root) throw new QualityFailure("evidence/git_failed");
  return externalGitRecord(root, relative(root, path), head);
}

function externalGitRecord(root: string, name: string, head: string): FileRecord {
  if (head === "new" && ignored(root, name)) throw new Error("Ignored external file");
  const text = content(root, name);
  const label = `${basename(root)}/${name}`;
  if (text === undefined) {
    if (head === "new") throw new QualityFailure("evidence/file_missing");
    return { kind: "deleted", text: `${label}: [deleted]` };
  }
  const change = head === "new" ? text : patchFor(root, name, head, text);
  if (change === undefined) throw new Error("No verifiable external patch");
  return sourceRecord(label, text, head === "new" ? undefined : change);
}

type Workspace = { root: string; base: string; before: Snapshot; after: Map<string, string> };

function requireInspectable(stamp: string | undefined) {
  if (!stamp?.startsWith("opaque:")) return;
  if (stamp.startsWith("opaque:evidence/file_oversized:")) throw new QualityFailure("evidence/file_oversized");
  throw new QualityFailure("evidence/unreadable");
}

function verifyMissing({ before, after, root }: Workspace, name: string) {
  const original = before.originals.get(name);
  if (original === undefined) throw new QualityFailure("evidence/file_missing");
  if (original !== null) {
    if (name.startsWith(`${excludedDir}/`)) throw new QualityFailure("evidence/file_missing");
    return;
  }
  // A temporary file can disappear from disk but still be staged or committed.
  if (!after.has(ROOT)) return;
  const head = after.get(HEAD);
  const tree = head ? [`--with-tree=${head}`] : [];
  if (git(root, ["ls-files", "-z", ...tree, "--", `:(literal)${name}`]))
    throw new QualityFailure("evidence/file_missing");
}

function currentText(workspace: Workspace, name: string) {
  const old = workspace.before.get(name);
  const current = workspace.after.get(name);
  requireInspectable(old);
  requireInspectable(current);
  const text = content(workspace.root, name);
  if (text === undefined && !old && !current) verifyMissing(workspace, name);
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
  return fileRecord(workspace, name, text);
}

export function changes(cwd: string, before: Snapshot, after: Map<string, string>, edited: string[]) {
  // Git returns a physical root even when macOS gives the caller /var instead of /private/var.
  const base = realpathSync(cwd);
  const root = after.get(ROOT) ?? base;
  if (before.get(ROOT) !== after.get(ROOT)) throw new QualityFailure("evidence/git_failed");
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
  const records: FileRecord[] = [];
  const workspace = { root, base, before, after };
  let total = 0;
  for (const name of paths) {
    const record = changedRecord(workspace, name, explicitlyEdited.has(name));
    if (!record) continue;
    total += Buffer.byteLength(record.text);
    if (total > OUTPUT_LIMIT) throw new QualityFailure("evidence/total_oversized");
    records.push(record);
  }
  return records;
}
