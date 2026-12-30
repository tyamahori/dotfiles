// agent-reform: the ledger a reform cycle starts from.
//
// The weekly usage review and the learning loop improve the setup by adding to
// it. This prints what the setup costs as it stands (what every session loads,
// what every tool call spawns, which judgments are still prose) so a cycle can
// start from "what would we not add again today" instead of from the latest
// incident. It reads the repository and local usage counts from the weekly
// snapshot. The cycle itself is agents/skills/agent-usage-review/references/reform.md.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { introductions, skillLifecycle } from "./agent-reform-lifecycle.ts";
import { expectedCodexDisabledSkills, parseSkillPolicy } from "./skill-policy.ts";

const bytes = (text: string) => Buffer.byteLength(text);
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");

type Budget = { files: Record<string, number>; skillDescriptions: number; codexDeveloperInstructions: number };
export const budget = (root: string) => JSON.parse(read(root, "agents/instruction-budget.json")) as Budget;

/** Always-loaded files against their budget, and the sections of each by size. */
export function instructionLedger(root: string): string[] {
  const lines: string[] = [];
  for (const [file, limit] of Object.entries(budget(root).files)) {
    const text = read(root, file);
    lines.push(`- ${file}: ${bytes(text)} of ${limit} bytes`);
    const sections = text.split(/^(?=#{1,2} )/m).filter((part) => part.startsWith("#"));
    const sized = sections.map((part) => ({ title: part.split("\n")[0], size: bytes(part) }));
    for (const section of sized.sort((a, b) => b.size - a.size)) lines.push(`  - ${section.size}  ${section.title}`);
  }
  return lines;
}

export type Skill = { name: string; listed: number; body: number; routed: boolean };

/** Every skill's description is listed in every session; the body loads on demand. */
export function skillLedger(root: string): Skill[] {
  const routing = [
    "agents/global-instructions.md",
    "omp/APPEND_SYSTEM.md",
    "omp/extensions/skill-trigger-hint.ts",
    "docs/design-skills.md",
  ]
    .map((path) => read(root, path))
    .join("\n");
  const skills = readdirSync(join(root, "agents/skills")).filter((name) =>
    existsSync(join(root, "agents/skills", name, "SKILL.md")),
  );
  return skills
    .map((name) => {
      const text = read(root, `agents/skills/${name}/SKILL.md`);
      const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
      const description = (Bun.YAML.parse(front) as { description?: unknown } | null)?.description;
      const listed = typeof description === "string" ? bytes(description) : 0;
      return { name, listed, body: bytes(text), routed: routing.includes(name) };
    })
    .sort((a, b) => b.listed - a.listed);
}

function hostSuppressionSummary(root: string): string {
  const claudeSettings = JSON.parse(read(root, "claude/settings.json")) as {
    skillOverrides?: Record<string, string>;
  };
  const overrides = Object.values(claudeSettings.skillOverrides ?? {});
  const nameOnly = overrides.filter((mode) => mode === "name-only").length;
  const off = overrides.filter((mode) => mode === "off").length;
  const ompSkills = (
    Bun.YAML.parse(read(root, "omp/config.yml")) as {
      skills?: { ignoredSkills?: unknown[]; manualSkills?: unknown[] };
    }
  ).skills;
  const ompIgnored = ompSkills?.ignoredSkills?.length ?? 0;
  const ompManual = ompSkills?.manualSkills?.length ?? 0;
  const policy = parseSkillPolicy(JSON.parse(read(root, "agents/skill-policy.json")));
  const codexDisabled = expectedCodexDisabledSkills(policy).length;
  const agyRaw = JSON.parse(read(root, "antigravity/skills.json")) as { exclude?: unknown[] };
  const agyExcluded = Array.isArray(agyRaw.exclude) ? agyRaw.exclude.length : 0;
  return `- host suppressions: claude skillOverrides (${nameOnly} name-only, ${off} off), omp (${ompManual} manual, ${ompIgnored} ignored), codex (${codexDisabled} disabled), antigravity exclude (${agyExcluded})`;
}

/** Third-party global skill declarations and per-host suppression counts. */
export function globalSkillSummary(root: string): string[] {
  const tools = read(root, "scripts/agent-tools");
  const arrayBody = /global_skills=\(([\s\S]*?)\n\)/.exec(tools)?.[1] ?? "";
  const declared = arrayBody.split("\n").filter((line) => /^\s*"/.test(line)).length;
  const bulkPacks = (tools.match(/npx\s+-y\s+skills@latest\s+add\s+\S+\s+-g\s+--skill\s+'\*'/g) ?? []).length;
  return [
    `- scripts/agent-tools declares ${declared} individual global skills plus ${bulkPacks} bulk '--skill *' pack(s) (outside instruction-budget.json)`,
    hostSuppressionSummary(root),
  ];
}

type HookGroup = { matcher?: string; hooks: unknown[] };
type HookFile = { hooks: Record<string, HookGroup[]> };
type AgyHookSpec = Record<string, boolean | (HookGroup | { command: string })[]>;
type AgyPluginHooks = Record<string, AgyHookSpec>;

function formatAgyEvent(file: string, event: string, items: (HookGroup | { command: string })[]): string[] {
  if (items.length === 0 || !("hooks" in items[0])) return [`- ${file} ${event} [*]: ${items.length}`];
  return (items as HookGroup[]).map((group) => `- ${file} ${event} [${group.matcher ?? "*"}]: ${group.hooks.length}`);
}

function appendAgyHooks(root: string, lines: string[]): void {
  const file = "antigravity/plugins/dotfiles/hooks.json";
  if (!existsSync(join(root, file))) return;
  const parsed = JSON.parse(read(root, file)) as AgyPluginHooks;
  for (const events of Object.values(parsed)) {
    if (events.enabled === false) continue;
    for (const [event, items] of Object.entries(events)) {
      if (Array.isArray(items)) lines.push(...formatAgyEvent(file, event, items));
    }
  }
}

/** Processes started per event: the latency every tool call pays before the model continues. */
export function hookLedger(root: string): string[] {
  const lines: string[] = [];
  for (const file of ["claude/settings.json", "codex/hooks.json"]) {
    const { hooks } = JSON.parse(read(root, file)) as HookFile;
    for (const [event, groups] of Object.entries(hooks)) {
      for (const group of groups) {
        lines.push(`- ${file} ${event} [${group.matcher ?? "*"}]: ${group.hooks.length}`);
      }
    }
  }
  appendAgyHooks(root, lines);
  const extensions = readdirSync(join(root, "omp/extensions")).filter((name) => name.endsWith(".ts"));
  lines.push(`- omp/extensions: ${extensions.length} extensions loaded in every session`);
  return lines;
}

/** Judgments that are still prose: each is a rule the agent must remember, and a retry candidate. */
export function mechanizationQueue(root: string): string[] {
  const entries = read(root, "agents/measured-notes.md").split(/^## /m).slice(1);
  return entries.flatMap((entry) => {
    const verdict = /^Mechanized: (no|partially)\b[^\n]*/m.exec(entry)?.[0];
    return verdict ? [`- ${entry.split("\n")[0]} — ${verdict}`] : [];
  });
}

type Rule = { id: string; clients: string[] };

/** Guards that hold on some hosts only: the same mistake is still possible on the others. */
export function guardGaps(root: string): string[] {
  const { rules } = JSON.parse(read(root, "agents/command-rules.json")) as { rules: Rule[] };
  const hosts = ["claude", "codex", "omp", "agy"];
  return rules.flatMap((rule) => {
    const missing = hosts.filter((host) => !rule.clients.includes(host));
    return missing.length > 0 && rule.clients.some((client) => hosts.includes(client))
      ? [`- ${rule.id}: not on ${missing.join(", ")}`]
      : [];
  });
}

export function report(root: string, weeklyDir?: string): string {
  const skills = skillLedger(root);
  const listed = skills.reduce((sum, skill) => sum + skill.listed, 0);
  const unrouted = skills.filter((skill) => !skill.routed);
  return [
    "# Reform ledger",
    "",
    "## Loaded by every session",
    ...instructionLedger(root),
    "",
    `## Skill listing: ${skills.length} skills, ${listed} of ${budget(root).skillDescriptions} bytes of descriptions in every session`,
    ...skills.slice(0, 8).map((skill) => `- ${skill.listed}  ${skill.name} (body ${skill.body})`),
    ...globalSkillSummary(root),
    "",
    ...skillLifecycle(skills, introductions(root), weeklyDir),
    "",
    `## Skills no instruction, hint, or routing doc names (${unrouted.length})`,
    ...unrouted.map((skill) => `- ${skill.name}`),
    "",
    "## Processes started per hook event",
    ...hookLedger(root),
    "",
    "## Judgments still carried by prose",
    ...mechanizationQueue(root),
    "",
    "## Guards missing on a host",
    ...guardGaps(root),
  ].join("\n");
}

if (import.meta.main) console.log(report(resolve(import.meta.dir, "..")));
