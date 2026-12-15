# Searching for a counterexample

Use this when interacting conditions, rounding at a boundary, or the order of
operations can change a decision. Keep a direct example for a simple rule.
Use the existing test or review report; no separate log is required.

## Fix the rule and the search before running it

Write the invariant in the caller's terms and cite its source. Define the
initial state, legal inputs and the observation that would refute it. If the
source leaves a choice open, label the rule a hypothesis. A failing example
then exposes a decision to make, not a confirmed defect.

Choose the smallest domain that can expose the suspected interaction. Include
values just below, at and above a boundary in the input's original units.
Distinguish failed observations from successful reads of an empty state.
Record any simplifications that could change the answer, such as treating a
read and a write as one atomic step. Say which failures that rules out.

## Generate cases and check the implementation

- If the cases fit a fast local test, use ordinary loops in the project's
  runner. Enumerate the Cartesian product of the chosen values, or every
  legal sequence up to the chosen depth. Start each case from fresh state;
  preserve state within a sequence and check the rule after each step.
- If the product is too large, use the project's property or stateful tests.
  Save the generated inputs or the seed, generator version and run settings.
  For cross-process interleavings, see “Property-based tests where the
  contract is a property” in the `test-design` skill.
  Don't add a dependency just for this search.
- Check that each action is reachable and the test would catch a plausible
  violation. Use the known failing version or a controlled fault in an
  isolated fixture. Don't modify the code under review.

For example, a warning may repeat only after a successful reading below the
limit. Start below the limit and generate sequences of `high`, `low` and
`read error` through length three. Count entries into `high` using only
successful readings. Compare that count with actual notifications after each
step. `high, read error, high` should warn once; `high, low, high` twice.

## Replay and report

Remove unnecessary steps and simplify values while preserving legal inputs
and the same observed failure. Replay the reduced case through the original
implementation in an authorized, isolated environment. If only the model
fails, investigate the mismatch. If replay is unsafe or unavailable, report
what remains unconfirmed. Keep the reproducer as a regression test or, in a
read-only review, provide the steps and expected result.

After a fix, rerun the reproducer and the original search with the same rule,
inputs, bounds, initial state and observations. If the contract changed, say
so and run both versions against the revised rule before comparing them.

Report the method, bounds, omissions and result. Distinguish sampled cases
from exhaustive coverage of a **chosen finite domain**. Give the actual
coverage if a run stopped early. A model result applies only to that model;
a search cannot prove the rule for inputs it never tried. Count
failing cases separately from distinct causes.

Source: [code-proof, Breeze](https://github.com/facebookresearch/code-proof/blob/main/skills/code-proof/breeze/BREEZE.md) (recording approximations and replaying counterexamples).
