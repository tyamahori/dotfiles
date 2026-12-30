import { expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  globalSkillSummary,
  guardGaps,
  hookLedger,
  instructionLedger,
  mechanizationQueue,
  report,
  skillLedger,
} from "./agent-reform.ts";

const root = resolve(import.meta.dir, "..");

test("the ledger sizes every budgeted file and its sections, largest first", () => {
  const lines = instructionLedger(root);
  expect(lines[0]).toMatch(/^- agents\/global-instructions\.md: \d+ of \d+ bytes$/);
  const sizes = lines.slice(1, 4).map((line) => Number(/^ {2}- (\d+) /.exec(line)?.[1]));
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  expect(lines.some((line) => line.startsWith("- omp/APPEND_SYSTEM.md:"))).toBe(true);
});

test("skills are measured by the description every session lists, and routing is detected", () => {
  const skills = skillLedger(root);
  const byName = Object.fromEntries(skills.map((skill) => [skill.name, skill]));
  expect(byName["test-design"].listed).toBeGreaterThan(0);
  expect(byName["test-design"].body).toBeGreaterThan(byName["test-design"].listed);
  expect(byName["test-design"].routed).toBe(true);
  // Named only in its own SKILL.md: a person asks for it by name.
  expect(byName["codex-insights"].routed).toBe(false);
});

test("the queue lists the judgments that are not mechanized, and none that are", () => {
  const queue = mechanizationQueue(root).join("\n");
  expect(queue).toContain("Root-cause claims need reproduction — Mechanized: no");
  expect(queue).toContain("Mechanized: partially");
  expect(queue).not.toContain("Fail fast on repeated identical failures");
});

test("hook load and host gaps come from the configuration files themselves", () => {
  const hooks = hookLedger(root);
  expect(hooks).toContain("- claude/settings.json PostToolUse [Bash]: 3");
  expect(hooks).toContain(
    "- antigravity/plugins/dotfiles/hooks.json PreToolUse [run_command|read_file|view_file|call_mcp_tool|.*[sS][lL][aA][cC][kK].*]: 1",
  );
  expect(guardGaps(root)).toContain("- shell-read-search: not on codex");
  // A rule every host enforces is not a gap.
  expect(guardGaps(root).join("\n")).not.toContain("bare-python");
});

test("the report has every section", () => {
  const text = report(root, resolve(root, "scripts"));
  expect(text).toContain("Weekly reports: 0/4; missing");
  expect(text).toContain("Coverage: partial");
  expect(text).toContain("? | ? | hold: coverage");
  for (const { name } of skillLedger(root)) expect(text).toContain(`| ${name} |`);
  for (const heading of ["Loaded by every session", "Skill listing", "Processes started", "Judgments still carried"]) {
    expect(text).toContain(`## ${heading}`);
  }
  const summary = globalSkillSummary(root).join("\n");
  expect(summary).toMatch(/omp \(\d+ manual, \d+ ignored\)/);
  expect(summary).toMatch(/codex \(\d+ disabled\)/);
  expect(summary).toMatch(/antigravity exclude \(\d+\)/);
});
