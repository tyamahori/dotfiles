import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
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
    "cksum",
    "cmp",
    "cp",
    "dirname",
    "find",
    "id",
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
    "sed",
    "tail",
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
    "launchd",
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

  const run = (checkout = clone, env: Record<string, string> = {}) => {
    const result = Bun.spawnSync(["/bin/bash", join(checkout, "scripts/link")], {
      cwd: checkout,
      env: { PATH: bin, HOME: home, GIT_CONFIG_NOSYSTEM: "1", ...env },
    });
    return { exitCode: result.exitCode, stderr: result.stderr.toString() };
  };
  const link = () => {
    const { exitCode, stderr } = run();
    expect(exitCode, stderr).toBe(0);
    return stderr;
  };
  return { home, bin, clone, link, run };
}

// Every path below a directory with its link target or contents, without following links.
function tree(path: string, prefix = ""): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const name of readdirSync(path).sort()) {
    const full = join(path, name);
    const key = prefix + name;
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) entries[key] = `-> ${readlinkSync(full)}`;
    else if (stat.isDirectory()) Object.assign(entries, { [key]: "dir" }, tree(full, `${key}/`));
    else entries[key] = readFileSync(full, "utf8");
  }
  return entries;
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

test("scripts/link reports every unmanaged destination together and changes nothing until they are moved", () => {
  const { home, clone, run } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  const elsewhere = join(dir!, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "gitconfig"), "[user]\n");
  for (const path of [".local/bin", ".omp/agent/agents", ".config", "dotfiles"]) {
    mkdirSync(join(home, path), { recursive: true });
  }
  writeFileSync(join(home, ".zshrc"), "my shell");
  // Equal contents do not make a regular file the repository's.
  copyFileSync(join(clone, "dotfiles/.zprofile"), join(home, ".zprofile"));
  symlinkSync(join(elsewhere, "gitconfig"), join(home, ".gitconfig"));
  symlinkSync(join(elsewhere, "missing"), join(home, ".local/bin/devvm"));
  writeFileSync(join(home, ".omp/agent/agents/mine.md"), "my agent");
  // A file where a parent directory belongs, and a link to a missing directory.
  writeFileSync(join(home, ".config/ruff"), "not a directory");
  symlinkSync(join(elsewhere, "gone"), join(home, ".claude-team"));
  const conflicts = [
    "dotfiles",
    ".zshrc",
    ".gitconfig",
    ".local/bin/devvm",
    ".omp/agent/agents",
    ".config/ruff",
    ".claude-team",
    ".zprofile",
  ];

  const before = tree(home);
  const gitConfig = readFileSync(join(clone, ".git/config"), "utf8");
  const refused = run();
  expect(refused.exitCode).toBe(1);
  for (const path of conflicts) expect(refused.stderr).toContain(`  ${join(home, path)} (`);
  expect(tree(home)).toEqual(before);
  expect(readFileSync(join(clone, ".git/config"), "utf8")).toBe(gitConfig);

  const aside = join(dir!, "aside");
  mkdirSync(aside);
  for (const [index, path] of conflicts.entries()) renameSync(join(home, path), join(aside, String(index)));
  expect(run()).toMatchObject({ exitCode: 0 });
  expect(readlinkSync(join(home, ".zshrc"))).toBe(join(clone, "dotfiles/.zshrc"));
  expect(readlinkSync(join(home, ".omp/agent/agents"))).toBe(join(clone, "omp/agents"));
  expect(readFileSync(join(aside, "1"), "utf8")).toBe("my shell");
  expect(readFileSync(join(elsewhere, "gitconfig"), "utf8")).toBe("[user]\n");
});

test("scripts/link reruns without changes and takes over its own stale links", () => {
  const { home, clone, link, run } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  link();
  const placed = tree(home);
  link();
  expect(tree(home)).toEqual(placed);

  const relink = (path: string, target: string) => {
    rmSync(join(home, path));
    symlinkSync(target, join(home, path));
  };
  relink(".zshrc", join(clone, "dotfiles/renamed-since"));
  relink(".gitconfig", "dotfiles/dotfiles/.gitconfig");
  link();
  expect(tree(home)).toEqual(placed);

  // Moving the clone leaves ~/dotfiles and every link dangling.
  const moved = join(dir!, "moved");
  renameSync(clone, moved);
  const rerun = run(moved);
  expect(rerun.exitCode, rerun.stderr).toBe(0);
  expect(readlinkSync(join(home, "dotfiles"))).toBe(moved);
  expect(readlinkSync(join(home, ".zshrc"))).toBe(join(moved, "dotfiles/.zshrc"));
}, 30000);

test("scripts/link keeps links the user made at optional destinations and still places the rest", () => {
  const { home, clone, link } = linkFixture("fixture");
  const source = join(clone, "agents/skills/mine");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "SKILL.md"), "---\ndescription: Example\n---\n");
  const own = join(dir!, "own");
  mkdirSync(own);
  const kept: Record<string, string> = {
    ".claude/skills/mine": own,
    ".codex/light.config.toml": join(own, "missing.toml"),
    ".gemini/config/plugins/dotfiles": own,
    ".config/herdr/gpui-mods": own,
    ".config/agent-launcher/agents/mine/prompt.md": join(own, "missing.md"),
  };
  for (const [path, target] of Object.entries(kept)) {
    mkdirSync(join(home, path, ".."), { recursive: true });
    symlinkSync(target, join(home, path));
  }

  const warnings = link();
  for (const [path, target] of Object.entries(kept)) {
    expect(warnings).toContain(join(home, path));
    expect(readlinkSync(join(home, path))).toBe(target);
  }
  expect(readdirSync(own)).toEqual([]);
  expect(readlinkSync(join(home, ".codex/skills/mine"))).toBe(source);
});

test("scripts/link leaves shared Claude directories alone when a profile is itself a link to ~/.claude", () => {
  const { home, clone, link } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  const agents = join(dir!, "my-agents");
  mkdirSync(agents);
  mkdirSync(join(home, ".claude"));
  symlinkSync(agents, join(home, ".claude/agents"));
  symlinkSync(join(home, ".claude"), join(home, ".claude-team"));

  link();
  expect(readlinkSync(join(home, ".claude/agents"))).toBe(agents);
});

// A herdr whose skill and hooks carry a version, as the real outputs do.
function stubHerdr(path: string, version: string) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    `#!/bin/sh
case "$1 $3" in
"--skill ") echo "skill ${version}" ;;
"integration claude") d="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/hooks"; mkdir -p "$d"; echo "claude ${version}" >"$d/herdr-agent-state.sh" ;;
"integration codex") echo "codex ${version}" >"\${CODEX_HOME:-$HOME/.codex}/herdr-agent-state.sh" ;;
esac
`,
    { mode: 0o755 },
  );
}
const herdrSkill = ".agents/skills/herdr/SKILL.md";
const herdrHook = ".claude/hooks/herdr-agent-state.sh";
const herdrCodexHook = ".codex/herdr-agent-state.sh";
const launchAgents = "Library/LaunchAgents";
const linkRecords = ".local/state/dotfiles/link";

function macFixture() {
  const fixture = linkFixture("fixture");
  const { bin, clone } = fixture;
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  // A copy, so the test can edit templates and a stray write cannot reach the checkout.
  rmSync(join(clone, "launchd"));
  cpSync(join(root, "launchd"), join(clone, "launchd"), { recursive: true });
  const calls = join(dir!, "launchctl-calls");
  writeFileSync(join(bin, "launchctl"), `#!/bin/sh\necho "$1" >>"${calls}"\n`, { mode: 0o755 });
  writeFileSync(join(bin, "plutil"), '#!/bin/sh\n[ "$2" = Label ] && echo label\n', { mode: 0o755 });
  writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
  return { ...fixture, calls };
}

test("scripts/link refuses herdr destinations it cannot prove it wrote and never writes through a link", () => {
  const { home, bin, clone, run } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  stubHerdr(join(bin, "herdr"), "1");
  const pointed = join(clone, "scripts/pointed");
  const hooks = join(clone, "scripts/hooks");
  writeFileSync(pointed, "repository file");
  mkdirSync(hooks);
  for (const path of [".agents/skills/herdr", ".claude", ".codex"]) mkdirSync(join(home, path), { recursive: true });
  writeFileSync(join(home, herdrSkill), "my skill");
  // A linked file and a linked parent directory, both into this repository.
  symlinkSync(pointed, join(home, herdrCodexHook));
  symlinkSync(hooks, join(home, ".claude/hooks"));

  const before = tree(home);
  const refused = run();
  expect(refused.exitCode).toBe(1);
  for (const path of [herdrSkill, herdrCodexHook, ".claude/hooks"]) {
    expect(refused.stderr).toContain(`  ${join(home, path)} (`);
  }
  expect(tree(home)).toEqual(before);
  expect(readFileSync(pointed, "utf8")).toBe("repository file");
  expect(readdirSync(hooks)).toEqual([]);
});

test("scripts/link updates the herdr files it wrote and refuses them once they are edited", () => {
  const { home, bin, clone, link, run } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  const installed = () => [herdrSkill, herdrHook, herdrCodexHook].map((path) => readFileSync(join(home, path), "utf8"));
  const version = (n: number) => [`skill ${n}\n`, `claude ${n}\n`, `codex ${n}\n`];

  stubHerdr(join(bin, "herdr"), "1");
  link();
  expect(installed()).toEqual(version(1));
  const placed = tree(home);
  link();
  expect(tree(home)).toEqual(placed);

  stubHerdr(join(bin, "herdr"), "2");
  link();
  expect(installed()).toEqual(version(2));

  writeFileSync(join(home, herdrHook), "claude 2\nmy edit\n");
  const edited = tree(home);
  stubHerdr(join(bin, "herdr"), "3");
  const refused = run();
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toContain(join(home, herdrHook));
  expect(refused.stderr).not.toContain(join(home, herdrSkill));
  expect(tree(home)).toEqual(edited);
}, 30000);

test("scripts/link adopts herdr files from before it kept records when an installed herdr produces them", () => {
  const { home, bin, clone, link, run } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  const records = join(home, linkRecords);
  stubHerdr(join(bin, "herdr"), "1");
  link();
  rmSync(records, { recursive: true });
  link();
  expect(readFileSync(join(records, herdrSkill), "utf8")).toEndWith("\nskill 1\n");

  // A VM update runs with the next profile on PATH while the active one still has the old herdr.
  rmSync(records, { recursive: true });
  stubHerdr(join(bin, "herdr"), "2");
  const unproven = run();
  expect(unproven.exitCode).toBe(1);
  expect(unproven.stderr).toContain(join(home, herdrSkill));
  expect(readFileSync(join(home, herdrSkill), "utf8")).toBe("skill 1\n");
  stubHerdr(join(home, ".local/state/nix/profiles/dotfiles/bin/herdr"), "1");
  link();
  expect(readFileSync(join(home, herdrSkill), "utf8")).toBe("skill 2\n");
}, 30000);

test("scripts/link renders the herdr hooks without touching the profile the caller selected", () => {
  const { home, bin, clone, run } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  stubHerdr(join(bin, "herdr"), "1");
  const profile = join(dir!, "profile");
  mkdirSync(profile);
  copyFileSync(join(root, "agents/skill-policy.json"), join(clone, "agents/skill-policy.json"));
  const tmp = join(dir!, "tmp");
  mkdirSync(tmp);
  const env = { CLAUDE_CONFIG_DIR: profile, CODEX_HOME: profile, TMPDIR: tmp };
  expect(run(clone, env)).toMatchObject({ exitCode: 0 });
  expect(readdirSync(profile)).toEqual([]);
  // The rendered stage is gone, also after the Codex sync that sets its own trap.
  expect(existsSync(join(home, ".codex/config.toml"))).toBe(true);
  expect(readdirSync(tmp)).toEqual([]);
  expect(readFileSync(join(home, herdrHook), "utf8")).toBe("claude 1\n");
});

test("scripts/link on macOS refuses LaunchAgents it did not write before loading any job", () => {
  const { home, clone, run, calls } = macFixture();
  const agents = join(home, launchAgents);
  const pointed = join(clone, "scripts/pointed.plist");
  mkdirSync(agents, { recursive: true });
  writeFileSync(pointed, "repository file");
  writeFileSync(join(agents, "com.tyamahori.mac-clean.plist"), "my job");
  symlinkSync(pointed, join(agents, "com.tyamahori.gui-path.plist"));

  const before = tree(home);
  const refused = run();
  expect(refused.exitCode).toBe(1);
  for (const name of ["mac-clean", "gui-path"]) {
    expect(refused.stderr).toContain(join(agents, `com.tyamahori.${name}.plist`));
  }
  expect(tree(home)).toEqual(before);
  expect(readFileSync(pointed, "utf8")).toBe("repository file");
  expect(existsSync(calls)).toBe(false);
});

test("scripts/link on macOS replaces old plist links, follows template changes and keeps edited plists", () => {
  const { home, clone, link, run, calls } = macFixture();
  const plist = join(home, launchAgents, "com.tyamahori.mac-clean.plist");
  const template = join(clone, "launchd/com.tyamahori.mac-clean.plist");
  const original = readFileSync(template, "utf8");
  mkdirSync(join(home, launchAgents), { recursive: true });
  symlinkSync(template, plist);

  link();
  expect(readFileSync(template, "utf8")).toBe(original);
  expect(lstatSync(plist).isSymbolicLink()).toBe(false);
  expect(readFileSync(plist, "utf8")).toBe(original.replaceAll("@HOME@", home).replaceAll("@REPO_ROOT@", clone));
  const placed = tree(home);
  link();
  expect(tree(home)).toEqual(placed);

  // A plist from before the records is recognised by its contents.
  rmSync(join(home, ".local/state/dotfiles"), { recursive: true });
  link();
  writeFileSync(template, `${original}<!-- next release -->\n`);
  link();
  expect(readFileSync(plist, "utf8")).toContain("next release");

  writeFileSync(plist, "edited by hand");
  rmSync(calls);
  expect(run().exitCode).toBe(1);
  expect(readFileSync(plist, "utf8")).toBe("edited by hand");
  expect(existsSync(calls)).toBe(false);
}, 30000);

test("scripts/link takes over identical copies only of the Codex light profile, skills.json and Sheprd prompts", () => {
  const { home, clone, link } = macFixture();
  writeFileSync(join(clone, "scripts/mac-guard"), "guard");
  const copies = {
    "scripts/mac-guard": ".local/bin/mac-guard",
    "codex/light.config.toml": ".codex/light.config.toml",
    "antigravity/skills.json": ".gemini/config/skills.json",
    "herdr/agent-launcher/code-review/prompt.md": ".config/agent-launcher/agents/code-review/prompt.md",
  };
  for (const [source, path] of Object.entries(copies)) {
    mkdirSync(join(home, path, ".."), { recursive: true });
    copyFileSync(join(clone, source), join(home, path));
  }

  expect(link()).toContain(join(home, ".local/bin/mac-guard"));
  const linked = Object.values(copies).filter((path) => lstatSync(join(home, path)).isSymbolicLink());
  expect(linked).toEqual(Object.values(copies).slice(1));
});

test.each([".local", ".local/state", linkRecords])(
  "scripts/link refuses to keep its records through a link at ~/%s and leaves the files behind it alone",
  (linked) => {
    const { home, run, calls } = macFixture();
    const outside = join(dir!, "outside");
    const record = join(linkRecords, launchAgents, "com.tyamahori.mac-clean.plist").slice(linked.length + 1);
    mkdirSync(join(outside, record, ".."), { recursive: true });
    writeFileSync(join(outside, record), "sentinel");
    mkdirSync(join(home, linked, ".."), { recursive: true });
    symlinkSync(outside, join(home, linked));

    const before = [tree(home), tree(outside)];
    const refused = run();
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain(`  ${join(home, linked)} (symlink to ${outside})`);
    expect([tree(home), tree(outside)]).toEqual(before);
    expect(existsSync(calls)).toBe(false);
  },
);

test("scripts/link reports every record it did not write before changing anything", () => {
  const { home, bin, link, run, calls } = macFixture();
  stubHerdr(join(bin, "herdr"), "1");
  link();
  rmSync(calls);
  const records = join(home, linkRecords);
  const outside = join(dir!, "outside");
  mkdirSync(join(outside, "hooks"), { recursive: true });
  writeFileSync(join(outside, "hooks/herdr-agent-state.sh"), "sentinel");
  const plist = (name: string) => join(launchAgents, `com.tyamahori.${name}.plist`);
  const replace = (path: string, put: (target: string) => void) => {
    rmSync(join(records, path), { recursive: true });
    put(join(records, path));
  };
  replace(".claude", (path) => symlinkSync(outside, path));
  replace(herdrCodexHook, (path) => symlinkSync(join(outside, "hooks/herdr-agent-state.sh"), path));
  replace(plist("gui-path"), (path) => symlinkSync(join(outside, "missing"), path));
  replace(plist("tool-restart"), (path) => mkdirSync(path));
  replace(plist("mac-clean"), (path) => writeFileSync(path, "sentinel"));
  // Equal to the installed file, but without the mark of a record.
  replace(plist("agent-usage-weekly"), (path) => copyFileSync(join(home, plist("agent-usage-weekly")), path));
  const edited = join(records, herdrSkill);
  writeFileSync(edited, `${readFileSync(edited, "utf8")}my note\n`);

  const before = [tree(home), tree(outside)];
  const refused = run();
  expect(refused.exitCode).toBe(1);
  const names = ["gui-path", "tool-restart", "mac-clean", "agent-usage-weekly"];
  for (const path of [".claude", herdrCodexHook, herdrSkill, ...names.map(plist)]) {
    expect(refused.stderr).toContain(`  ${join(records, path)} (`);
  }
  expect([tree(home), tree(outside)]).toEqual(before);
  expect(existsSync(calls)).toBe(false);
}, 30000);

test("scripts/link replaces its own records after they went stale", () => {
  const { home, bin, clone, link } = linkFixture("fixture");
  mkdirSync(join(clone, "agents/skills"), { recursive: true });
  const installed = join(home, herdrSkill);
  const record = join(home, linkRecords, herdrSkill);
  stubHerdr(join(bin, "herdr"), "1");
  link();

  // update-tools regenerates the skill without touching the record.
  stubHerdr(join(bin, "herdr"), "2");
  writeFileSync(installed, "skill 2\n");
  link();
  expect(readFileSync(record, "utf8")).toEndWith("\nskill 2\n");

  // The user moved the installed file aside, as the conflict message says.
  rmSync(installed);
  stubHerdr(join(bin, "herdr"), "3");
  link();
  expect(readFileSync(installed, "utf8")).toBe("skill 3\n");
  stubHerdr(join(bin, "herdr"), "4");
  link();
  expect(readFileSync(installed, "utf8")).toBe("skill 4\n");
}, 30000);
