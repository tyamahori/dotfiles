import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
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
    "awk",
    "basename",
    "bun",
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
    "tr",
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
  if (skills === "fixture") {
    for (const name of ["skill-catalog", "skill-catalog.ts", "agent-tools", "omp-plugins"]) {
      copyFileSync(join(root, "scripts", name), join(clone, "scripts", name));
    }
    symlinkSync(join(root, ".omp"), join(clone, ".omp"));
    mkdirSync(join(clone, "docs"));
    writeFileSync(join(clone, "docs/skills.md"), "<!-- skill-catalog -->\n");
  } else {
    writeFileSync(join(clone, "scripts/skill-catalog"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  symlinkSync(join(root, "scripts/sync-antigravity-settings"), join(clone, "scripts/sync-antigravity-settings"));

  const link = () => {
    const run = Bun.spawnSync(["/bin/bash", join(clone, "scripts/link")], {
      cwd: clone,
      env: { PATH: bin, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
    });
    const stderr = run.stderr.toString();
    expect(run.exitCode, stderr).toBe(0);
    return stderr;
  };
  return { home, bin, clone, link };
}

test.each(["exit 1", "echo invalid"])(
  "scripts/link still installs profiles after a Sheprd read error (%s)",
  (failure: string) => {
    const { home, bin, clone, link } = linkFixture("fixture");
    mkdirSync(join(clone, "agents/skills"), { recursive: true });
    writeFileSync(
      join(bin, "sheprd"),
      `#!/bin/sh
if [ "$2" = set ]; then
  echo "$3" >> "$HOME/writes"
  exit 0
fi
echo '[{"key":"tab_labels.agent_title","value":false}]'
${failure}
`,
      { mode: 0o755 },
    );

    expect(link()).toContain("skipping Sheprd preferences");
    expect(existsSync(join(home, "writes"))).toBe(false);
    expect(existsSync(join(home, ".config/agent-launcher/agents/code-review/prompt.md"))).toBe(true);
  },
);

test("scripts/link installs Roster for Sheprd without replacing a local mod directory", () => {
  const { home, clone, link } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  const local = join(home, ".config/herdr/gpui-mods");
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, "personal"), "keep");

  expect(link()).toContain(local);
  expect(readFileSync(join(local, "personal"), "utf8")).toBe("keep");
  const mod = join(home, ".config/sheprd/gpui-mods/collab-roster/main.luau");
  expect(realpathSync(mod)).toBe(realpathSync(join(clone, "herdr/gpui-mods/collab-roster/main.luau")));
});

const sheprd = Bun.which("sheprd");
test.skipIf(!sheprd)("scripts/link applies Sheprd preferences once and preserves local settings", () => {
  const { home, bin, clone, link } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  symlinkSync(sheprd!, join(bin, "sheprd"));
  const config = join(home, ".config/sheprd/config-gpui.local.toml");
  mkdirSync(join(home, ".config/sheprd"), { recursive: true });
  writeFileSync(config, "[tab_labels]\nbackend = true\nagent_title = false\n");

  link();
  expect(Bun.TOML.parse(readFileSync(config, "utf8"))).toMatchObject({
    edge_rail: true,
    tab_layout: "pills",
    tab_labels: { backend: true, agent_title: true },
    sidebar: { change_counts: "local", coordinator_suffix: "-coord" },
    worktrees: { tint: "#bd93f9", apply_to: ["sidebar", "terminal"] },
    undo_close_tab: { enabled: true, seconds: 30 },
    show_disk_space: true,
    status_bar: { keep_awake_scope: "system", disk_detail: "compact" },
  });
  const modified = statSync(config).mtimeMs;
  link();
  expect(statSync(config).mtimeMs).toBe(modified);
});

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
    writeFileSync(join(source, "SKILL.md"), `---\nname: ${name}\ndescription: Example ${name}\n---\n`);
    writeFileSync(join(old, "SKILL.md"), name);
    symlinkSync(old, join(home, ".claude/skills", name));
  }
  writeFileSync(lock, JSON.stringify({ skills: { implicit: installed, explicit: installed } }));

  const warnings = link();
  expect(readFileSync(join(clone, "docs/skills.md"), "utf8")).toContain(
    "| [explicit](../agents/skills/explicit/SKILL.md) | 自動候補 | Example explicit |",
  );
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

test("scripts/link reconciles removed and renamed skills without deleting unrelated broken links", () => {
  const { home, clone, link } = linkFixture("fixture");
  const sources = join(clone, "agents/skills");
  const installed = join(home, ".agents/skills");
  for (const name of ["gone", "before"]) {
    mkdirSync(join(sources, name), { recursive: true });
    writeFileSync(join(sources, name, "SKILL.md"), `---\ndescription: Example ${name}\n---\n`);
  }
  link();
  const catalog = join(clone, "docs/skills.md");
  expect(readFileSync(catalog, "utf8")).toContain("[gone]");
  // An untracked file can keep a retired skill directory on disk after a pull.
  rmSync(join(sources, "gone/SKILL.md"));
  writeFileSync(join(sources, "gone/notes"), "local");
  renameSync(join(sources, "before"), join(sources, "after"));
  symlinkSync(join(home, "missing"), join(installed, "user-skill"));
  link();
  const doc = readFileSync(catalog, "utf8");
  expect(doc).toContain("[after](../agents/skills/after/SKILL.md)");
  expect(doc).not.toMatch(/\[(gone|before)\]/);
  for (const host of [".agents", ".claude", ".codex", ".copilot"]) {
    const names = readdirSync(join(home, host, "skills"));
    expect(names).not.toContain("gone");
    expect(names).not.toContain("before");
  }
  expect(readFileSync(join(sources, "gone/notes"), "utf8")).toBe("local");
  expect(existsSync(join(home, ".config/agent-launcher/agents/gone/prompt.md"))).toBe(false);
  expect(readlinkSync(join(installed, "after"))).toBe(join(sources, "after"));
  expect(readlinkSync(join(installed, "user-skill"))).toBe(join(home, "missing"));
});

test("scripts/link keeps Sheprd profiles within 32, retires excluded generated profiles, and preserves local ones", () => {
  const { home, clone, link } = linkFixture();
  const profilesDir = join(home, ".config/agent-launcher/agents");
  const local = join(home, ".agents/skills/grill-me");
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, "SKILL.md"), "user copy");
  const codex = join(home, ".codex/skills");
  mkdirSync(codex, { recursive: true });
  for (const name of ["grill-me", "omp-herdr-collab-panel"]) {
    symlinkSync(join(clone, "agents/skills", name), join(codex, name));
  }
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
  for (const name of ["grill-me", "omp-herdr-collab-panel"]) {
    expect(installed).not.toContain(name);
    expect(readdirSync(codex)).not.toContain(name);
  }
  expect(readFileSync(join(local, "SKILL.md"), "utf8")).toBe("user copy");
  expect(existsSync(join(codex, "task-briefing/references/grill-me.md"))).toBe(true);
  expect(existsSync(join(home, ".agents/skills/omp-herdr-collab/references/panel.md"))).toBe(true);
  expect(readdirSync(codex)).not.toContain("omp-herdr-collab");
  expect(installed).not.toContain("agent-usage-review");
  expect(readFileSync(join(profilesDir, "custom-local/prompt.md"), "utf8")).toBe("hand-written user profile\n");
  expect(installed.length).toBeLessThanOrEqual(32);
});
