// The always-loaded instructions have a byte budget (agents/instruction-budget.json).
// Every host re-reads them on every turn, and review cycles only ever added to
// them: a cap turns "one more rule" into a choice of which rule it replaces.
// Raising a number in the budget file is the reform decision itself, visible in
// the diff; lowering it after a cut locks the saving in.

import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const budget = JSON.parse(readFileSync(resolve(root, "agents/instruction-budget.json"), "utf8")) as Record<
  string,
  number
>;
/** Room for wording fixes; a larger gap means a cut was made and the budget not lowered. */
const SLACK_BYTES = 256;

for (const [file, limit] of Object.entries(budget)) {
  const size = statSync(resolve(root, file)).size;

  test(`${file} stays within its always-loaded budget`, () => {
    // Over budget: remove a rule, or move one to a hook, a skill, or a repository AGENTS.md.
    expect(size).toBeLessThanOrEqual(limit);
  });

  test(`${file}: the budget follows a cut down`, () => {
    // Under by more than the slack: lower the number in agents/instruction-budget.json.
    expect(limit - size).toBeLessThanOrEqual(SLACK_BYTES);
  });
}
