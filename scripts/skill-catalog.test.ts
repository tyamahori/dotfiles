import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

let root: string;
let home: string;
const marker = "<!-- skill-catalog -->";
const original = `${marker}\n\n| \`curated\` | 依頼 | 編集済み |\n`;

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function skill(path: string, description: string) {
  put(join(path, "SKILL.md"), `---\ndescription: ${description}\n---\nbody never published`);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "catalog-")));
  home = join(root, "home");
  mkdirSync(home);
  put(join(root, "docs/skills.md"), original);
  put(join(root, ".omp/config.yml"), "memories:\n  summaryInjectionTokenLimit: 2000");
  put(join(root, "omp/config.yml"), "skills:\n  manualSkills: [explicit]\n  ignoredSkills: [ignored]");
  put(
    join(root, "scripts/agent-tools"),
    `global_skills=(\n "explicit owner/repo --agent codex"\n "wrong owner/repo"\n)\nnpx -y skills@latest add owner/pack -g --skill '*' --yes\n`,
  );
  put(join(root, "scripts/omp-plugins"), 'marketplace_plugins=(\n "example@market owner/repo"\n)\n');
  put(join(root, "claude/settings.json"), '{"enabledPlugins":{"extra@market":true,"off@market":false}}');
  for (const file of ["skill-catalog", "skill-catalog.ts"]) {
    copyFileSync(join(import.meta.dir, file), join(root, "scripts", file));
  }
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(success = true, warnings: string[] = []) {
  const result = Bun.spawnSync([join(root, "scripts/skill-catalog")], {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH },
  });
  expect(result.exitCode === 0, result.stderr.toString()).toBe(success);
  for (const warning of warnings) expect(result.stderr.toString()).toContain(warning);
  return readFileSync(join(root, "docs/skills.md"), "utf8");
}

test("preserves curated rows, escapes multiline descriptions, and adds each name only once", () => {
  const local = join(root, "agents/skills");
  skill(join(local, "curated"), "discarded");
  skill(join(local, "first"), ">-\n  a | b\n  <img> [x](url)\ndisable-model-invocation: true");
  const first = run();
  expect(first).toContain(original);
  expect(first).toContain("| [first](../agents/skills/first/SKILL.md) | 手動 | a \\| b \\<img\\> \\[x\\]\\(url\\) |");
  expect(first).not.toContain("discarded");
  expect(first).not.toContain("body never published");
  expect(run()).toBe(first);
  skill(join(local, "ignored"), "new");
  const second = run();
  expect(second).toContain(`| [ignored](../agents/skills/ignored/SKILL.md) | OMP 対象外 | new |\n${marker}`);
  expect(second.match(/## 新しく追加したスキル/g)).toHaveLength(1);
});

test("renames a curated skill in place, then removes the last managed row and its empty heading", () => {
  const local = join(root, "agents/skills");
  skill(join(local, "before"), "original description");
  const catalog = join(root, "docs/skills.md");
  put(catalog, run().replace("original description", "手書き。`/skill:before 入力`"));
  renameSync(join(local, "before"), join(local, "after"));
  const renamed = run();
  expect(renamed).toContain("| [after](../agents/skills/after/SKILL.md) | 自動候補 | 手書き。`/skill:after 入力` |");
  expect(renamed).not.toContain("before");
  expect(run()).toBe(renamed);
  rmSync(join(local, "after/SKILL.md"));
  expect(run()).toBe(original);
  skill(join(local, "last"), "last entry");
  expect(run()).toContain("[last]");
  rmSync(local, { recursive: true });
  expect(run()).toBe(original);
  expect(run()).toBe(original);
});

test("ambiguous matches and changed descriptions never inherit another skill's explanation", () => {
  const local = join(root, "agents/skills");
  skill(join(local, "old"), "common");
  skill(join(local, "previous"), "prior");
  put(join(root, "docs/skills.md"), run().replace("common", "編集済みの説明"));
  rmSync(local, { recursive: true });
  for (const name of ["one", "two"]) skill(join(local, name), "common");
  skill(join(local, "changed"), "fresh");
  const doc = run();
  expect(doc).not.toMatch(/編集済みの説明|previous|old/);
  expect(doc).toContain("[changed](../agents/skills/changed/SKILL.md) | 自動候補 | fresh");
  expect(doc.match(/自動候補 \| common/g)).toHaveLength(2);
});

test("individual installs follow declarations, not a missing lock or a stale copy", () => {
  const agents = join(home, ".agents");
  const lock = join(agents, ".skill-lock.json");
  const source = { source: "owner/repo" };
  skill(join(agents, "skills/explicit"), "same");
  put(lock, JSON.stringify({ skills: { explicit: source } }));
  const initial = run();
  expect(initial).toContain("| `explicit` | 手動 | same |");
  rmSync(lock);
  expect(run()).toBe(initial);
  const script = join(root, "scripts/agent-tools");
  put(script, 'global_skills=(\n "renamed owner/repo"\n)\n');
  skill(join(agents, "skills/renamed"), "same");
  put(lock, JSON.stringify({ skills: { explicit: source, renamed: source } }));
  const doc = run();
  expect(doc).toContain("| `renamed` | 自動候補 | same |");
  expect(doc).not.toContain("explicit");
  put(script, "global_skills=()\n");
  expect(run()).toBe(original);
});

test("guest links report skill drift without rewriting the published catalog or adopting local changes", () => {
  const agents = join(home, ".agents");
  const lock = join(agents, ".skill-lock.json");
  const explicit = { source: "owner/repo" };
  const pack = { source: "owner/pack" };
  skill(join(agents, "skills/explicit"), "published");
  skill(join(agents, "skills/removed"), "previous");
  put(lock, JSON.stringify({ skills: { explicit, removed: pack } }));
  const published = run();
  const state = join(root, ".agent-msgs/skill-catalog.json");
  const baseline = readFileSync(state, "utf8");

  skill(join(agents, "skills/explicit"), "guest description");
  skill(join(agents, "skills/extra"), "guest addition");
  put(lock, JSON.stringify({ skills: { explicit, extra: pack } }));
  const result = Bun.spawnSync([join(root, "scripts/skill-catalog")], {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH, DOTFILES_SKILL_CATALOG_REPORT_ONLY: "1" },
  });
  const report = result.stderr.toString();
  expect(result.exitCode, report).toBe(0);
  expect(report).toContain("source or description differs: explicit");
  expect(report).toContain("not found locally: removed");
  expect(report).toContain("not in shared catalog: extra");
  expect(report).not.toContain("guest description");
  expect(readFileSync(join(root, "docs/skills.md"), "utf8")).toBe(published);
  expect(readFileSync(state, "utf8")).toBe(baseline);
  expect(run()).toContain("`extra`");
});

test("an unavailable pack is kept; an updated pack drops removed members", () => {
  const agents = join(home, ".agents");
  const lock = join(agents, ".skill-lock.json");
  const source = { source: "owner/pack" };
  for (const name of ["stay", "gone"]) skill(join(agents, "skills", name), name);
  put(lock, JSON.stringify({ skills: { stay: source, gone: source } }));
  const first = run();
  expect(first).toContain("`gone`");
  const curated = first.replace("自動候補 | gone", "依頼 | 手書きの説明");
  put(join(root, "docs/skills.md"), curated);
  rmSync(join(agents, "skills/gone/SKILL.md"));
  expect(run()).toBe(curated);
  rmSync(lock);
  expect(run()).toBe(curated);
  put(lock, JSON.stringify({ skills: { stay: source } }));
  const doc = run();
  expect(doc).not.toContain("gone");
  expect(doc).toContain("`stay`");
  put(join(root, "scripts/agent-tools"), "global_skills=()\n");
  expect(run()).toBe(original);
});

test("a local name shared with a pack is not proof that the pack is installed", () => {
  const agents = join(home, ".agents");
  const lock = join(agents, ".skill-lock.json");
  const pack = { source: "owner/pack" };
  skill(join(agents, "skills/member"), "member");
  put(lock, JSON.stringify({ skills: { member: pack } }));
  expect(run()).toContain("`member`");
  rmSync(join(agents, "skills"), { recursive: true });
  skill(join(root, "agents/skills/local"), "unrelated");
  put(lock, JSON.stringify({ skills: { local: pack } }));
  const doc = run();
  expect(doc).toContain("[local]");
  expect(doc).toContain("`member`");
});

test("an older machine cannot undo pack or plugin edits after a pull; matching installs resume syncing", () => {
  const state = join(root, ".agent-msgs/skill-catalog.json");
  const lock = join(home, ".agents/.skill-lock.json");
  const base = join(home, ".omp/plugins");
  function install(version: string, member: string) {
    const pack = { source: "owner/pack" };
    put(lock, JSON.stringify({ skills: { base: pack, [member]: pack } }));
    skill(join(home, ".agents/skills/base"), "stable");
    skill(join(home, ".agents/skills", member), `pack ${member}`);
    const installPath = join(base, `cache/plugins/example___market___${version}`);
    const plugin = { scope: "user", version, installPath };
    put(join(base, "installed_plugins.json"), JSON.stringify({ plugins: { "example@market": [plugin] } }));
    skill(join(installPath, "skills", `plugin-${member}`), `plugin ${member}`);
  }
  install("1.0", "older");
  const first = run();
  expect(first).toContain("`plugin-older`");
  const oldState = readFileSync(state, "utf8");
  install("2.0", "newer");
  const shared = run().replace("pack newer", "パックの説明").replace("plugin newer", "プラグインの説明");
  expect(shared).toContain("パックの説明");
  expect(shared).toContain("プラグインの説明");
  put(join(root, "docs/skills.md"), shared);
  install("1.0", "older");
  put(state, oldState);
  const warnings = ["keeping shared entries for pack/owner/pack", "keeping shared entries for plugin/example@market"];
  expect(run(true, warnings)).toBe(shared);
  rmSync(state);
  expect(run(true, warnings)).toBe(shared);
  install("2.0", "newer");
  expect(run()).toBe(shared);
  install("3.0", "latest");
  const updated = run();
  expect(updated).toContain("`latest`");
  expect(updated).toContain("`plugin-latest`");
  expect(updated).not.toContain("newer");
});

test("only adds declared sources and pack members, never unrelated or symlinked files", () => {
  const agents = join(home, ".agents");
  const skills = {
    explicit: { source: "owner/repo" },
    wrong: { source: "other/repo" },
    private: { source: "owner/repo" },
    auto: { source: "owner/pack" },
    link: { source: "owner/pack" },
  };
  put(join(agents, ".skill-lock.json"), JSON.stringify({ skills }));
  for (const name of ["explicit", "wrong", "private", "auto"])
    skill(join(agents, "skills", name), `description ${name}`);
  symlinkSync(join(agents, "skills/private"), join(agents, "skills/link"));
  const doc = run();
  expect(doc).toContain("| `explicit` | 手動 | description explicit |");
  expect(doc).toContain("| `auto` | 自動候補 | description auto |");
  expect(doc).not.toMatch(/wrong|private|`link`/);
});

test("only uses active declared plugin versions and identifies Claude-only skills", () => {
  const omp = join(home, ".omp/plugins");
  const claude = join(home, ".claude/plugins");
  function install(path: string, name: string) {
    skill(join(path, "skills", name), "plugin");
    return [{ scope: "user", installPath: path, version: "1.0" }];
  }
  install(join(omp, "cache/plugins/example___market___0.1"), "stale");
  const example = install(join(omp, "cache/plugins/example___market___1.0"), "example");
  const extra = install(join(claude, "cache/market/extra/1.0"), "extra");
  const off = install(join(claude, "cache/market/off/1.0"), "off");
  put(join(omp, "installed_plugins.json"), JSON.stringify({ plugins: { "example@market": example } }));
  put(
    join(claude, "installed_plugins.json"),
    JSON.stringify({ plugins: { "extra@market": extra, "off@market": off } }),
  );
  const doc = run();
  expect(doc).toContain("| `example` | 自動候補 | plugin |");
  expect(doc).toContain("| `extra` | Claude Code 自動候補 | plugin |");
  expect(doc).not.toMatch(/stale|`off`/);
  rmSync(join(claude, "installed_plugins.json"));
  expect(run()).toBe(doc);
  put(join(root, "claude/settings.json"), '{"enabledPlugins":{}}');
  rmSync(join(omp, "cache/plugins/example___market___1.0/skills"), { recursive: true });
  expect(run()).toBe(original);
});

test("malformed pack members warn without blocking the other installs", () => {
  const agents = join(home, ".agents");
  const pack = { source: "owner/pack" };
  put(join(agents, ".skill-lock.json"), JSON.stringify({ skills: { broken: pack, empty: pack, valid: pack } }));
  skill(join(agents, "skills/broken"), "[unclosed");
  skill(join(agents, "skills/empty"), '""');
  skill(join(agents, "skills/valid"), "still installed");
  const doc = run(true, ["skipping broken: invalid SKILL.md YAML", "skipping empty: missing SKILL.md description"]);
  expect(doc).toContain("| `valid` | 自動候補 | still installed |");
  expect(doc).not.toMatch(/broken|empty|unclosed/);
});

test("missing insertion point leaves the document intact", () => {
  put(join(root, "docs/skills.md"), "edited by hand");
  skill(join(root, "agents/skills/new"), "new");
  expect(run(false)).toBe("edited by hand");
});
