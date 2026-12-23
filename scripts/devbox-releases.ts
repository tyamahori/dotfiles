import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { developerRelease } from "./developer-releases";
import { gitRelease } from "./git-releases";
import { verifyGitSource } from "./git-signatures";
import { verifyGitTransport } from "./git-transport";
import { releaseFeed } from "./release-feeds";
import { type Pin, type Platform, stable, versions } from "./release-http";

const nixFeatures = ["--extra-experimental-features", "nix-command flakes"];
type Pins = Record<string, Pin>;
type Project = { root: string; global: string; platform: Platform; arch: string; snapshot?: string };
type Edit = { file: string; before: string; after: string };
type Change = { dir: string; next: string; edits: Edit[]; binaries: Map<string, string> };
const probes: Record<string, [string, string]> = {
  harfbuzz: ["hb-shape", "--version"],
  poppler: ["pdftotext", "-v"],
  ffmpeg: ["ffmpeg", "-version"],
  duckdb: ["duckdb", "-version"],
  gwscli: ["gwscli", "version"],
  go: ["go", "version"],
  nodejs: ["node", "--version"],
  dlv: ["dlv", "version"],
  gopls: ["gopls", "version"],
  gitleaks: ["gitleaks", "version"],
};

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
  // Sonar's CLI omits the distribution build number.
  const reported = name === "sonar" ? version.split(".").slice(0, 3).join(".") : version;
  if (name === "composer" && /PHP version ([\d.]+)/.exec(text)?.[1] !== pins.php.version) {
    throw new Error(`Composer does not use PHP ${pins.php.version}: ${text.slice(0, 300)}`);
  }
  if (!result.success || text.match(/\d+(?:\.\d+)+/)?.[0] !== reported) {
    throw new Error(`${command} ${arg}: expected ${version}, got ${text.slice(0, 300)}`);
  }
  return [command, realpathSync(exe)] as const;
}

function buildOutput(dir: string, attr: string) {
  return execFileSync(
    "nix",
    ["build", ...nixFeatures, "--no-link", "--print-out-paths", "--no-update-lock-file", `path:${dir}#${attr}`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  ).trim();
}

function build(dir: string, attr: string, pins: Pins) {
  const home = mkdtempSync(join(tmpdir(), "devbox-probe-"));
  try {
    const output = buildOutput(dir, attr);
    if (attr === "git") {
      const git = probe(output, "git", pins, home);
      verifyGitTransport(output, buildOutput(dir, "curl^bin"), pins, home);
      return new Map([git]);
    }
    return new Map(Object.keys(pins).map((name) => probe(output, name, pins, home)));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function serialize(pins: Pins) {
  const lines = Object.entries(pins).map(([name, pin]) => {
    const fields = Object.entries(pin).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    return `  ${JSON.stringify(name)}: { ${fields.join(", ")} }`;
  });
  return `{\n${lines.join(",\n")}\n}\n`;
}

async function candidates(pins: Pins, project: Project, base: string, errors: Error[]) {
  const changes = await Promise.all(
    Object.entries(pins).map(async ([name, current]) => {
      try {
        let pin: Pin;
        if (base === "git") pin = await gitRelease(name);
        else if (base === "developer") pin = await developerRelease(name, project, current);
        else pin = await releaseFeed(name, project.platform, current);
        if (!stable(pin.version)) throw new Error("invalid stable version");
        const order = versions.compare(pin.version, current.version);
        if (base === "git" && order < 0) throw new Error(`upstream is older than ${current.version}`);
        if (!order && pin.hash !== current.hash) throw new Error(`checksum changed for ${current.version}`);
        if (order > 0) return { name, pin };
      } catch (error) {
        errors.push(new Error(`${name}: ${error}`));
      }
    }),
  );
  return changes.filter((change) => change !== undefined);
}

function refreshRecipes(stage: string, edits: Edit[]) {
  const file = "flake.lock";
  const path = join(stage, file);
  const before = readFileSync(path, "utf8");
  execFileSync("nix", ["flake", "update", "nixpkgs", "--flake", `path:${stage}`, ...nixFeatures], { stdio: "inherit" });
  const after = readFileSync(path, "utf8");
  if (JSON.parse(after).nodes.nixpkgs.locked.lastModified > JSON.parse(before).nodes.nixpkgs.locked.lastModified) {
    edits.push({ file, before, after });
  } else {
    writeFileSync(path, before);
  }
}

function pinFile(base: string, { platform, arch }: Project) {
  if (platform === "darwin" && arch !== "arm64") return;
  if (["runtimes", "developer", "git"].includes(base)) {
    if (!["arm64", "x64"].includes(arch)) return;
    if (base === "git") return "pins.json";
    return `${arch === "arm64" ? "aarch64" : "x86_64"}-${platform}.json`;
  }
  if (arch !== "arm64" || (base === "mac-tools" && platform !== "darwin")) return;
  return `${platform}.json`;
}

function verifyCandidates(
  target: { stage: string; attr: string; file: string; pins: Pins },
  updates: { name: string; pin: Pin }[],
  edits: Edit[],
  errors: Error[],
) {
  const { stage, attr, file, pins } = target;
  // Refresh the recipes and their runtime pins together, including Composer's PHP.
  const groups = attr === "runtimes" || attr === "git" ? [updates] : updates.map((update) => [update]);
  let binaries: Map<string, string> | undefined;
  for (const group of groups) {
    const candidate = { ...pins };
    for (const { name, pin } of group) candidate[name] = pin;
    try {
      if (attr === "runtimes") refreshRecipes(stage, edits);
      writeFileSync(join(stage, file), serialize(candidate));
      binaries = build(stage, attr, candidate);
      for (const { name, pin } of group)
        console.log(`devbox: verified ${name} ${pins[name].version} -> ${pin.version}`);
      Object.assign(pins, candidate);
    } catch (error) {
      errors.push(new Error(`${group.map((c) => c.name).join(", ") || attr}: ${error}`));
    }
  }
  return binaries;
}

async function prepareGit(stage: string, updates: { name: string; pin: Pin }[], edits: Edit[], errors: Error[]) {
  try {
    refreshRecipes(stage, edits);
    if (!edits.length && !updates.length) return false;
    for (const { name, pin } of updates) {
      if (name !== "cacert") await verifyGitSource(name, pin, stage);
    }
    return true;
  } catch (error) {
    errors.push(new Error(`git: ${error}`));
    return false;
  }
}

async function prepare(project: Project, key: string, errors: Error[]): Promise<Change | undefined> {
  const match = /^path:\.\/((cli|mac-tools|runtimes|developer|git)-v(\d+))#(cli|tools|runtimes|developer|git)$/.exec(
    key,
  );
  if (!match) return;
  const [, dir, base, revision, attr] = match;
  const file = pinFile(base, project);
  if (!file) return;
  const before = readFileSync(join(project.root, dir, file), "utf8");
  const pins: Pins = JSON.parse(before);
  const errorCount = errors.length;
  const updates = await candidates(pins, project, base, errors);
  if (base === "git" ? errors.length !== errorCount : !updates.length) return;
  const stage = mkdtempSync(join(tmpdir(), "devbox-release-"));
  try {
    cpSync(join(project.global, dir), stage, { recursive: true });
    const edits: Edit[] = [];
    if (base === "git" && !(await prepareGit(stage, updates, edits, errors))) return;
    const binaries = verifyCandidates({ stage, attr, file, pins }, updates, edits, errors);
    if (!binaries) return;
    edits.push({ file, before, after: serialize(pins) });
    return { dir, next: `${base}-v${Number(revision) + 1}`, edits, binaries };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function devbox(global: string, action: string) {
  execFileSync("devbox", ["global", action], { cwd: global, stdio: "inherit" });
}

function verifyProfile(global: string, changes: Change[]) {
  for (const { binaries } of changes) {
    for (const [name, path] of binaries) {
      if (realpathSync(join(global, ".devbox/nix/profile/default/bin", name)) !== path) {
        throw new Error(`Devbox did not activate verified ${name}`);
      }
    }
  }
}

function updatedConfig({ root, snapshot }: Project, initial: string, changes: Change[]) {
  const sources = snapshot ? [root, snapshot] : [root];
  let updated = initial;
  if (readFileSync(join(root, "devbox.json"), "utf8") !== initial)
    throw new Error("Devbox configuration changed during build");
  for (const c of changes) {
    if (
      existsSync(join(root, c.next)) ||
      c.edits.some((e) => sources.some((dir) => readFileSync(join(dir, c.dir, e.file), "utf8") !== e.before))
    ) {
      throw new Error(`Conflicting release edits: ${c.dir}`);
    }
    updated = updated.replace(`path:./${c.dir}#`, `path:./${c.next}#`);
  }
  return updated;
}

function moveFlake(root: string, change: Change, moved?: Change[]) {
  renameSync(join(root, change.dir), join(root, change.next));
  moved?.push(change);
  for (const e of change.edits) writeFileSync(join(root, change.next, e.file), e.after);
}

function activate(project: Project, initial: string, changes: Change[]) {
  const { root, global } = project;
  const config = join(root, "devbox.json");
  const lock = join(root, "devbox.lock");
  const savedLock = readFileSync(lock);
  const updated = updatedConfig(project, initial, changes);
  const moved: Change[] = [];
  try {
    for (const c of changes) moveFlake(root, c, moved);
    execFileSync(join(root, "../scripts/devbox-flakes"), [global], { stdio: "inherit" });
    writeFileSync(config, updated);
    devbox(global, "update");
    // Updating the lock can leave the profile unmaterialized until install.
    devbox(global, "install");
    verifyProfile(global, changes);
  } catch (error) {
    for (const c of moved) {
      for (const e of c.edits) writeFileSync(join(root, c.next, e.file), e.before);
      renameSync(join(root, c.next), join(root, c.dir));
    }
    writeFileSync(config, initial);
    writeFileSync(lock, savedLock);
    try {
      devbox(global, "install");
    } catch (rollback) {
      throw new AggregateError([error, rollback], "Devbox rollback failed; run scripts/devbox before GC");
    }
    throw error;
  }

  // Replay only the verified edits on the committed files, never on a copy of the working tree.
  if (project.snapshot) {
    for (const c of changes) moveFlake(project.snapshot, c);
    writeFileSync(join(project.snapshot, "devbox.json"), updated);
  }
}

function checkSnapshot({ root, snapshot }: Project, initial: string) {
  if (!snapshot) return;
  if (readFileSync(join(snapshot, "devbox.json"), "utf8") !== initial)
    throw new Error("Devbox configuration changed before update");
  if (!readFileSync(join(root, "devbox.lock")).equals(readFileSync(join(snapshot, "devbox.lock"))))
    throw new Error("Devbox lock changed before update");
}

export async function updateReleases(project: Project) {
  const { root, global } = project;
  for (const name of ["devbox.json", "devbox.lock"]) {
    if (realpathSync(join(global, name)) !== realpathSync(join(root, name)))
      throw new Error(`Run scripts/devbox to link ${name}`);
  }
  const initial = readFileSync(join(root, "devbox.json"), "utf8");
  const errors: Error[] = [];
  // A synchronous source build must not consume another flake's HTTP timeout.
  const changes: Change[] = [];
  for (const key of Object.keys(JSON.parse(initial).packages)) {
    const change = await prepare(project, key, errors);
    if (change) changes.push(change);
  }
  checkSnapshot(project, initial);
  if (changes.length) activate(project, initial, changes);
  else devbox(global, "update");
  if (errors.length) throw new AggregateError(errors, errors.map((e) => e.message).join("\n"));
}

if (import.meta.main) {
  const platform = process.platform;
  if (platform !== "linux" && platform !== "darwin") throw new Error(`Unknown platform: ${platform}`);
  await updateReleases({
    root: resolve(import.meta.dir, "../devbox"),
    global: process.argv[2],
    snapshot: process.argv[3] || undefined,
    platform,
    arch: process.arch,
  });
}
