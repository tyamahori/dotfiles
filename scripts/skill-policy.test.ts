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
    codexDisabled: ["~/.agents/skills/claude-api/SKILL.md", "~/.agents/skills/freee-api-skill/SKILL.md"],
    ompIgnored: ["claude-api", "evidence-code-review", "freee-api-skill", "php-code-review"],
    ompManual: ["ads", "owasp-top-10-testing"],
  };
}

test("repository skill suppression configs stay synced with agents/skill-policy.json across hosts", () => {
  const { policy, snapshot } = loadRepoSkillState(repoRoot);
  expect(validateSkillPolicySync(policy, snapshot)).toEqual([]);
  // Shared skills must stay visible on Antigravity (e.g., ab-testing, grill-me, software-design).
  expect(snapshot.agyExclude).not.toContain("ab-testing");
  expect(snapshot.agyExclude).not.toContain("grill-me");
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

  // OMP missing a manualSkill and an ignoredSkill.
  const ompDrift = validateSkillPolicySync(basePolicy, {
    ...baseSnap,
    ompIgnored: ["claude-api"],
    ompManual: ["ads", "extra-manual"],
  });
  expect(ompDrift.some((msg) => msg.includes(".omp/config.yml manualSkills missing: owasp-top-10-testing"))).toBe(true);
  expect(
    ompDrift.some((msg) => msg.includes(".omp/config.yml manualSkills has undeclared entries: extra-manual")),
  ).toBe(true);
  expect(ompDrift.some((msg) => msg.includes("omp/config.yml ignoredSkills missing:"))).toBe(true);

  // Codex missing a disabled skill link entry.
  const codexDrift = validateSkillPolicySync(basePolicy, {
    ...baseSnap,
    codexDisabled: ["~/.agents/skills/claude-api/SKILL.md"],
  });
  expect(codexDrift).toContain("scripts/link codex_disabled_skills missing: freee-api-skill");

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

test("antigravity permissions allow shared skill symlink targets and scoped CLIs without opening dangerous commands", () => {
  const perms = JSON.parse(readFileSync(resolve(repoRoot, "antigravity/permissions.json"), "utf8")) as {
    permissions: { allow: string[]; ask: string[]; deny: string[] };
  };
  const allow = new Set(perms.permissions.allow);
  for (const required of [
    "read_file(@HOME@/.agents/skills)",
    "read_file(@HOME@/.local/share/terminal-browser/app/skills)",
    "read_file(/opt/homebrew/opt/hunk)",
    "read_file(/opt/homebrew/Cellar/hunk)",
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
