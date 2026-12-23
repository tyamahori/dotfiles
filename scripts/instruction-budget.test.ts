// Everything a session loads before the first request has a byte budget
// (agents/instruction-budget.json): the shared instructions, OMP's appended
// instructions, Codex's developer_instructions, and the skill descriptions
// every host lists. Review cycles
// only ever added to them; a cap turns "one more rule" into a choice of which
// rule it replaces. Raising a number is the reform decision itself, visible in
// the diff; lowering it after a cut locks the saving in.

import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { budget, skillLedger } from "./agent-reform.ts";

const root = resolve(import.meta.dir, "..");
const { files, skillDescriptions, codexDeveloperInstructions } = budget(root);
const codexConfig = Bun.TOML.parse(readFileSync(resolve(root, "codex/config.toml"), "utf8")) as {
  developer_instructions: string;
};
/** Room for wording fixes; a larger gap means a cut was made and the budget not lowered. */
const SLACK_BYTES = 256;

const measured: [string, number, number][] = [
  ...Object.entries(files).map(([file, limit]): [string, number, number] => [
    file,
    statSync(resolve(root, file)).size,
    limit,
  ]),
  ["Codex developer_instructions", Buffer.byteLength(codexConfig.developer_instructions), codexDeveloperInstructions],
  ["skill descriptions", skillLedger(root).reduce((sum, skill) => sum + skill.listed, 0), skillDescriptions],
];

for (const [name, size, limit] of measured) {
  test(`${name} stays within its always-loaded budget`, () => {
    // Over budget: remove a rule, or move one to a hook, a skill body, or a repository AGENTS.md.
    expect(size).toBeLessThanOrEqual(limit);
  });

  test(`${name}: the budget follows a cut down`, () => {
    // Under by more than the slack: lower the number in agents/instruction-budget.json.
    expect(limit - size).toBeLessThanOrEqual(SLACK_BYTES);
  });
}
