import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RESTRICTED_HOME_DIRS } from "./deny-command-hook.ts";
import { namedPaths } from "./measured-notes.ts";
import { skillDirectories } from "./skill-directories.ts";

const root = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const skillFiles = (prefix: string) =>
  readdirSync(join(root, "agents/skills"))
    .filter((name) => name.startsWith(prefix) && existsSync(join(root, "agents/skills", name, "SKILL.md")))
    .map((name) => `agents/skills/${name}/SKILL.md`);

type HookFile = { hooks: Record<string, Array<{ hooks: Array<{ command: string; onFailure?: string }> }>> };

test("README names every machine-global git check", () => {
  const readme = read("README.md");
  const unnamed = readdirSync(join(root, "git/global-hooks/checks")).filter(
    (name) => !readme.includes(`checks/${name}`),
  );
  expect(unnamed).toEqual([]);
});

test("guides name only repository paths that exist", () => {
  // Paths a guide names on purpose although the checkout lacks them: machine-local
  // or generated files, and placeholders.
  const absent = new Set([
    ".agent-msgs",
    ".claude",
    "git/sensitive-patterns.local",
    "docs/adr/NNNN-title.md",
    "docs/diagrams",
    "docs/tasks",
    "scripts/snapshot.mjs",
  ]);
  const guides = [
    "README.md",
    ...readdirSync(join(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/${name}`),
  ];
  const missing: string[] = [];
  for (const guide of guides) {
    // Bare dotfile names (`.zshrc`, jq's `.id`) are not repository paths here.
    for (const path of namedPaths(read(guide), root).filter((named) => named.includes("/"))) {
      const known = [...absent].some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      if (!known && !existsSync(join(root, path))) missing.push(`${guide}: ${path}`);
    }
  }
  expect(missing).toEqual([]);
});

test("the command guard blocks when its hook fails, in Claude Code and Codex", () => {
  for (const file of ["claude/settings.json", "codex/hooks.json"]) {
    const guards = (JSON.parse(read(file)) as HookFile).hooks.PreToolUse.flatMap((entry) => entry.hooks).filter(
      (hook) => hook.command.includes("deny-command-hook.ts"),
    );
    expect(guards.length).toBeGreaterThan(0);
    expect(guards.filter((hook) => hook.onFailure !== "block")).toEqual([]);
  }
});

test("Codex and Antigravity configs match omp/mcp.json's Playwright MCP entry, omitting --output-dir in the plugin", () => {
  for (const name of readdirSync(join(root, "codex")).filter((file) => file.endsWith(".toml"))) {
    const config = Bun.TOML.parse(read(`codex/${name}`)) as Record<string, unknown>;
    expect(Object.keys(config)).not.toContain("sandbox_mode");
    expect(Object.keys(config)).not.toContain("sandbox_workspace_write");
  }
  const codex = Bun.TOML.parse(read("codex/config.toml")) as {
    mcp_servers: { playwright: { command: string; args: string[] } };
  };
  const omp = JSON.parse(read("omp/mcp.json")) as { mcpServers: { playwright: { command: string; args: string[] } } };
  expect(codex.mcp_servers.playwright).toEqual(omp.mcpServers.playwright);

  // Relative --output-dir resolves against playwright-mcp's daemon process.cwd()
  // instead of MCP workspace roots, polluting antigravity/plugins/dotfiles/.
  const agy = JSON.parse(read("antigravity/plugins/dotfiles/mcp_config.json")) as {
    mcpServers: { playwright: { command: string; args: string[] } };
  };
  const ompArgs = omp.mcpServers.playwright.args;
  const outIdx = ompArgs.indexOf("--output-dir");
  const expectedAgyArgs = outIdx >= 0 ? [...ompArgs.slice(0, outIdx), ...ompArgs.slice(outIdx + 2)] : ompArgs;
  expect(agy.mcpServers.playwright).toEqual({
    command: omp.mcpServers.playwright.command,
    args: expectedAgyArgs,
  });
});

// Skills with a `local.patch` are vendored copies; their prose follows upstream.
function authoredSkillDocs(): string[] {
  const skills = join(root, "agents/skills");
  return skillDirectories(skills)
    .filter((name) => !existsSync(join(skills, name, "local.patch")))
    .flatMap((name) =>
      (readdirSync(join(skills, name), { recursive: true }) as string[])
        .filter((file) => file.endsWith(".md") && !file.endsWith("journal.md"))
        .map((file) => `agents/skills/${name}/${file}`),
    );
}

function agentDocs(): string[] {
  return [
    "AGENTS.md",
    "README.md",
    "agents/global-instructions.md",
    "agents/references/task-procedures.md",
    "omp/APPEND_SYSTEM.md",
    ...readdirSync(join(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/${name}`),
    ...authoredSkillDocs(),
  ];
}

test("a quoted section of the shared instructions is one of its headings", () => {
  const headings = new Set(
    read("agents/global-instructions.md")
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .map((line) => line.slice(3).trim()),
  );
  const cited = /(?:共有指示|global instructions|global-instructions\.md`?)\s*(?:側)?の?\s*「([^」]+)」/g;
  const sources = [
    ...agentDocs(),
    ...readdirSync(join(root, "omp/extensions"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => `omp/extensions/${name}`),
  ];
  const stale: string[] = [];
  for (const source of sources) {
    for (const [, section] of read(source).matchAll(cited)) {
      if (!headings.has(section)) stale.push(`${source}: 「${section}」`);
    }
  }
  expect(stale).toEqual([]);
});

test("instructions and authored skills name only repository paths that exist", () => {
  // Named on purpose although the checkout lacks them: machine-local or generated
  // files, placeholders, and paths inside other repositories.
  const absent = new Set([
    ".agent-msgs",
    ".claude",
    ".github",
    "docs/adr",
    "docs/decisions",
    "git/sensitive-patterns.local",
  ]);
  const missing: string[] = [];
  for (const doc of [
    "AGENTS.md",
    "agents/global-instructions.md",
    "agents/references/task-procedures.md",
    "herdr/agent-launcher/code-review/prompt.md",
    "omp/agents/cross-reviewer.md",
    "omp/APPEND_SYSTEM.md",
    ...authoredSkillDocs(),
  ]) {
    for (const path of namedPaths(read(doc), root).filter((named) => named.includes("/"))) {
      // `AGENTS.md/CLAUDE.md` is two file names joined by a slash, not a path.
      if (!statSync(join(root, path.split("/")[0])).isDirectory()) continue;
      const known = [...absent].some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      // A skill names its own files relative to its directory.
      const local =
        doc.startsWith("agents/skills/") && existsSync(join(root, doc.split("/").slice(0, 3).join("/"), path));
      if (!known && !local && !existsSync(join(root, path))) missing.push(`${doc}: ${path}`);
    }
  }
  expect(missing).toEqual([]);
});

test("a quoted section of a skill or procedure file is one of its headings", () => {
  // `skill-name` の「Heading」, or `path/to/file.md` の「A」「B」, in a skill or
  // reviewer prompt: after a rename the agent searches for a section that is
  // gone. A bold lead-in (`**Name.**`) counts as a section name.
  const sources = [
    ...new Bun.Glob("agents/skills/**/*.md").scanSync({ cwd: root }),
    "herdr/agent-launcher/code-review/prompt.md",
    "omp/agents/cross-reviewer.md",
    "omp/APPEND_SYSTEM.md",
    "docs/software-engineering.md",
  ];
  const headings = new Map<string, Set<string> | undefined>();
  const headingsOf = (cited: string) => {
    const path = /^[a-z][a-z0-9-]+$/.test(cited)
      ? `agents/skills/${cited}/SKILL.md`
      : cited.replace(/^(?:~|\$HOME)\/dotfiles\//, "");
    if (!headings.has(path)) {
      const titles =
        path.endsWith(".md") && existsSync(join(root, path))
          ? [...read(path).matchAll(/^(?:#+\s+(?:\d+\.\s+)?(.+?)|\*\*(.+?)\.\*\*.*)\s*$/gm)].map(
              (match) => match[1] ?? match[2],
            )
          : undefined;
      headings.set(path, titles && new Set(titles));
    }
    return headings.get(path);
  };
  const missing: string[] = [];
  let checked = 0;
  function checkQuotes(source: string, cited: string, quotes: string) {
    const known = headingsOf(cited);
    if (!known) return;
    for (const [, quoted] of quotes.matchAll(/「([^」]+)」/g)) {
      checked += 1;
      if (!known.has(quoted)) missing.push(`${source}: ${cited}「${quoted}」`);
    }
  }
  for (const source of sources) {
    for (const [, cited, quotes] of read(source).matchAll(/`([^`\n]+)`\s*の((?:「[^」\n]+」)+)/g)) {
      checkQuotes(source, cited, quotes);
    }
  }
  expect(missing).toEqual([]);
  // The reviewer prompt cites by path and chains quotes; both forms must stay covered.
  expect(checked).toBeGreaterThan(12);
});

test("OMP's delegation note names only roles and agents that omp/config.yml configures", () => {
  const config = read("omp/config.yml");
  const named = /configured ((?:`[\w-]+`(?: \/ )?)+) roles/.exec(read("omp/APPEND_SYSTEM.md"))?.[1] ?? "";
  const roles = [...named.matchAll(/`([\w-]+)`/g)].map((match) => match[1]);
  expect(roles.length).toBeGreaterThan(0);
  expect(roles.filter((role) => !new RegExp(`^ {2,4}${role}: `, "m").test(config))).toEqual([]);
});

test("docs/skills.md has one row for each authored skill", () => {
  // The catalog is regenerated by hand (scripts/skill-catalog); a skill added or
  // removed without it leaves a row for a missing skill, or none for a new one.
  const rows = [...read("docs/skills.md").matchAll(/\.\.\/agents\/skills\/([\w-]+)\/SKILL\.md/g)].map(
    (match) => match[1],
  );
  expect(rows.toSorted()).toEqual(skillDirectories(join(root, "agents/skills")).toSorted());
});

test("README and the guides quote the global skills update exactly as update-tools runs it", () => {
  const guides = readdirSync(join(root, "docs"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/${name}`);
  const quoted = ["README.md", ...guides].flatMap((file) =>
    [...read(file).matchAll(/`(npx -y skills@latest update[^`]*)`/g)].map((match) => `${file}: ${match[1]}`),
  );
  // README twice, and the three guides that send the reader to it.
  expect(quoted.length).toBeGreaterThanOrEqual(4);
  const runs = read("scripts/update-tools");
  expect(quoted.filter((entry) => !runs.includes(`run ${entry.slice(entry.indexOf(": ") + 2)}\n`))).toEqual([]);
});

// `~/dotfiles/…` is how agent text names this repository from any working
// directory. `namedPaths` drops tokens that start with `~` or `$`, so the path
// tests above never see these.
function homeAnchoredSources(): string[] {
  return [
    ...agentDocs(),
    "agents/command-rules.json",
    "claude/settings.json",
    "codex/hooks.json",
    "herdr/agent-launcher/code-review/prompt.md",
    "omp/agents/cross-reviewer.md",
  ];
}
const HOME_ANCHORED = /(?:~|\$HOME|\$\{HOME\})\/dotfiles\/([\w./-]*[\w/-])/g;

test("a path written as ~/dotfiles/… exists in the repository", () => {
  // Machine-local files a text names on purpose.
  const absent = new Set([".agent-msgs/scratch/", "agents/skills/agent-usage-review/journal.md"]);
  // Installed by scripts/nix-setup, so a fresh checkout lacks it; the package that provides it is tracked.
  const installed = "tools/dclint/node_modules/.bin/dclint";
  absent.add(installed);
  expect(Object.keys(JSON.parse(read("tools/dclint/package.json")).devDependencies)).toContain("dclint");
  const missing: string[] = [];
  let checked = 0;
  for (const source of homeAnchoredSources()) {
    for (const [, path] of read(source).matchAll(HOME_ANCHORED)) {
      checked += 1;
      if (!absent.has(path) && !existsSync(join(root, path))) missing.push(`${source}: ${path}`);
    }
  }
  expect(missing).toEqual([]);
  expect(checked).toBeGreaterThan(40);
});

test("a section cited by path in the always-loaded instructions is a heading of that file", () => {
  // “Section” in `~/dotfiles/file.md`, and ~/dotfiles/file.md § Section.
  const before = /[“"]([^”"\n]+)[”"]\s+in\s+`?(?:~|\$HOME)\/dotfiles\/([\w./-]+\.md)/g;
  const after = /(?:~|\$HOME)\/dotfiles\/([\w./-]+\.md)`?\s+§\s+([^.\n]+)/g;
  const headingsOf = (path: string) =>
    existsSync(join(root, path)) ? [...read(path).matchAll(/^#+\s+(.+?)\s*$/gm)].map((match) => match[1]) : [];
  const stale: string[] = [];
  let checked = 0;
  for (const source of [
    "agents/global-instructions.md",
    "omp/APPEND_SYSTEM.md",
    "agents/references/task-procedures.md",
  ]) {
    // A citation may wrap; headings never do.
    const text = read(source).replace(/\n(?!\n)/g, " ");
    const cited = [
      ...[...text.matchAll(before)].map(([, section, path]) => ({ path, section })),
      ...[...text.matchAll(after)].map(([, path, section]) => ({ path, section })),
    ];
    for (const { path, section } of cited) {
      checked += 1;
      if (!headingsOf(path).includes(section.trim())) stale.push(`${source}: ${path} § ${section.trim()}`);
    }
  }
  expect(stale).toEqual([]);
  expect(checked).toBeGreaterThanOrEqual(3);
});

test("each skill's frontmatter name is its directory name, and it has a description", () => {
  const skills = join(root, "agents/skills");
  const wrong = skillDirectories(skills).filter((name) => {
    const front = /^---\n([\s\S]*?)\n---/.exec(read(`agents/skills/${name}/SKILL.md`))?.[1] ?? "";
    return /^name:\s*(.+)$/m.exec(front)?.[1].trim() !== name || !/^description:\s*\S/m.test(front);
  });
  expect(wrong).toEqual([]);
});

test("docs/omp.md states the independent check's limits as the code has them", () => {
  const guide = read("docs/omp.md");
  const quality = read("omp/lib/quality.ts");
  const limit = /if \(total > (\d+)\)\s*throw new QualityFailure\("input\/oversized"/.exec(quality)?.[1];
  expect(limit).toBeDefined();
  expect(guide).toContain(`入力が ${Number(limit).toLocaleString("en-US")} バイトを超える場合は送らず`);
  const largest = /const largest = entries\.sort\(.*\)\.slice\(0, (\d+)\);/.exec(quality)?.[1];
  expect(largest).toBeDefined();
  expect(guide).toContain(`大きい順に最大 ${largest} 件`);
  const version = /^const VERSION = (\d+);$/m.exec(read("scripts/omp-quality-weekly.ts"))?.[1];
  expect(version).toBeDefined();
  expect(guide).toContain(`第 ${version} 版では`);
});

test("no guide carries a hand-written last-updated date", () => {
  // Three guides had one, and each was months behind its own Git history.
  const stamped = readdirSync(join(root, "docs"))
    .filter((name) => name.endsWith(".md"))
    .filter((name) => /最終更新日?[:：]/.test(read(`docs/${name}`)));
  expect(stamped).toEqual([]);
});

test("README and the new-machine guide name every OpenHack state directory the shell aliases use", () => {
  const homes = [...read("dotfiles/.zshrc").matchAll(/OPENHACK_HOME="\$HOME\/([\w.-]+)"/g)].map((match) => match[1]);
  expect(homes.length).toBeGreaterThan(0);
  for (const file of ["README.md", "docs/new-machine.md"]) {
    const text = read(file);
    expect(homes.filter((home) => !text.includes(`~/${home}`)).map((home) => `${file}: ~/${home}`)).toEqual([]);
  }
});

test("each OMP agent file runs on a model role omp/config.yml defines", () => {
  const config = read("omp/config.yml");
  const agents = readdirSync(join(root, "omp/agents")).filter((name) => name.endsWith(".md"));
  expect(agents.length).toBeGreaterThan(0);
  const unknown = agents.flatMap((name) => {
    const role = /^model: "@([\w-]+)"$/m.exec(read(`omp/agents/${name}`))?.[1];
    return role === undefined || new RegExp(`^ {2,4}${role}: `, "m").test(config) ? [] : [`${name}: @${role}`];
  });
  expect(unknown).toEqual([]);
});

test("a cited step of verified-review is one of its numbered steps", () => {
  // Other skills hand over by number ("手順 2〜7", "steps 2 to 7"); a step inserted
  // into verified-review would shift every one of them without a failing check.
  const steps = [...read("agents/skills/verified-review/SKILL.md").matchAll(/^(\d+)\. /gm)].map((match) =>
    Number(match[1]),
  );
  expect(steps).toEqual(steps.map((_, index) => index + 1));
  const citing = authoredSkillDocs().filter((file) => !file.endsWith("verified-review/SKILL.md"));
  const cited = citing.flatMap((file) => {
    const text = read(file);
    if (!text.includes("verified-review")) return [];
    const lines = text.split("\n").filter((line) => line.includes("verified-review"));
    return lines.flatMap((line) =>
      [...line.matchAll(/(?:手順 ?|steps? )(\d+)(?:(?:〜| to )(\d+))?/g)].flatMap((match) =>
        [match[1], match[2]].filter((step) => step !== undefined).map((step) => ({ file, step: Number(step) })),
      ),
    );
  });
  expect(cited.length).toBeGreaterThanOrEqual(8);
  expect(cited.filter(({ step }) => !steps.includes(step))).toEqual([]);
  // The report is the step every caller borrows; it must stay where they point.
  const report = /^(\d+)\. \*\*報告する。\*\*/m.exec(read("agents/skills/verified-review/SKILL.md"))?.[1];
  expect(report).toBe("8");
});

test("the severity thresholds the review skills state are the ones review-flow.py enforces", () => {
  const code = read("agents/skills/omp-herdr-collab/scripts/review-flow.py");
  const high = /"high" if depth >= (\d+) else "mid" if product >= (\d+) else "low"/.exec(code);
  expect(high).not.toBeNull();
  const [, depth, product] = high as RegExpExecArray;
  for (const file of [
    "agents/skills/verified-review/SKILL.md",
    "agents/skills/omp-herdr-collab/templates/reviewer-instructions.md",
    "agents/skills/omp-herdr-collab/templates/reviewer-instructions-panel.md",
  ]) {
    const text = read(file).replace(/\s+/g, " ");
    expect(
      `${file}: ${new RegExp(`深刻度 ${depth} 以上は high、それ以外で積が? ?${product} 以上は mid`).test(text)}`,
    ).toBe(`${file}: true`);
  }
});

function codexDeniedHomeDirs(tomlText: string): string[] {
  const codex = Bun.TOML.parse(tomlText) as {
    permissions?: { dev?: { filesystem?: Record<string, unknown> } };
  };
  return Object.entries(codex.permissions?.dev?.filesystem ?? {})
    .filter(([key, value]) => key.startsWith("~/.") && value === "deny")
    .map(([key]) => key);
}

// The same credential directories are fenced across hosts and hooks; a directory added to
// one config and not the others, or left out of a guide, is a hole nobody sees.
test("the credential directories are the same in OMP, Claude Code, Codex, Antigravity, the shell hook, and the guides", () => {
  const sorted = (dirs: Iterable<string>) => [...new Set(dirs)].sort();
  const omp = sorted(
    (/^ {2}restrictedFolders:\n((?: {4}- .+\n)+)/m.exec(read("omp/config.yml"))?.[1] ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replace(/^ {4}- /, "")),
  );
  expect(omp.length).toBeGreaterThan(3);

  const claude = JSON.parse(read("claude/settings.json")) as { permissions: { deny: string[] } };
  expect(
    sorted(claude.permissions.deny.flatMap((rule) => /^Read\((~\/\.[^*]+)\/\*\*\)$/.exec(rule)?.[1] ?? [])),
  ).toEqual(omp);

  expect(sorted(codexDeniedHomeDirs(read("codex/config.toml")))).toEqual(omp);

  const agy = JSON.parse(read("antigravity/permissions.json")) as { permissions: { deny: string[] } };
  expect(
    sorted(
      agy.permissions.deny
        .flatMap((rule) => /^read_file\(@HOME@(\/\.[^)]+)\)$/.exec(rule)?.[1] ?? [])
        .map((dir) => `~${dir}`),
    ),
  ).toEqual(omp);

  expect(sorted(RESTRICTED_HOME_DIRS.map((dir) => `~/${dir}`))).toEqual(omp);

  const named = (text: string) => sorted(text.match(/~\/\.[a-z][\w/.-]*/g) ?? []);
  const guide = read("docs/omp.md").split("\n");
  const ompLine = guide.find((line) => line.includes("`tools.restrictedFolders` の")) ?? "";
  expect(named(ompLine.slice(ompLine.indexOf("`tools.restrictedFolders` の")))).toEqual(omp);
  const claudeLine = guide.find((line) => line.includes("資格情報を置くディレクトリ（")) ?? "";
  expect(named(/資格情報を置くディレクトリ（([^）]+)）/.exec(claudeLine)?.[1] ?? "")).toEqual(omp);
  expect(named(/credential\s+deny \(([^)]+)\)/.exec(read("README.md"))?.[1] ?? "")).toEqual(omp);
});

// docs/omp.md once listed force push under `ask` while the settings denied it.
test("docs/omp.md sorts Claude Code's destructive commands into ask and deny as the settings do", () => {
  const { permissions } = JSON.parse(read("claude/settings.json")) as {
    permissions: { ask: string[]; deny: string[] };
  };
  const line = read("docs/omp.md")
    .split("\n")
    .find((text) => text.startsWith("- Claude Code: `claude/settings.json` の `permissions.ask` が、"));
  if (line === undefined) throw new Error("docs/omp.md lost the Claude Code ask/deny bullet");
  const askSentence = line.slice(0, line.indexOf("を確認にします"));
  const denySentence = /このため(.+?)は `permissions\.deny` に置いて/.exec(line)?.[1] ?? "";
  // A rule's command words, up to the first flag or glob: `Bash(gh api *-X DELETE*)` is `gh api`.
  const head = (rule: string) =>
    (/^Bash\((.+)\)$/.exec(rule)?.[1] ?? "")
      .split(" ")
      .filter((word) => /^[a-z]+$/.test(word))
      .slice(0, 3)
      .join(" ");
  const heads = (rules: string[]) => [...new Set(rules.map(head).filter((words) => words.includes(" ")))];
  const mentions = (sentence: string, words: string) => {
    // The guide abbreviates siblings: `gh repo edit`/`rename`/`archive`.
    const parts = words.split(" ");
    return (
      sentence.includes(words) ||
      (sentence.includes(`\`${parts.slice(0, -1).join(" ")} `) && sentence.includes(`\`${parts.at(-1)}`))
    );
  };
  expect(heads(permissions.ask).filter((words) => !mentions(askSentence, words))).toEqual([]);
  expect(heads(permissions.deny).filter((words) => !mentions(denySentence, words) && !/push/.test(words))).toEqual([]);
  const pushRules = (rules: string[]) => rules.some((rule) => /^Bash\(git .*push/.test(rule));
  expect({ ask: /push/.test(askSentence), deny: /push/.test(denySentence) }).toEqual({
    ask: pushRules(permissions.ask),
    deny: pushRules(permissions.deny),
  });
});

// docs/agent-eval.md restates the summary columns, the record's fields and the comparison
// reasons from scripts/agent-eval-core.ts; each list here is read from the code.
test("the agent-eval guide lists the summary columns, record fields and comparison reasons the code has", () => {
  const guide = read("docs/agent-eval.md");
  const core = read("scripts/agent-eval-core.ts");
  const quoted = (text: string | undefined) => [...(text ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const sorted = (values: string[]) => [...values].sort();

  // Counts and costs each have a row; the identity columns before them are named in one sentence.
  const header = quoted(/const SUMMARY_HEADER = \[([\s\S]*?)\]/.exec(core)?.[1]);
  const explained = header.slice(header.indexOf("pass"));
  expect(explained.length).toBeGreaterThan(5);
  const rows = guide.split("\n").filter((line) => line.startsWith("| `"));
  expect(explained.filter((column) => !rows.some((row) => row.split("|")[1].includes(`\`${column}\``)))).toEqual([]);

  const fields = [
    ...(/^export type RunRecord = \{\n([\s\S]*?)\n\};/m.exec(core)?.[1].matchAll(/^ {2}(\w+)\??:/gm) ?? []),
  ];
  const listed = /^記録の項目は(.+)。$/m.exec(guide)?.[1].split("、") ?? [];
  expect(sorted(listed)).toEqual(sorted(fields.map((match) => `\`${match[1]}\``)));

  const reasons = quoted(/function incomparableReasons[\s\S]*?const rules[^=]*= \[([\s\S]*?)\n {2}\];/.exec(core)?.[1]);
  expect(reasons.length).toBeGreaterThan(5);
  const documented = [...guide.matchAll(/^\| `incomparable:([a-z-]+)` \|/gm)].map((match) => match[1]);
  expect(sorted(documented)).toEqual(sorted(reasons));

  // The troubleshooting rows name reasons a record can carry.
  const incomplete = quoted(/export const INCOMPLETE_REASONS = \[([\s\S]*?)\]/.exec(core)?.[1]);
  const named = [...guide.matchAll(/`incompleteReason`[がで]`([a-z-]+)`/g)].map((match) => match[1]);
  expect(named.length).toBeGreaterThan(1);
  expect(named.filter((reason) => !incomplete.includes(reason))).toEqual([]);

  const version = /export const SCHEMA_VERSION = (\d+);/.exec(core)?.[1];
  expect(guide).toContain(`バージョン${version}から\`totalTokens\``);
});

// The guides quote what devvm prints so a reader can match a line on screen to its row.
// A label renamed in the script would leave the row describing a line that never appears.
test("docs/devvm.md's troubleshooting rows and quoted status lines are ones devvm prints", () => {
  const guide = read("docs/devvm.md");
  const doctor = read("scripts/devvm-doctor");
  const printed = new Set([
    ...[...doctor.matchAll(/^\s*check '([^']+)'/gm)].map((match) => match[1]),
    // `check "$client …"` runs once per client its loop names.
    ...[...doctor.matchAll(/for client in ([a-z ]+); do\n\s*(?:.*\n)*?\s*check "\$client ([^"]+)"/g)].flatMap((match) =>
      match[1].split(" ").map((client) => `${client} ${match[2]}`),
    ),
    ...[...(doctor + read("scripts/devvm")).matchAll(/echo 'FAIL ([^':]+)/g)].map((match) => match[1]),
  ]);
  const rows = [...guide.matchAll(/`FAIL ([^`]+)`/g)].map((match) => match[1]);
  expect(rows.length).toBeGreaterThan(5);
  expect(rows.filter((label) => !printed.has(label))).toEqual([]);

  const omp = read("scripts/devvm-omp.ts");
  expect(omp).toContain("OMP Gateway: ${");
  const statuses = [...guide.matchAll(/`(Grok usage only|OMP Gateway: [a-z]+)` と表示/g)].map((match) => match[1]);
  expect(statuses.length).toBe(2);
  for (const status of statuses) expect(omp).toContain(status.replace(/^OMP Gateway: /, ""));
});

test("README names the pin files blood-setup reads on the first install", () => {
  const setup = read("scripts/blood-setup");
  // blood-setup reads blood-version on macOS and blood-version-<platform> elsewhere.
  expect(setup).toContain("pin=$here/blood-version\n");
  expect(setup).toContain("|| pin=$pin-$platform");
  const platforms = [...setup.matchAll(/platform=((?:macos|linux)-[a-z0-9_]+)/g)].map((match) => match[1]);
  const pins = platforms.map((platform) =>
    platform.startsWith("macos") ? "scripts/blood-version" : `scripts/blood-version-${platform}`,
  );
  const named =
    /in `(scripts\/blood-version)`\non macOS or `(scripts\/blood-version-linux-)\{([a-z0-9_,]+)\}` on Ubuntu/.exec(
      read("README.md"),
    );
  expect(named).not.toBeNull();
  const [, mac, prefix, arches] = named ?? [];
  expect([mac, ...arches.split(",").map((arch) => prefix + arch)].sort()).toEqual(pins.sort());
  for (const pin of pins) expect(read(pin)).toMatch(/^\d+\.\d+\.\d+ [0-9a-f]{64}\n$/);
});

// The deny reasons, README and PR skills tell agents how to call the pr-* commands. An invocation the
// parser rejects (a flag renamed, or put in an order it does not take) would exit 2 in every session.
test("each pr-* invocation the rules, README and skills quote is one pr-cli accepts", () => {
  const sources = ["agents/command-rules.json", "README.md", ...skillFiles("github-pr-")];
  const quoted = new Set(
    sources.flatMap((path) =>
      [...read(path).matchAll(/pr-(?:wait|status|comments|failures) (?:123|<N>|<PR>)[^`"\n]*/g)].map((match) =>
        match[0].trim(),
      ),
    ),
  );
  expect(quoted.size).toBeGreaterThan(5);
  const dir = mkdtempSync(join(tmpdir(), "pr-quote-"));
  try {
    writeFileSync(join(dir, "gh"), "#!/bin/sh\necho 'HTTP 403' >&2\nexit 1\n", { mode: 0o755 });
    const rejected = [...quoted].filter((invocation) => {
      // `[-R owner/repo]` and `[--interval 秒]` are written as optional; try the line with them.
      const [command, ...args] = invocation
        .replace(/[[\]]/g, "")
        .replace(/123|<N>|<PR>/, "7")
        .replace("秒", "60")
        .split(/\s+/);
      const result = Bun.spawnSync(
        [
          process.execPath,
          "run",
          "--config=/dev/null",
          "--no-env-file",
          join(root, "scripts/pr-cli.ts"),
          command,
          ...args,
        ],
        { cwd: dir, env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir } },
      );
      // 1 is the stub gh refusing; 2 is pr-cli's own usage error.
      return result.exitCode !== 1;
    });
    expect(rejected).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("README and github-pr-respond state the interval pr-wait polls at by default", () => {
  const seconds = /args\[0\] === "--interval" \? args\.splice\(0, 2\)\[1\] : "(\d+)"/.exec(
    read("scripts/pr-cli.ts"),
  )?.[1];
  expect(seconds).toBeDefined();
  expect(read("README.md")).toMatch(new RegExp(`interval \\(default ${seconds} seconds\\)`));
  expect(read("agents/skills/github-pr-respond/SKILL.md")).toContain(`既定は${seconds}秒`);
});

// The guides name subcommands and options for a reader to type. One the CLI no longer has ends in its usage text.
test("the guides name only done-contract subcommands and agent-batch options the CLIs take", () => {
  const contract = read("scripts/done-contract.ts");
  const subcommands = new Set([
    ...[...contract.matchAll(/^ {4}case "([a-z]+)":/gm)].map((match) => match[1]),
    ...[...contract.matchAll(/command === "([a-z]+)"/g)].map((match) => match[1]),
  ]);
  const prose = [
    "README.md",
    "agents/global-instructions.md",
    "agents/references/task-procedures.md",
    "omp/APPEND_SYSTEM.md",
    ...readdirSync(join(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/${name}`),
    ...skillFiles(""),
  ];
  const cited = prose.flatMap((path) =>
    [...read(path).matchAll(/`done-contract ([a-z]+)/g)].map((match) => `${path}: ${match[1]}`),
  );
  expect(cited.length).toBeGreaterThan(5);
  expect(cited.filter((entry) => !subcommands.has(entry.split(": ")[1]))).toEqual([]);

  const guide = read("docs/agent-batch.md");
  const rows = [...guide.matchAll(/^\| `(--[a-z-]+)(?:\\\||[^|])*\| `?([^`|]+?)`? \|/gm)].map((match) => [
    match[1],
    match[2],
  ]);
  expect(rows.map(([option]) => option).sort()).toEqual(["--agent", "--agent-cmd", "--jobs", "--timeout-minutes"]);
  const usage = read("scripts/agent-batch.ts");
  for (const [option, value] of rows) {
    expect(usage).toContain(`[${option} `);
    if (value !== "なし") expect(usage).toMatch(new RegExp(`Defaults:[^.]*${option} ${value}[,.]`));
  }
});

// README's Slack.app section restates a CLI that CI cannot build (macOS, Blood), so its
// examples and numbers are compared with the sources as text.
test("README's Slack.app examples, intervals, JSON fields and paths are the ones tools/slack-app has", () => {
  const readme = read("README.md");
  const start = readme.indexOf("### Slack.app CLI");
  const section = readme.slice(start, readme.indexOf("\n#", start + 1));
  expect(start).toBeGreaterThan(-1);
  const source = (name: string) => read(`tools/slack-app/${name}`).replace(/(^|\s)(\/\/|#) .*$/gm, "");
  const [conversation, mac, watch] = ["conversation.m", "mac.m", "watch.py"].map(source);

  // Each usage line gives a command's words, the options it takes, the ones it requires and its operand count.
  const usage = /fn usage\(\) -> str \{\s*"((?:[^"\\]|\\.)*)"/.exec(read("tools/slack-app/main.blood"))?.[1] ?? "";
  const forms = [...usage.split("\\n\\n")[0].matchAll(/slack-app ([^\\<]+)/g)].map(([, form]) => {
    const words = form.replace(/[[\]]/g, "").trim().split(/\s+/);
    const command = words.filter((word) => /^[a-z]+$/.test(word)).join(" ");
    const options = [...form.matchAll(/(\[)?(--[a-z]+) NAME/g)];
    return {
      command,
      options: options.map((option) => option[2]),
      required: options.filter((option) => !option[1]).map((option) => option[2]),
      operands: words.filter((word) => /^[A-Z]+$/.test(word)).length - options.length,
    };
  });
  expect(forms.map((form) => form.command).sort()).toEqual([
    "read",
    "watch",
    "workspace list",
    "workspace use",
    "write",
  ]);
  const examples = [...section.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap(([, block]) =>
    [...block.matchAll(/slack-app ((?:'[^']*'|"[^"]*"|[^|;)\n])*)/g)].map(([, call]) => call.trim()),
  );
  expect(examples.length).toBeGreaterThan(5);
  const rejected = examples.filter((example) => {
    const args = example.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    const form = forms
      .filter((candidate) => `${args.join(" ")} `.startsWith(`${candidate.command} `))
      .sort((a, b) => b.command.length - a.command.length)[0];
    if (!form) return true;
    const rest = args.slice(form.command.split(" ").length);
    const given: string[] = [];
    while (rest[0]?.startsWith("--")) given.push(...rest.splice(0, 2).slice(0, 1));
    return (
      given.some((option) => !form.options.includes(option)) ||
      form.required.some((option) => !given.includes(option)) ||
      rest.length !== form.operands
    );
  });
  expect(rejected).toEqual([]);

  const words: Record<string, string> = { two: "2", thirty: "30" };
  const stated = (pattern: RegExp) => {
    const value = pattern.exec(section)?.[1] ?? "";
    return words[value] ?? value;
  };
  expect(stated(/checks for changes every (\w+) seconds/)).toBe(
    /time\.sleep\(([\d.]+)\)\s+if __name__/.exec(watch)?.[1],
  );
  expect(stated(/waits up to (\w+) seconds/)).toBe(/deadline = [\w.]+systemUptime \+ (\d+);/.exec(conversation)?.[1]);

  // Field names the reader's jq filters and loops depend on.
  const keys = (text: string | undefined, quote: string) =>
    [...(text ?? "").matchAll(new RegExp(`${quote}(\\w+)${quote.replace("@", "")}:`, "g"))]
      .map((match) => match[1])
      .sort();
  const event = keys(/json\.dumps\(\{([^}]*)\}/.exec(watch)?.[1], "'");
  expect(event).toEqual(["observed_at", "posted_at"]);
  for (const key of event) expect(section).toContain(`\`${key}\``);
  const workspaces = keys(/addObject:@\{([^}]*)\}/.exec(conversation)?.[1], '@"');
  expect(/JSON with `(\w+)` and `(\w+)`/.exec(section)?.slice(1).sort()).toEqual(workspaces);
  const snapshot = keys(/NSDictionary \*result = @\{([^}]*)\}/.exec(conversation)?.[1], '@"');
  expect(snapshot).toEqual(["composer", "draft", "text", "window"]);
  const named = [...section.matchAll(/`(composer|draft|text|window)`|jq (?:-\w+ )?'\{(\w+), (\w+)\}'/g)].flatMap(
    (match) => match.slice(1).filter(Boolean),
  );
  expect([...new Set(named)].sort()).toEqual(snapshot);

  expect(watch).toContain(`slack-app: ${/Wait for `(\w+)` on stderr/.exec(section)?.[1]} (`);
  const app = /in `(\/Applications\/[\w.]+)`/.exec(section)?.[1];
  expect(app).toBeDefined();
  expect(mac).toContain(`isEqualToString:@"${app}"`);
  // The permission steps differ by macOS version; the code branches at the same versions.
  expect([...mac.matchAll(/@available\(macOS ([\d.]+),/g)].map((match) => match[1])).toContain(
    /macOS ([\d.]+) or later/.exec(section)?.[1] ?? "",
  );
  expect(mac).toContain(`@available(macOS ${/macOS ([\d.]+)–[\d.]+:/.exec(section)?.[1]},`);
  const script = /`bash (tests\/[\w.]+)`/.exec(section)?.[1] ?? "";
  expect(existsSync(join(root, "tools/slack-app", script))).toBe(true);
});

// docs/omp.md explains which model each role runs on. A model bump edits omp/config.yml and
// claude/settings.json; the explanation then names models no role uses.
test("docs/omp.md names the models omp/config.yml and claude/settings.json pin", () => {
  const guide = read("docs/omp.md");
  const config = read("omp/config.yml");
  const roles = Object.fromEntries(
    [...config.slice(0, config.indexOf("\nretry:")).matchAll(/^ {2}(\w+): (\S+)$/gm)].map(([, role, value]) => [
      role,
      value.split(","),
    ]),
  );
  const ids = [...guide.matchAll(/`((?:openai-codex|anthropic|google-ai-ultra)\/[a-z0-9.-]+)`/g)].map(([, id]) => id);
  expect(ids.length).toBeGreaterThan(3);
  expect(ids.filter((id) => !config.includes(id))).toEqual([]);
  expect(/メインセッション（`([^`]+)`）/.exec(guide)?.[1]).toBe(roles.default[0]);
  expect(/`([^`]+)`（`slow` と reviewer 系）/.exec(guide)?.[1]).toBe(roles.slow[0]);
  const advisor = /advisor と plan の `([^`]+)`/.exec(guide)?.[1];
  expect([roles.advisor[0], roles.plan[0]]).toEqual([advisor, advisor]);

  // "Opus 5.6" in prose is `claude-opus-5-6` in the settings.
  const id = (name: string) => `claude-${name.toLowerCase().replace(/[ .]/g, "-")}`;
  const settings = JSON.parse(read("claude/settings.json"));
  const claude = /Claude Code の既定は (\w+ [\d.]+)、advisor は (\w+ [\d.]+) です/.exec(guide);
  expect(claude?.slice(1).map(id)).toEqual([settings.model, settings.advisorModel]);
  const efforts = /`modelSettings` で (\w+ [\d.]+) に `(\w+)`、(\w+ [\d.]+) に `(\w+)` を指定/.exec(guide);
  expect(efforts).not.toBeNull();
  for (const [name, effort] of [efforts!.slice(1, 3), efforts!.slice(3, 5)]) {
    expect(settings.modelSettings[id(name)]?.effortLevel).toBe(effort);
  }
  const fallback = /`vision` は (\w+ [\d.]+)、`task` は \S+ \S+ が使えないときに (\w+ [\d.]+) を使います/.exec(guide);
  expect(fallback?.slice(1).map((name) => `anthropic/${id(name)}`)).toEqual([roles.vision[0], roles.task[1]]);
});
