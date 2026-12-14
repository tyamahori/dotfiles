import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function linkFixture(skills: "repo" | "fixture" = "repo") {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "dotfiles-link-")));
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  const clone = join(dir, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(clone, "scripts"), { recursive: true });

  // Stub uname=Linux so macOS launchctl is never touched during the placement run.
  writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
  // Provide only the standard commands scripts/link invokes, without herdr.
  for (const cmd of [
    "basename",
    "cat",
    "chmod",
    "cmp",
    "dirname",
    "find",
    "git",
    "grep",
    "jq",
    "ln",
    "mkdir",
    "mktemp",
    "mv",
    "pwd",
    "readlink",
    "rm",
    "rmdir",
    "wc",
  ]) {
    const found = Bun.which(cmd);
    if (found) symlinkSync(found, join(bin, cmd));
  }

  // Minimal git checkout sharing this worktree's managed directories.
  Bun.spawnSync(["/bin/bash", "-c", "git init -q"], {
    cwd: clone,
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (skills === "repo") symlinkSync(join(root, "agents"), join(clone, "agents"));
  for (const entry of [
    "antigravity",
    "claude",
    "codex",
    "copilot",
    "dotfiles",
    "ghostty",
    "git",
    "herdr",
    "homebrew",
    "omp",
    "ruff",
    "starship",
  ]) {
    symlinkSync(join(root, entry), join(clone, entry));
  }
  symlinkSync(join(root, "scripts/link"), join(clone, "scripts/link"));
  symlinkSync(join(root, "scripts/sync-antigravity-settings"), join(clone, "scripts/sync-antigravity-settings"));

  const link = () => {
    const run = Bun.spawnSync(["/bin/bash", join(clone, "scripts/link")], {
      cwd: clone,
      env: { PATH: bin, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
    });
    expect(run.exitCode).toBe(0);
    return run.stderr.toString();
  };
  return { home, clone, link };
}

test("scripts/link preserves local skills and migrates only the matching global install once", () => {
  const { home, clone, link } = linkFixture();
  const agents = join(home, ".agents");
  const skills = join(agents, "skills");
  const local = join(skills, "test-design");
  const other = join(skills, "natural-japanese");
  const wrongPath = join(skills, "humanizer");
  const old = join(skills, "diagnosing-bugs");
  for (const path of [local, other, wrongPath, old]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), "local edits");
  }
  const lock = join(agents, ".skill-lock.json");
  const keep = {
    "natural-japanese": {
      sourceUrl: "https://github.com/other/repo.git",
      skillPath: "skills/natural-japanese/SKILL.md",
    },
    humanizer: { sourceUrl: "https://github.com/blader/humanizer.git", skillPath: "other/SKILL.md" },
  };
  const managed = {
    sourceUrl: "https://github.com/mattpocock/skills.git",
    skillPath: "skills/engineering/diagnosing-bugs/SKILL.md",
  };
  writeFileSync(lock, JSON.stringify({ skills: { ...keep, "diagnosing-bugs": managed } }));

  for (let i = 0; i < 2; i++) {
    const warnings = link();
    for (const path of [local, other, wrongPath]) {
      expect(warnings).toContain(path);
      expect(readdirSync(path)).toEqual(["SKILL.md"]);
      expect(readFileSync(join(path, "SKILL.md"), "utf8")).toBe("local edits");
    }
    expect(readlinkSync(join(home, ".codex/skills/test-design"))).toBe(join(clone, "agents/skills/test-design"));
    expect(readlinkSync(old)).toBe(join(clone, "agents/skills/diagnosing-bugs"));
    expect(JSON.parse(readFileSync(lock, "utf8"))).toEqual({ skills: keep });
    const backups = readdirSync(agents).filter((name) => name.startsWith("skill-backup."));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(agents, backups[0], "diagnosing-bugs/SKILL.md"), "utf8")).toBe("local edits");
  }
}, 30000);

test("scripts/link migrates root skills, updates installer links and preserves other CLI files and directories", () => {
  const { home, clone, link } = linkFixture("fixture");
  const agents = join(home, ".agents");
  const repoUrl = "https://github.com/example/skill";
  const installed = { sourceUrl: repoUrl, skillPath: "SKILL.md" };
  const lock = join(agents, ".skill-lock.json");
  const localFile = join(home, ".codex/skills/implicit");
  const localDir = join(home, ".copilot/skills/explicit");
  mkdirSync(join(home, ".codex/skills"), { recursive: true });
  mkdirSync(localDir, { recursive: true });
  writeFileSync(localFile, "my file");
  writeFileSync(join(localDir, "SKILL.md"), "my skill");

  mkdirSync(join(home, ".claude/skills"), { recursive: true });
  const markers = { implicit: { repoUrl }, explicit: { repoUrl, subpath: "." } };
  for (const [name, marker] of Object.entries(markers)) {
    const source = join(clone, "agents/skills", name);
    const old = join(agents, "skills", name);
    mkdirSync(source, { recursive: true });
    mkdirSync(old, { recursive: true });
    writeFileSync(join(source, ".openskills.json"), JSON.stringify(marker));
    writeFileSync(join(source, "SKILL.md"), "vendored");
    writeFileSync(join(old, "SKILL.md"), name);
    symlinkSync(old, join(home, ".claude/skills", name));
  }
  writeFileSync(lock, JSON.stringify({ skills: { implicit: installed, explicit: installed } }));

  const warnings = link();
  expect(readFileSync(localFile, "utf8")).toBe("my file");
  expect(readdirSync(localDir)).toEqual(["SKILL.md"]);
  expect(readFileSync(join(localDir, "SKILL.md"), "utf8")).toBe("my skill");
  expect(JSON.parse(readFileSync(lock, "utf8"))).toEqual({ skills: {} });
  for (const name of Object.keys(markers)) {
    const source = join(clone, "agents/skills", name);
    expect(readlinkSync(join(agents, "skills", name))).toBe(source);
    expect(readlinkSync(join(home, ".claude/skills", name))).toBe(source);
    const backup = readdirSync(agents).find(
      (dir) => dir.startsWith("skill-backup.") && existsSync(join(agents, dir, name)),
    );
    if (!backup) throw new Error(`Missing backup for ${name}`);
    expect(warnings).toContain(join(agents, backup, name));
    expect(readFileSync(join(agents, backup, name, "SKILL.md"), "utf8")).toBe(name);
  }
});

test("scripts/link keeps Sheprd profiles within 32, retires excluded generated profiles, and preserves local ones", () => {
  const { home, link } = linkFixture();
  const profilesDir = join(home, ".config/agent-launcher/agents");
  const marker = "<!-- generated by dotfiles/scripts/link from agents/skills -->";
  // Seed a stale generated profile for an excluded skill and a user-authored local profile.
  mkdirSync(join(profilesDir, "efficient-python"), { recursive: true });
  writeFileSync(join(profilesDir, "efficient-python/prompt.md"), `review: replace\n${marker}\nold\n`);
  mkdirSync(join(profilesDir, "custom-local"), { recursive: true });
  writeFileSync(join(profilesDir, "custom-local/prompt.md"), "hand-written user profile\n");

  link();

  const installed = readdirSync(profilesDir)
    .filter((name) => existsSync(join(profilesDir, name, "prompt.md")))
    .sort();

  expect(installed).toContain("code-review");
  expect(installed).toContain("github-pr-review");
  expect(installed).toContain("task-briefing");
  expect(installed).toContain("test-design");
  expect(installed).toContain("custom-local");
  expect(installed).not.toContain("efficient-python");
  expect(installed).not.toContain("omp-herdr-collab-panel");
  expect(installed).not.toContain("agent-usage-review");
  expect(readFileSync(join(profilesDir, "custom-local/prompt.md"), "utf8")).toBe("hand-written user profile\n");
  expect(installed.length).toBeLessThanOrEqual(32);
});
