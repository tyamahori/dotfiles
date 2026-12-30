import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type HostSkillSnapshot,
  type SkillPolicy,
  extractCodexDisabled,
  loadRepoSkillState,
  parseSkillPolicy,
  validateSkillPolicySync,
} from "./skill-policy.ts";

const repoRoot = resolve(import.meta.dir, "..");

function minimalPolicy(): SkillPolicy {
  return {
    disabled: ["claude-api", "freee-api-skill"],
    hostOnly: {
      claude: ["php-code-review"],
      codex: ["codex-insights"],
      omp: ["omp-reflect"],
    },
    manualPacks: {
      marketing: ["ads"],
      strix: ["owasp-top-10-testing"],
    },
    retired: ["evidence-code-review"],
  };
}

function matchingSnapshot(): HostSkillSnapshot {
  return {
    agyExclude: [
      "ads",
      "claude-api",
      "codex-insights",
      "evidence-code-review",
      "freee-api-skill",
      "omp-reflect",
      "owasp-top-10-testing",
    ],
    authoredSkills: ["codex-insights", "omp-reflect", "software-design"],
    claudeOverrides: {
      ads: "name-only",
      "claude-api": "name-only",
      "freee-api-skill": "off",
      "owasp-top-10-testing": "name-only",
    },
    codexDisabled: [
      "~/.agents/skills/ads/SKILL.md",
      "~/.agents/skills/claude-api/SKILL.md",
      "~/.agents/skills/evidence-code-review/SKILL.md",
      "~/.agents/skills/freee-api-skill/SKILL.md",
      "~/.agents/skills/omp-reflect/SKILL.md",
      "~/.agents/skills/owasp-top-10-testing/SKILL.md",
      "~/.agents/skills/terminal-browser/SKILL.md",
    ],
    ompIgnored: ["claude-api", "codex-insights", "evidence-code-review", "freee-api-skill", "php-code-review"],
    ompManual: ["ads", "owasp-top-10-testing"],
    repoLocalOmpManual: [],
  };
}

test("repository skill suppression configs stay synced with agents/skill-policy.json across hosts", () => {
  const { policy, snapshot } = loadRepoSkillState(repoRoot);
  expect(validateSkillPolicySync(policy, snapshot)).toEqual([]);
  // Shared skills stay visible even when they absorb a retired standalone skill.
  expect(snapshot.agyExclude).not.toContain("ab-testing");
  expect(snapshot.agyExclude).not.toContain("task-briefing");
  expect(snapshot.agyExclude).not.toContain("software-design");
});

test("validateSkillPolicySync reports drift in every host config and rejects malformed policy entries", () => {
  const basePolicy = minimalPolicy();
  const baseSnap = matchingSnapshot();
  expect(validateSkillPolicySync(basePolicy, baseSnap)).toEqual([]);

  // Antigravity missing an OMP-only exclusion and carrying an undeclared exclusion.
  const agyDrift = validateSkillPolicySync(basePolicy, {
    ...baseSnap,
    agyExclude: [...baseSnap.agyExclude.filter((n) => n !== "omp-reflect"), "rogue-skill"],
  });
  expect(agyDrift.some((msg) => msg.includes("antigravity/skills.json missing exclusions: omp-reflect"))).toBe(true);
  expect(agyDrift.some((msg) => msg.includes("antigravity/skills.json has undeclared exclusions: rogue-skill"))).toBe(
    true,
  );

  // Claude missing a pack suppression or weakening freee-api-skill from off.
  const claudeDrift = validateSkillPolicySync(basePolicy, {
    ...baseSnap,
    claudeOverrides: { ...baseSnap.claudeOverrides, ads: "on", "freee-api-skill": "name-only" },
  });
  expect(claudeDrift.some((msg) => msg.includes("claude/settings.json skillOverrides missing suppression: ads"))).toBe(
    true,
  );
  expect(claudeDrift.some((msg) => msg.includes('freee-api-skill"] must be "off"'))).toBe(true);

  // OMP missing a manualSkill, carrying repo-local manualSkills, and missing an ignoredSkill.
  const ompDrift = validateSkillPolicySync(basePolicy, {
    ...baseSnap,
    ompIgnored: ["claude-api"],
    ompManual: ["ads", "extra-manual"],
    repoLocalOmpManual: ["ads"],
  });
  expect(ompDrift.some((msg) => msg.includes("omp/config.yml manualSkills missing: owasp-top-10-testing"))).toBe(true);
  expect(ompDrift.some((msg) => msg.includes("omp/config.yml manualSkills has undeclared entries: extra-manual"))).toBe(
    true,
  );
  expect(ompDrift.some((msg) => msg.includes(".omp/config.yml must not carry manualSkills"))).toBe(true);
  expect(ompDrift.some((msg) => msg.includes("omp/config.yml ignoredSkills missing:"))).toBe(true);

  // Codex missing a disabled skill link entry.
  const codexDrift = validateSkillPolicySync(basePolicy, {
    ...baseSnap,
    codexDisabled: ["~/.agents/skills/claude-api/SKILL.md"],
  });
  expect(
    codexDrift.some(
      (msg) =>
        msg.startsWith("scripts/link codex_disabled_skills missing:") &&
        msg.includes("~/.agents/skills/freee-api-skill/SKILL.md"),
    ),
  ).toBe(true);

  // Duplicate across policy categories and stale hostOnly entry.
  const overlap = validateSkillPolicySync(
    { ...basePolicy, retired: ["ads"], hostOnly: { ...basePolicy.hostOnly, omp: ["deleted-skill"] } },
    baseSnap,
  );
  expect(overlap.some((msg) => msg.includes("appears in both"))).toBe(true);
  expect(overlap.some((msg) => msg.includes("missing repo skills: deleted-skill"))).toBe(true);

  expect(() => parseSkillPolicy(null)).toThrow(TypeError);
  expect(() => parseSkillPolicy({ disabled: "not-array" })).toThrow(TypeError);
  expect(() => parseSkillPolicy({ ...basePolicy, extraKey: [] })).toThrow(TypeError);
  expect(() => parseSkillPolicy({ ...basePolicy, hostOnly: { ...basePolicy.hostOnly, agy: [] } })).toThrow(TypeError);
  expect(
    extractCodexDisabled(
      `codex_disabled_skills=(\n  # '~/.agents/skills/commented/SKILL.md'\n  '~/.agents/skills/active/SKILL.md'\n)\n`,
    ),
  ).toEqual(["~/.agents/skills/active/SKILL.md"]);
});

test("each rule of the policy check rejects the nearest wrong input", () => {
  const policy = minimalPolicy();
  const snapshot = matchingSnapshot();
  const issuesFor = (p: SkillPolicy, s: HostSkillSnapshot = snapshot) => validateSkillPolicySync(p, s).join("\n");

  // A name must match to its end, not only at its start.
  expect(issuesFor({ ...policy, disabled: ["claude-api", "freee-api-skill", "ok but not a name"] })).toContain(
    'invalid skill name "ok but not a name"',
  );
  // Order is ASCII: `-` (0x2d) sorts before `_` (0x5f).
  expect(issuesFor({ ...policy, retired: ["a-b", "a_b"] })).not.toContain("retired: list must be sorted");
  expect(issuesFor({ ...policy, retired: ["a_b", "a-b"] })).toContain("retired: list must be sorted");
  // hostOnly.claude is checked like every other bucket.
  expect(
    issuesFor({ ...policy, hostOnly: { ...policy.hostOnly, claude: ["omp-reflect", "php-code-review"] } }),
  ).toContain('"omp-reflect" appears in both');
  // An override that does not suppress the skill does not count.
  expect(issuesFor(policy, { ...snapshot, claudeOverrides: { ...snapshot.claudeOverrides, ads: "on" } })).toContain(
    "skillOverrides missing suppression: ads",
  );
  // OMP must ignore retired and Codex-only skills too.
  expect(
    issuesFor(policy, {
      ...snapshot,
      ompIgnored: snapshot.ompIgnored.filter((name) => name !== "evidence-code-review"),
    }),
  ).toContain("omp/config.yml ignoredSkills missing: evidence-code-review");
  expect(
    issuesFor(policy, {
      ...snapshot,
      ompIgnored: snapshot.ompIgnored.filter((name) => name !== "codex-insights"),
    }),
  ).toContain("omp/config.yml ignoredSkills missing: codex-insights");

  // Every element must be a string, and an empty list is a list.
  expect(() => parseSkillPolicy({ ...policy, disabled: ["claude-api", 1] })).toThrow(TypeError);
  expect(parseSkillPolicy({ ...policy, retired: [] }).retired).toEqual([]);

  // A trailing comment keeps its entry; a `)` or the array name inside a comment changes nothing.
  expect(
    extractCodexDisabled(
      `# codex_disabled_skills=( see below )\ncodex_disabled_skills=(\n  # (legacy) entries\n  '~/.agents/skills/a/SKILL.md' # why\n  "~/.agents/skills/b/SKILL.md"\n)\n`,
    ),
  ).toEqual(["~/.agents/skills/a/SKILL.md", "~/.agents/skills/b/SKILL.md"]);
});

test("Claude and Antigravity allow exactly four pr-* commands and keep gh credentials denied", () => {
  const commands = ["pr-comments", "pr-failures", "pr-status", "pr-wait"];
  const claude = JSON.parse(readFileSync(resolve(repoRoot, "claude/settings.json"), "utf8"));
  const agy = JSON.parse(readFileSync(resolve(repoRoot, "antigravity/permissions.json"), "utf8"));
  expect(claude.permissions.allow.filter((s: string) => s.startsWith("Bash(pr-")).sort()).toEqual(
    commands.map((s) => `Bash(${s} *)`),
  );
  expect(claude.sandbox.excludedCommands.filter((s: string) => s.startsWith("pr-")).sort()).toEqual(
    commands.map((s) => `${s} *`),
  );
  for (const dir of [
    "~/.aws/**",
    "~/.config/gcloud/**",
    "~/.config/gh/**",
    "~/.config/op/**",
    "~/.config/sonar-quality-gate/**",
    "~/.gnupg/**",
    "~/.ssh/**",
  ]) {
    expect(claude.permissions.deny).toContain(`Read(${dir})`);
  }
  expect(agy.permissions.allow.filter((s: string) => s.startsWith("command(pr-")).sort()).toEqual(
    commands.map((s) => `command(${s})`),
  );
  expect(agy.permissions.deny).toContain("read_file(@HOME@/.config/gh)");
});

test("antigravity permissions allow shared skill symlink targets and scoped CLIs without opening dangerous commands", () => {
  const perms = JSON.parse(readFileSync(resolve(repoRoot, "antigravity/permissions.json"), "utf8")) as {
    permissions: { allow: string[]; ask: string[]; deny: string[] };
  };
  const pluginDir = resolve(repoRoot, "antigravity/plugins/dotfiles");
  const plugin = JSON.parse(readFileSync(resolve(pluginDir, "plugin.json"), "utf8"));
  const { mcpServers } = JSON.parse(readFileSync(resolve(pluginDir, "mcp_config.json"), "utf8"));
  const playwright = Object.keys(mcpServers).find((key) => mcpServers[key].command === "playwright-mcp");
  expect(playwright).toBeDefined();
  expect(perms.permissions.ask).toContain(`mcp(${plugin.name}_${playwright}/*)`);
  expect(perms.permissions.ask).not.toContain("mcp(*)");
  const allow = new Set(perms.permissions.allow);
  for (const required of [
    "read_file(@HOME@/.agents/skills)",
    "read_file(@HOME@/.local/share/terminal-browser/app/skills)",
    "read_file(/nix)",
    "command(hunk session list)",
    "command(hunk session comment add)",
    "command(opensrc path)",
    "command(plannotator review)",
    "command(plannotator annotate)",
    "command(portless get)",
    "command(portless list)",
    "command(orb status)",
  ]) {
    expect(allow.has(required)).toBe(true);
  }
  for (const forbidden of [
    "read_file(@HOME@/.local/share/terminal-browser)",
    "command(gwscli)",
    "command(devvm)",
    "command(hunk)",
    "command(hunk feedback)",
    "command(hunk daemon)",
    "command(hunk session comment clear)",
    "command(plannotator)",
    "command(plannotator uninstall)",
    "command(plannotator guide share)",
    "command(plannotator feedback)",
    "command(plannotator inbox call)",
    "command(portless)",
    "command(portless run)",
    "command(portless trust)",
    "command(orb)",
    "command(orb delete)",
    "command(ctx7)",
    "command(ctx7 --base-url https://context7.com docs)",
    "command(rex)",
    "command(terminal-browser)",
    "command(/Applications/Sheprd.app/Contents/MacOS/sheprd)",
  ]) {
    expect(allow.has(forbidden)).toBe(false);
  }
});
