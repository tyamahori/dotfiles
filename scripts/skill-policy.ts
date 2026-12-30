import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type SkillPolicy = {
  disabled: string[];
  hostOnly: {
    claude: string[];
    codex: string[];
    omp: string[];
  };
  manualPacks: Record<string, string[]>;
  retired: string[];
};

export type HostSkillSnapshot = {
  agyExclude: string[];
  authoredSkills: string[];
  claudeOverrides: Record<string, string>;
  codexDisabled: string[];
  ompIgnored: string[];
  ompManual: string[];
  repoLocalOmpManual: string[];
};

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Code-unit order, which is ASCII order for skill names; localeCompare ranks `-` and `_` differently.
function byAscii(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortedUnique(items: Iterable<string>): string[] {
  return [...new Set(items)].sort(byAscii);
}

function diffSets(expected: Iterable<string>, actual: Iterable<string>): { missing: string[]; extra: string[] } {
  const exp = new Set(expected);
  const act = new Set(actual);
  return {
    extra: sortedUnique([...act].filter((item) => !exp.has(item))),
    missing: sortedUnique([...exp].filter((item) => !act.has(item))),
  };
}

function checkListShape(label: string, items: string[], issues: string[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (!SKILL_NAME_RE.test(item)) issues.push(`${label}: invalid skill name "${item}"`);
    if (seen.has(item)) issues.push(`${label}: duplicate skill "${item}"`);
    seen.add(item);
  }
  const sorted = [...items].sort(byAscii);
  if (items.some((item, idx) => item !== sorted[idx])) {
    issues.push(`${label}: list must be sorted in ascending ASCII order`);
  }
}

function requireStringArray(parent: Record<string, unknown>, key: string, label: string): string[] {
  const value = parent[key];
  if (!isStringArray(value)) throw new TypeError(`${label}.${key} must be a string array`);
  return value;
}

function requireRecord(parent: Record<string, unknown>, key: string, label: string): Record<string, unknown> {
  const value = parent[key];
  if (!isPlainRecord(value)) throw new TypeError(`${label}.${key} must be a JSON object`);
  return value;
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>, label: string): void {
  const extra = Object.keys(obj).filter((key) => !allowed.has(key));
  if (extra.length > 0) throw new TypeError(`${label} has unknown keys: ${extra.join(", ")}`);
}

const ROOT_KEYS = new Set(["disabled", "hostOnly", "manualPacks", "retired"]);
const HOST_ONLY_KEYS = new Set(["claude", "codex", "omp"]);

export function parseSkillPolicy(raw: unknown): SkillPolicy {
  if (!isPlainRecord(raw)) throw new TypeError("skill-policy.json must be a JSON object");
  assertAllowedKeys(raw, ROOT_KEYS, "skill-policy.json");
  const hostOnly = requireRecord(raw, "hostOnly", "skill-policy.json");
  assertAllowedKeys(hostOnly, HOST_ONLY_KEYS, "skill-policy.json.hostOnly");
  const manualPacks = requireRecord(raw, "manualPacks", "skill-policy.json");
  const packs: Record<string, string[]> = {};
  for (const name of Object.keys(manualPacks)) {
    packs[name] = requireStringArray(manualPacks, name, "skill-policy.json.manualPacks");
  }
  return {
    disabled: requireStringArray(raw, "disabled", "skill-policy.json"),
    hostOnly: {
      claude: requireStringArray(hostOnly, "claude", "skill-policy.json.hostOnly"),
      codex: requireStringArray(hostOnly, "codex", "skill-policy.json.hostOnly"),
      omp: requireStringArray(hostOnly, "omp", "skill-policy.json.hostOnly"),
    },
    manualPacks: packs,
    retired: requireStringArray(raw, "retired", "skill-policy.json"),
  };
}

function allManualPackSkills(policy: SkillPolicy): string[] {
  return sortedUnique(Object.values(policy.manualPacks).flat());
}

function checkPolicyInternal(policy: SkillPolicy, issues: string[]): void {
  const buckets: [string, string[]][] = [
    ["disabled", policy.disabled],
    ["retired", policy.retired],
    ["hostOnly.claude", policy.hostOnly.claude],
    ["hostOnly.codex", policy.hostOnly.codex],
    ["hostOnly.omp", policy.hostOnly.omp],
    ...Object.entries(policy.manualPacks).map(([name, items]): [string, string[]] => [`manualPacks.${name}`, items]),
  ];
  const owners = new Map<string, string>();
  for (const [label, items] of buckets) {
    checkListShape(label, items, issues);
    for (const item of items) {
      const prev = owners.get(item);
      if (prev) issues.push(`skill-policy: "${item}" appears in both ${prev} and ${label}`);
      else owners.set(item, label);
    }
  }
}

function checkAgySync(policy: SkillPolicy, agyExclude: string[], issues: string[]): void {
  const expected = sortedUnique([
    ...policy.disabled,
    ...policy.retired,
    ...allManualPackSkills(policy),
    ...policy.hostOnly.omp,
    ...policy.hostOnly.codex,
  ]);
  const { missing, extra } = diffSets(expected, agyExclude);
  if (missing.length > 0) issues.push(`antigravity/skills.json missing exclusions: ${missing.join(", ")}`);
  if (extra.length > 0) issues.push(`antigravity/skills.json has undeclared exclusions: ${extra.join(", ")}`);
}

function checkClaudeSync(policy: SkillPolicy, claudeOverrides: Record<string, string>, issues: string[]): void {
  const required = sortedUnique([...policy.disabled, ...allManualPackSkills(policy)]);
  const missing = required.filter((name) => {
    const mode = claudeOverrides[name];
    return mode !== "name-only" && mode !== "off";
  });
  if (missing.length > 0) issues.push(`claude/settings.json skillOverrides missing suppression: ${missing.join(", ")}`);
  if (claudeOverrides["freee-api-skill"] !== "off") {
    issues.push('claude/settings.json skillOverrides["freee-api-skill"] must be "off"');
  }
}

export function expectedCodexDisabledSkills(policy: SkillPolicy): string[] {
  return sortedUnique([
    "terminal-browser",
    ...policy.disabled,
    ...policy.retired,
    ...allManualPackSkills(policy),
    ...policy.hostOnly.omp,
  ]);
}

function checkOmpSync(policy: SkillPolicy, snapshot: HostSkillSnapshot, issues: string[]): void {
  const expectedManual = allManualPackSkills(policy);
  const manualDiff = diffSets(expectedManual, snapshot.ompManual);
  if (manualDiff.missing.length > 0) {
    issues.push(`omp/config.yml manualSkills missing: ${manualDiff.missing.join(", ")}`);
  }
  if (manualDiff.extra.length > 0) {
    issues.push(`omp/config.yml manualSkills has undeclared entries: ${manualDiff.extra.join(", ")}`);
  }
  if (snapshot.repoLocalOmpManual.length > 0) {
    issues.push(
      `.omp/config.yml must not carry manualSkills (global omp/config.yml owns them): ${snapshot.repoLocalOmpManual.join(", ")}`,
    );
  }
  const requiredIgnored = sortedUnique([
    ...policy.disabled,
    ...policy.retired,
    ...policy.hostOnly.claude,
    ...policy.hostOnly.codex,
  ]);
  const ignoredSet = new Set(snapshot.ompIgnored);
  const missingIgnored = requiredIgnored.filter((name) => !ignoredSet.has(name));
  if (missingIgnored.length > 0) {
    issues.push(`omp/config.yml ignoredSkills missing: ${missingIgnored.join(", ")}`);
  }
}

function checkCodexSync(policy: SkillPolicy, codexDisabled: string[], issues: string[]): void {
  const expectedPaths = expectedCodexDisabledSkills(policy).map((name) => `~/.agents/skills/${name}/SKILL.md`);
  const { missing, extra } = diffSets(expectedPaths, codexDisabled);
  if (missing.length > 0) {
    issues.push(`scripts/link codex_disabled_skills missing: ${missing.join(", ")}`);
  }
  if (extra.length > 0) {
    issues.push(`scripts/link codex_disabled_skills has undeclared entries: ${extra.join(", ")}`);
  }
}

function checkAuthoredHostOnly(policy: SkillPolicy, authoredSkills: string[], issues: string[]): void {
  const authored = new Set(authoredSkills);
  const expectedAuthored = [...policy.hostOnly.omp, ...policy.hostOnly.codex];
  const stale = expectedAuthored.filter((name) => !authored.has(name));
  if (stale.length > 0) {
    issues.push(`skill-policy hostOnly.{omp,codex} references missing repo skills: ${stale.join(", ")}`);
  }
}

export function validateSkillPolicySync(policy: SkillPolicy, snapshot: HostSkillSnapshot): string[] {
  const issues: string[] = [];
  checkPolicyInternal(policy, issues);
  checkAgySync(policy, snapshot.agyExclude, issues);
  checkClaudeSync(policy, snapshot.claudeOverrides, issues);
  checkOmpSync(policy, snapshot, issues);
  checkCodexSync(policy, snapshot.codexDisabled, issues);
  checkAuthoredHostOnly(policy, snapshot.authoredSkills, issues);
  return issues;
}

export function extractCodexDisabled(linkScript: string): string[] {
  // Comments go first: a `)` or the array's own name inside one must not end or start the block.
  const uncommented = linkScript
    .split("\n")
    .map((line) => line.replace(/#.*$/, ""))
    .join("\n");
  const block = /codex_disabled_skills=\(([\s\S]*?)\)/m.exec(uncommented)?.[1] ?? "";
  return Array.from(block.matchAll(/'([^']+)'|"([^"]+)"/g), (match) => match[1] ?? match[2] ?? "");
}

export function deriveCodexDisabledFromLink(linkScript: string, policy: SkillPolicy): string[] {
  const explicit = extractCodexDisabled(linkScript);
  if (explicit.length > 0) return explicit;
  const uncommented = linkScript
    .split("\n")
    .map((line) => line.replace(/#.*$/, ""))
    .join("\n");
  const requiredBuckets = ["terminal-browser", ".disabled[]", ".retired[]", ".manualPacks", ".hostOnly.omp[]"];
  if (!requiredBuckets.every((token) => uncommented.includes(token))) return [];
  return expectedCodexDisabledSkills(policy).map((name) => `~/.agents/skills/${name}/SKILL.md`);
}
function readYamlSkillList(filePath: string, key: string): string[] {
  if (!existsSync(filePath)) return [];
  const parsed: unknown = Bun.YAML.parse(readFileSync(filePath, "utf8"));
  const skills = isPlainRecord(parsed) && isPlainRecord(parsed.skills) ? parsed.skills : {};
  const list = skills[key];
  return isStringArray(list) ? list : [];
}

export function loadRepoSkillState(root: string): { policy: SkillPolicy; snapshot: HostSkillSnapshot } {
  const policy = parseSkillPolicy(JSON.parse(readFileSync(join(root, "agents/skill-policy.json"), "utf8")));
  const agyRaw: unknown = JSON.parse(readFileSync(join(root, "antigravity/skills.json"), "utf8"));
  const agyExclude = isPlainRecord(agyRaw) && isStringArray(agyRaw.exclude) ? agyRaw.exclude : [];
  const claudeRaw: unknown = JSON.parse(readFileSync(join(root, "claude/settings.json"), "utf8"));
  const overridesRaw =
    isPlainRecord(claudeRaw) && isPlainRecord(claudeRaw.skillOverrides) ? claudeRaw.skillOverrides : {};
  const claudeOverrides: Record<string, string> = {};
  for (const [k, v] of Object.entries(overridesRaw)) {
    if (typeof v === "string") claudeOverrides[k] = v;
  }
  const skillsRoot = join(root, "agents/skills");
  const authoredSkills = readdirSync(skillsRoot).filter((name) => existsSync(join(skillsRoot, name, "SKILL.md")));
  const linkScript = readFileSync(join(root, "scripts/link"), "utf8");
  return {
    policy,
    snapshot: {
      agyExclude,
      authoredSkills,
      claudeOverrides,
      codexDisabled: deriveCodexDisabledFromLink(linkScript, policy),
      ompIgnored: readYamlSkillList(join(root, "omp/config.yml"), "ignoredSkills"),
      ompManual: readYamlSkillList(join(root, "omp/config.yml"), "manualSkills"),
      repoLocalOmpManual: readYamlSkillList(join(root, ".omp/config.yml"), "manualSkills"),
    },
  };
}
