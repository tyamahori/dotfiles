import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { developerRelease } from "./developer-releases";
import { gitRelease } from "./git-releases";
import { verifyGitSource } from "./git-signatures";
import { verifyGitTransport } from "./git-transport";
import { goplsVersion } from "./gopls-release";
import { releaseFeed } from "./release-feeds";
import { type Pin, type Platform, json, nixpkgsAuthConfig, stable, versions, withGitHubAuth } from "./release-http";
import { cask, googleMetadata } from "./release-vendors";

const groups = ["git", "runtimes", "developer", "cli", "mac-tools"];

const features = ["--extra-experimental-features", "nix-command flakes"];
type Pins = Record<string, Pin>;
type Project = { root: string; profile: string; platform: Platform; arch: string; snapshot?: string };
const probes: Record<string, [string, string]> = {
  harfbuzz: ["hb-shape", "--version"],
  poppler: ["pdftotext", "-v"],
  ffmpeg: ["ffmpeg", "-version"],
  duckdb: ["duckdb", "-version"],
  gwscli: ["gwscli", "version"],
  go: ["go", "version"],
  dlv: ["dlv", "version"],
  gopls: ["gopls", "version"],
  gitleaks: ["gitleaks", "version"],
};

function files(dir: string, prefix = ""): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) for (const [key, value] of files(dir, name)) result.set(key, value);
    else if (entry.isFile()) result.set(name, readFileSync(join(dir, name), "utf8"));
    else throw new Error(`Unexpected non-file in Nix tree: ${name}`);
  }
  return result;
}

function sameTree(dir: string, before: Map<string, string>) {
  const now = files(dir);
  return now.size === before.size && [...before].every(([name, value]) => now.get(name) === value);
}

function pinFile(dir: string, { platform, arch }: Project) {
  if (platform === "darwin" && arch !== "arm64") return;
  if (["git", "runtimes", "developer"].includes(dir)) {
    if (!["arm64", "x64"].includes(arch)) return;
    return dir === "git" ? "pins.json" : `${arch === "arm64" ? "aarch64" : "x86_64"}-${platform}.json`;
  }
  if (arch !== "arm64" || (dir === "mac-tools" && platform !== "darwin")) return;
  return `${platform}.json`;
}

function serialize(pins: Pins) {
  const lines = Object.entries(pins).map(([name, pin]) => {
    const fields = Object.entries(pin).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    return `  ${JSON.stringify(name)}: { ${fields.join(", ")} }`;
  });
  return `{\n${lines.join(",\n")}\n}\n`;
}

function upstream(project: Project, dir: string, name: string, current: Pin) {
  if (dir === "git") return gitRelease(name);
  if (dir === "developer") return developerRelease(name, project, current);
  return releaseFeed(name, project.platform, current);
}

function newer(dir: string, name: string, current: Pin, pin: Pin) {
  if (!stable(pin.version)) throw new Error(`${name}: invalid stable version`);
  const order = versions.compare(pin.version, current.version);
  if (dir === "git" && order < 0) throw new Error(`${name}: upstream is older than ${current.version}`);
  if (!order && pin.hash !== current.hash) throw new Error(`${name}: checksum changed for ${current.version}`);
  return order > 0;
}

async function prepare(stage: string, project: Project, dir: string, path: string) {
  const pins: Pins = JSON.parse(readFileSync(path, "utf8"));
  const updates = await Promise.all(
    Object.entries(pins).map(async ([name, current]) => {
      const pin = await upstream(project, dir, name, current);
      return newer(dir, name, current, pin) ? { name, pin } : undefined;
    }),
  );
  const selected = updates.filter((update) => update !== undefined);
  if (dir === "git")
    for (const { name, pin } of selected) if (name !== "cacert") await verifyGitSource(name, pin, stage);
  for (const { name, pin } of selected) pins[name] = pin;
  if (selected.length) writeFileSync(path, serialize(pins));
  return { pins, changed: selected.length > 0 };
}

function nix(args: string[], options: { capture?: boolean } = {}) {
  const input = args[0] === "flake" && args[1] === "update" ? nixpkgsAuthConfig() : undefined;
  return execFileSync("nix", [...args, ...features], {
    encoding: "utf8",
    input,
    env: input ? { ...process.env, NIX_CONFIG: `${process.env.NIX_CONFIG ?? ""}\ninclude /dev/stdin` } : undefined,
    stdio: options.capture ? ["ignore", "pipe", "inherit"] : [input ? "pipe" : "inherit", "inherit", "inherit"],
  })?.trim();
}

function build(stage: string, attr: string) {
  const output = nix(["build", "--no-link", "--print-out-paths", "--no-update-lock-file", `path:${stage}#${attr}`], {
    capture: true,
  });
  if (!output) throw new Error(`No output for ${attr}`);
  return output;
}

function probe(output: string, name: string, pins: Pins, home: string) {
  const { version } = pins[name];
  const [command, arg] = probes[name] ?? [name, "--version"];
  const exe = join(output, "bin", command);
  const result = Bun.spawnSync([exe, arg], {
    cwd: home,
    timeout: 30_000,
    env: { HOME: home, PATH: `${output}/bin:/usr/bin:/bin`, DOTNET_CLI_TELEMETRY_OPTOUT: "1", NO_COLOR: "1" },
  });
  const text = `${result.stdout}\n${result.stderr}`;
  const reported = name === "sonar" ? version.split(".").slice(0, 3).join(".") : version;
  if (name === "composer" && /PHP version ([\d.]+)/.exec(text)?.[1] !== pins.php.version)
    throw new Error(`Composer does not use PHP ${pins.php.version}: ${text.slice(0, 300)}`);
  if (!result.success || text.match(/\d+(?:\.\d+)+/)?.[0] !== reported)
    throw new Error(`${command} ${arg}: expected ${version}, got ${text.slice(0, 300)}`);
  return [command, realpathSync(exe)] as const;
}

function recipeInput(dir: string, changed: boolean) {
  if (dir === "git") return "gitPkgs";
  if (dir === "mac-tools") return "macPkgs";
  if (dir === "runtimes" && changed) return "runtimesPkgs";
}

async function verifyGroup(stage: string, home: string, project: Project, dir: string) {
  const file = pinFile(dir, project);
  if (!file) return [];
  const path = join(stage, dir, file);
  const lock = join(stage, "flake.lock");
  const previous = readFileSync(lock);
  const original = readFileSync(path);
  try {
    const { pins, changed } = await prepare(stage, project, dir, path);
    const input = recipeInput(dir, changed);
    const recipeChanged = input && refreshInput(stage, input);
    if (!changed && !recipeChanged) return [];
    const output = build(stage, dir === "mac-tools" ? "tools" : dir);
    if (dir === "git") {
      const git = probe(output, "git", pins, home);
      verifyGitTransport(output, build(stage, "curl^bin"), pins, home);
      return [git];
    }
    return Object.keys(pins).map((name) => probe(output, name, pins, home));
  } catch (error) {
    writeFileSync(lock, previous);
    writeFileSync(path, original);
    throw error;
  }
}

function verify(stage: string, binaries: Map<string, string>, home: string) {
  const output = build(stage, "default");
  const jq = Bun.spawnSync([join(output, "bin/jq"), "--version"], {
    cwd: home,
    timeout: 30_000,
    env: { HOME: home, PATH: `${output}/bin:/usr/bin:/bin` },
  });
  if (!jq.success) throw new Error("Candidate jq probe failed");
  for (const [name, path] of binaries) {
    if (realpathSync(join(output, "bin", name)) !== path)
      throw new Error(`Candidate does not contain verified ${name}`);
  }
  return output;
}

function checkEdits(root: string, before: Map<string, string>, edits: string[]) {
  for (const file of edits) {
    if (!existsSync(join(root, file)) || readFileSync(join(root, file), "utf8") !== before.get(file))
      throw new Error(`Conflicting release edits: ${file}`);
  }
}

type Edit = { file: string; before: string; after: string };
type Written = Edit & { root: string };

function restoreProfile(profile: string, old: string) {
  if (readlinkSync(profile) === old) return;
  const version = /-(\d+)-link$/.exec(old)?.[1];
  if (!version) throw new Error(`Invalid previous Nix generation: ${old}`);
  nix(["profile", "rollback", "--profile", profile, "--to", version]);
  if (readlinkSync(profile) !== old) throw new Error("Profile rollback did not restore previous generation");
}

function restore(written: Written[], profile: string, old: string, error: unknown): never {
  const failures: unknown[] = [error];
  for (const edit of written.reverse()) {
    try {
      const path = join(edit.root, edit.file);
      const current = readFileSync(path, "utf8");
      if (current !== edit.after && current !== edit.before)
        throw new Error(`Cannot restore concurrently edited ${edit.file}`);
      writeFileSync(path, edit.before);
    } catch (failure) {
      failures.push(failure);
    }
  }
  try {
    restoreProfile(profile, old);
  } catch (failure) {
    failures.push(failure);
  }
  if (failures.length > 1) throw new AggregateError(failures, "Nix rollback failed");
  throw error;
}

function publish(project: Project, before: Map<string, string>, edits: Edit[], written: Written[]) {
  if (!sameTree(project.root, before)) throw new Error("Nix tree changed during activation");
  if (project.snapshot)
    checkEdits(
      project.snapshot,
      before,
      edits.map((edit) => edit.file),
    );
  for (const root of [project.root, ...(project.snapshot ? [project.snapshot] : [])]) {
    for (const edit of edits) {
      checkEdits(root, before, [edit.file]);
      written.push({ ...edit, root });
      writeFileSync(join(root, edit.file), edit.after);
    }
  }
}

function releaseEdits(before: Map<string, string>, staged: Map<string, string>) {
  const edits: Edit[] = [];
  for (const [file, after] of staged) {
    const original = before.get(file);
    if (original === undefined) throw new Error(`Unexpected new file: ${file}`);
    if (original !== after) edits.push({ file, before: original, after });
  }
  return edits;
}

// An earlier update may have succeeded locally without permission to publish.
function releaseReceipt(project: Project, edits: Edit[]) {
  const path = `${project.profile}.releases.json`;
  const receipt: Record<string, string> = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  for (const edit of edits) {
    const key = join(project.root, edit.file);
    if (!project.snapshot && receipt[key] !== Bun.SHA256.hash(edit.before, "hex")) {
      const committed = execFileSync("git", ["show", `HEAD:nix/${edit.file}`], {
        cwd: dirname(project.root),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (committed !== edit.before)
        throw new Error(`Uncommitted release edits: ${edit.file}. Review and commit your changes before updating.`);
    }
    receipt[key] = Bun.SHA256.hash(edit.after, "hex");
  }
  return () => {
    const temp = `${path}.${process.pid}`;
    writeFileSync(temp, JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  };
}

function activate(
  project: Project,
  before: Map<string, string>,
  candidate: { after: Map<string, string>; output: string; generation: string },
) {
  const edits = releaseEdits(before, candidate.after);
  if (!sameTree(project.root, before)) throw new Error("Nix tree changed during build");
  if (project.snapshot)
    checkEdits(
      project.snapshot,
      before,
      edits.map((edit) => edit.file),
    );
  const saveReceipt = edits.length ? releaseReceipt(project, edits) : undefined;
  const old = candidate.generation;
  if (readlinkSync(project.profile) !== old) throw new Error("Profile changed during build");
  const written: Written[] = [];
  try {
    nix(["build", "--profile", project.profile, "--no-link", candidate.output]);
    if (realpathSync(project.profile) !== realpathSync(candidate.output))
      throw new Error("Nix did not activate verified output");
    publish(project, before, edits, written);
    saveReceipt?.();
  } catch (error) {
    restore(written, project.profile, old, error);
  }
}

function refreshInput(stage: string, input: string) {
  const path = join(stage, "flake.lock");
  const before = readFileSync(path, "utf8");
  nix(["flake", "update", input, "--flake", `path:${stage}`]);
  const after = readFileSync(path, "utf8");
  if (before === after) return false;
  type Lock = { nodes: Record<string, { locked: { lastModified: number } }> };
  const previous: Lock = JSON.parse(before);
  const current: Lock = JSON.parse(after);
  const next = current.nodes[input].locked.lastModified;
  const old = previous.nodes[input].locked.lastModified;
  current.nodes[input] = previous.nodes[input];
  if (JSON.stringify(current) !== JSON.stringify(previous))
    throw new Error(`Unexpected input change updating ${input}`);
  // A mirror can lag a revision another host already verified.
  if (next > old) return true;
  console.warn(`Keeping newer ${input} recipe`);
  writeFileSync(path, before);
  return false;
}

async function verifyGroups(stage: string, home: string, project: Project, errors: Error[]) {
  const binaries = new Map<string, string>();
  for (const dir of groups) {
    try {
      const verified = await verifyGroup(stage, home, project, dir);
      for (const [command, path] of verified) binaries.set(command, path);
    } catch (error) {
      errors.push(new Error(`${dir}: ${error}`));
    }
  }
  return binaries;
}

export async function updateReleases(project: Project) {
  const generation = readlinkSync(project.profile);
  const before = files(project.root);
  // Nix rejects path: flakes under symlinks such as macOS's /var.
  const stage = mkdtempSync(join(realpathSync(tmpdir()), "nix-release-"));
  const home = mkdtempSync(join(tmpdir(), "nix-probe-"));
  try {
    cpSync(project.root, stage, { recursive: true });
    const errors: Error[] = [];
    const lock = before.get("flake.lock");
    if (!lock) throw new Error("Missing Nix input lock");
    const binaries = await withGitHubAuth(() => {
      try {
        refreshInput(stage, "nixpkgs");
      } catch (error) {
        writeFileSync(join(stage, "flake.lock"), lock);
        errors.push(new Error(`nixpkgs: ${error}`));
      }
      return verifyGroups(stage, home, project, errors);
    });
    const after = files(stage);
    const output = verify(stage, binaries, home);
    activate(project, before, { after, output, generation });
    if (errors.length) throw new AggregateError(errors, errors.map((error) => error.message).join("\n"));
  } finally {
    rmSync(stage, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

// Stop before Go vendoring, binary downloads and signature checks.
async function candidateVersion(project: Project, dir: string, name: string, current: Pin) {
  if (name === "gopls" || (name === "session-manager-plugin" && project.platform === "linux")) {
    const version = name === "gopls" ? await goplsVersion() : (await cask(name)).version;
    return versions.compare(version, current.version) > 0 ? version : current.version;
  }
  const pin =
    name === "gwscli"
      ? await googleMetadata(project.platform, project.arch)
      : await upstream(project, dir, name, current);
  return newer(dir, name, current, pin) ? pin.version : current.version;
}

async function checkPins(project: Project, dir: string, pins: Pins) {
  const results = await Promise.all(
    Object.entries(pins).map(async ([name, current]) => {
      try {
        if (!stable(current.version)) throw new Error("invalid current pin");
        const candidate = await candidateVersion(project, dir, name, current);
        return { name, current, candidate };
      } catch (error) {
        // Feed diagnostics can include untrusted release tags and URLs.
        const reason =
          error instanceof Error ? error.message.slice(0, 300).replace(/[^\x20-\x7e]/g, "?") : "unknown error";
        return { name, current, reason };
      }
    }),
  );
  for (const { name, current, candidate, reason } of results) {
    if (candidate) console.log(`${dir}/${name}: ${current.version} -> ${candidate}`);
    else {
      console.error(`${dir}/${name}: release check failed: ${reason}`);
      process.exitCode = 1;
    }
  }
  return results.some(({ current, candidate }) => candidate && candidate !== current.version);
}

async function nixpkgsTip() {
  // All automatically refreshed inputs follow the same branch. Reading its tip
  // avoids evaluating fetched flakes or populating the user's Nix store.
  const { sha, commit } = await json<{ sha: string; commit: { committer: { date: string } } }>(
    "https://api.github.com/repos/NixOS/nixpkgs/commits/nixpkgs-unstable",
  );
  const date = commit?.committer?.date;
  if (typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha) || typeof date !== "string")
    throw new Error("Invalid nixpkgs revision");
  const timestamp = Date.parse(date) / 1000;
  if (!Number.isSafeInteger(timestamp)) throw new Error("Invalid nixpkgs commit date");
  return { sha, timestamp };
}

async function checkInputs(lock: string, selected: Set<string>) {
  const { sha, timestamp } = await nixpkgsTip();
  type Input = {
    original: { owner: string; repo: string; ref: string };
    locked: { rev: string; lastModified: number };
  };
  const { nodes }: { nodes: Record<string, Input> } = JSON.parse(lock);
  for (const input of selected) {
    const { original, locked } = nodes[input];
    if (original.owner !== "NixOS" || original.repo !== "nixpkgs" || original.ref !== "nixpkgs-unstable")
      throw new Error(`Unexpected source for ${input}`);
    if (!Number.isSafeInteger(locked.lastModified) || !/^[a-f0-9]{40}$/.test(locked.rev))
      throw new Error(`Invalid lock for ${input}`);
    const candidate = timestamp > locked.lastModified ? sha : locked.rev;
    console.log(`input/${input}: ${locked.rev} -> ${candidate}`);
  }
}

async function checkReleases(project: Project) {
  const stage = files(project.root);
  const inputs = new Set(["nixpkgs"]);
  for (const dir of groups) {
    const file = pinFile(dir, project);
    if (!file) continue;
    const text = stage.get(join(dir, file));
    if (!text) throw new Error(`Missing ${dir}/${file}`);
    const changed = await checkPins(project, dir, JSON.parse(text));
    const input = recipeInput(dir, changed);
    if (input) inputs.add(input);
  }
  const lock = stage.get("flake.lock");
  if (!lock) throw new Error("Missing Nix input lock");
  await checkInputs(lock, inputs);
  console.log("Other Nix inputs are not refreshed by this update.");
}

if (import.meta.main) {
  const platform = process.platform;
  if (platform !== "linux" && platform !== "darwin") throw new Error(`Unknown platform: ${platform}`);
  const home = process.env.HOME;
  if (!home) throw new Error("HOME is not set");
  const project: Project = {
    root: resolve(import.meta.dir, "../nix"),
    profile: join(home, ".local/state/nix/profiles/dotfiles"),
    platform,
    arch: process.arch,
  };
  const arg = process.argv[2];
  if (process.argv.length > 3 || (arg?.startsWith("-") && arg !== "--check"))
    throw new Error("usage: nix-releases.ts [--check | snapshot]");
  if (arg === "--check") await checkReleases(project);
  else await updateReleases({ ...project, snapshot: arg || undefined });
}
