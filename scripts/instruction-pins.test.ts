import { expect, test } from "bun:test";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { denyCommand } from "./command-policy.ts";
import { skillDirectories } from "./skill-directories.ts";
import { SLACK_NOTICE, SLACK_NOTICE_REASON } from "./slack-notice.ts";

// Facts the agent instructions and skills restate from code. Each test compares
// the sentence with its source, so the sentence cannot outlive a change there.
const root = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

test("every section of the on-demand procedures is cited by a file an agent already has open", () => {
  // No host loads task-procedures.md, so a section nothing cites is never read.
  const loaders = [
    "agents/global-instructions.md",
    "omp/APPEND_SYSTEM.md",
    "agents/skills/github-pr-create/SKILL.md",
    "agents/skills/agent-regression/SKILL.md",
  ];
  const cited = loaders.filter((file) => read(file).includes("agents/references/task-procedures.md"));
  expect(cited).toEqual(loaders);
  const text = loaders.map(read).join("\n");
  const sections = [...read("agents/references/task-procedures.md").matchAll(/^## (.+)$/gm)].map((match) => match[1]);
  expect(sections.length).toBeGreaterThan(0);
  expect(sections.filter((section) => !text.includes(section))).toEqual([]);
});

test("php-check scopes named in the instructions and README are the ones the command accepts", () => {
  const usage = /Usage: php-check \[([^\]]+)\]/.exec(read("scripts/php-check"))?.[1].split("|") ?? [];
  expect(usage.length).toBeGreaterThan(0);
  const named = ["agents/global-instructions.md", "README.md"].flatMap((file) =>
    [...read(file).matchAll(/php-check (--[a-z-]+)/g)].map((match) => match[1]),
  );
  expect(named.length).toBeGreaterThanOrEqual(2);
  expect(sorted(named).filter((flag) => !usage.includes(flag))).toEqual([]);
});

test("the pr-* commands are the same set in pr-cli, scripts/link and the Codex rules", () => {
  const cases = sorted([...read("scripts/pr-cli.ts").matchAll(/case "(pr-[a-z]+)":/g)].map((match) => match[1]));
  expect(cases.length).toBeGreaterThan(0);
  const linked = /for command_name in ((?:pr-[a-z]+ ?)+); do/.exec(read("scripts/link"))?.[1].trim().split(" ") ?? [];
  expect(sorted(linked)).toEqual(cases);
  const rules = [
    ...read("codex/rules/default.rules").matchAll(/prefix_rule\(pattern=\["(pr-[a-z]+)"\], decision="allow"/g),
  ];
  expect(sorted(rules.map((match) => match[1]))).toEqual(cases);
});

test("pr-wait's default interval in the README and github-pr-respond is the one pr-cli uses", () => {
  const seconds = /args\.splice\(0, 2\)\[1\] : "(\d+)"/.exec(read("scripts/pr-cli.ts"))?.[1];
  expect(seconds).toBeDefined();
  expect(read("README.md")).toContain(`(default ${seconds} seconds)`);
  expect(read("agents/skills/github-pr-respond/SKILL.md")).toContain(`既定は${seconds}秒`);
});

test("the GNU command names the instructions give for macOS are built by the Nix profile", () => {
  const line = /explicit Nix names for GNU\s+features \(([^)]+)\)/.exec(read("agents/global-instructions.md"))?.[1];
  const names = [...(line ?? "").matchAll(/`(g[a-z]+)/g)].map((match) => match[1]);
  expect(names.length).toBeGreaterThan(3);
  const nix = read("nix/mac-tools/default.nix") + read("nix/cli/default.nix");
  // coreutils-prefixed links every g* name at once; the others are linked by name.
  const coreutils = nix.includes("coreutils-prefixed}/bin/g*") ? ["gdate", "gsort", "gstat"] : [];
  expect(names.filter((name) => !coreutils.includes(name) && !nix.includes(`bin/${name}"`))).toEqual([]);
});

test("skills the instructions say to load first exist", () => {
  const section = /## Skills to load first\n([\s\S]*?)\n## /.exec(read("agents/global-instructions.md"))?.[1] ?? "";
  const names = sorted([...section.matchAll(/`([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`/g)].map((match) => match[1]));
  // A CLI, not a skill.
  const skills = names.filter((name) => name !== "agent-batch");
  expect(skills.length).toBeGreaterThan(6);
  expect(skills.filter((name) => !existsSync(join(root, "agents/skills", name, "SKILL.md")))).toEqual([]);
});

test("a ~/.agents/skills path names a file of a skill in this repository", () => {
  // Installed by `npx skills` or another repository's setup, not from agents/skills.
  const external = new Set(["ax", "herdr", "playwright-cli"]);
  const sources = [
    "agents/global-instructions.md",
    "omp/APPEND_SYSTEM.md",
    ...new Bun.Glob("agents/skills/**/*.md").scanSync({ cwd: root }),
  ].filter((file) => !file.endsWith("journal.md"));
  const missing: string[] = [];
  let checked = 0;
  for (const source of sources) {
    for (const [, name, rest] of read(source).matchAll(/~\/\.agents\/skills\/([a-z0-9-]+)((?:\/[\w.-]+)*)/g)) {
      if (external.has(name)) continue;
      checked += 1;
      if (!existsSync(join(root, "agents/skills", name, rest))) missing.push(`${source}: ${name}${rest}`);
    }
  }
  expect(missing).toEqual([]);
  expect(checked).toBeGreaterThan(5);
});

test("Antigravity reads the shared instructions through a symlink, not a copy", () => {
  const rules = join(root, "antigravity/plugins/dotfiles/rules/AGENTS.md");
  expect(lstatSync(rules).isSymbolicLink()).toBe(true);
  expect(resolve(rules, "..", readlinkSync(rules))).toBe(join(root, "agents/global-instructions.md"));
});

test("the done-contract guide lists every host whose Stop hook calls the gate", () => {
  const guide = read("docs/done-contract.md");
  const wired = ["claude/settings.json", "codex/hooks.json", "antigravity/plugins/dotfiles/hooks.json"].flatMap(
    (file) =>
      [...read(file).matchAll(/done-contract\.ts\\" stop ([a-z]+)/g)].map(
        (match) => `\`${file}\` の \`Stop\` hook が \`scripts/done-contract.ts stop ${match[1]}\``,
      ),
  );
  expect(wired.length).toBe(3);
  expect(wired.filter((row) => !guide.includes(row))).toEqual([]);
  // The prose above the table names the hosts too; a host missing there reads as "not gated".
  const hosts = ["Claude Code", "Codex", "Antigravity"];
  const sentences = guide.split("\n").filter((line) => !line.startsWith("|") && /Stop hook (?:が|は)/.test(line));
  expect(sentences.length).toBeGreaterThanOrEqual(2);
  expect(sentences.filter((line) => hosts.some((host) => !line.includes(host)))).toEqual([]);
});

test("the isolated-autoresearch skill states the attempt cap its extension enforces", () => {
  const cap = /\+\+runs > (\d+)/.exec(read("agents/skills/isolated-autoresearch/limit.ts"))?.[1];
  expect(cap).toBeDefined();
  expect(read("agents/skills/isolated-autoresearch/SKILL.md")).toContain(`試行は1セッション${cap}回まで`);
});

test("every skill directory holds a SKILL.md", () => {
  const skills = join(root, "agents/skills");
  expect(skillDirectories(skills).filter((name) => !existsSync(join(skills, name, "SKILL.md")))).toEqual([]);
});

test("defaults quoted in the guides and task-briefing are the constants the scripts use", () => {
  const constant = (file: string, name: string) => new RegExp(`const ${name} = ([\\d_ *]+);`).exec(read(file))?.[1];
  const batch = read("scripts/agent-batch.ts");
  const batchGuide = read("docs/agent-batch.md");
  const jobs = /--jobs (\d+), --timeout-minutes (\d+)\./.exec(batch);
  expect(jobs).not.toBeNull();
  expect(batchGuide).toContain(`| \`--jobs N\` | ${jobs?.[1]} |`);
  expect(batchGuide).toContain(`| \`--timeout-minutes M\` | ${jobs?.[2]} |`);
  for (const verdict of /type Verdict = ([^;]+);/.exec(batch)?.[1].matchAll(/"([^"]+)"/g) ?? [["", "missing"]]) {
    expect(read("agents/skills/task-briefing/SKILL.md")).toContain(`\`${verdict[1]}\``);
  }

  const contract = read("docs/done-contract.md");
  expect(contract).toContain(`check ごとに ${constant("scripts/done-contract.ts", "DEFAULT_TIMEOUT_SECONDS")} 秒`);
  expect(contract).toContain(`${constant("scripts/done-contract.ts", "MAX_BLOCKS")}回差し戻したら`);

  const evalGuide = read("docs/agent-eval.md");
  const limit = constant("scripts/agent-eval-core.ts", "MAX_TIMEOUT_SECONDS");
  const preset = constant("scripts/agent-eval-core.ts", "DEFAULT_TIMEOUT_SECONDS");
  expect(evalGuide).toContain(`（1〜${limit}、既定は${preset}）`);
});

test("the map of the three layers names the hosts the shared instructions name", () => {
  const hosts = (text: string | undefined) => sorted((text ?? "").split(/、|, | and /).map((host) => host.trim()));
  const shared = /^Shared by (.+)\.$/m.exec(read("agents/global-instructions.md"))?.[1];
  const map = /^このマシンのエージェント（([^）]+)）/m.exec(read("docs/software-engineering.md"))?.[1];
  expect(hosts(map)).toEqual(hosts(shared));
  expect(hosts(shared).length).toBeGreaterThan(3);
});

// Sentences cut from the always-loaded text because a command rule says the same thing at
// the moment it matters. If a rule goes, its sentence has to come back.
test("rules that replaced instruction sentences still deny on every host and say what to do instead", () => {
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    expect(denyCommand("hunk session comment clear", client)).toContain("leave it in place");
    expect(denyCommand("python3 script.py", client)).toContain("uv run script.py");
    // "Upgrade tools only via `update-tools`": each route update-tools itself takes.
    for (const upgrade of ["brew upgrade", "npm update -g", "bun upgrade", "uv tool upgrade --all", "omp update"]) {
      expect(denyCommand(upgrade, client)).toContain("update-tools");
    }
    expect(denyCommand("nix profile upgrade dotfiles", client)).toContain("update-tools");
    // "Slack posts end with the notice; check shell or API posts yourself": the shell route is
    // closed, and the MCP route's denial quotes the notice.
    expect(denyCommand("curl -d @post.json https://slack.com/api/chat.postMessage", client)).toContain("Slack MCP");
  }
  expect(SLACK_NOTICE_REASON).toContain(SLACK_NOTICE);
});
