# Property-based tests where the contract is a property

For interacting conditions, rounding near a threshold or order-dependent
state, follow [Searching for a counterexample](counterexample-search.md).
If the chosen combinations or short sequences fit a fast test, enumerate
them with ordinary loops first. For a simple rule, keep the direct examples.

For larger domains, use a property test when the contract applies to all
inputs: round-trips (`decode(encode(x)) == x`), idempotency
(`f(f(x)) == f(x)`), invariants preserved under any operation, ordering
independence, "the parser never throws on arbitrary bytes". Use the
property-testing library already installed for the stack (fast-check,
Hypothesis, QuickCheck-style ports); do not add one for a single property.
Keep one concrete example beside the property so a failure reads plainly,
and let the library shrink the counterexample.

When exhaustive sequences are too costly, check the behaviour list's rules
with a stateful property test: the library generates sequences of operations
(and, for async code, their interleavings), runs them against the real
implementation, and checks every rule after each step, optionally against a
simple model of the expected state. fast-check has `fc.commands` with
`fc.modelRun`, and `fc.scheduler` for async interleavings; Hypothesis has
`RuleBasedStateMachine` with `@rule` and `@invariant`. To test races, generate
at least two actors and split each operation where it can be interrupted (check,
then commit); with one actor or atomic steps the generator can never produce
the interleaving.

When the rules must hold across processes or services (payments,
replication, a distributed protocol) and the design can still change, a
model checker visits every reachable state of a small model instead of
sampling: Quint (TypeScript-like syntax over TLA+) with
`quint verify --invariant=<rule> --backend=tlc`, which prints the steps that
lead to a violation. The verdict covers only the small world modelled (three
users, two tickets), not every size, though most interleaving bugs already
appear there. To check that the code matches the model, `quint run --mbt`
writes traces and one test replays each trace against the implementation,
comparing state after every step. Add Quint only where the project already
uses it or the user agrees; the stateful property test needs no new tool.

A model that cannot fail proves nothing, and a model checker says "ok" for
one whose preconditions block every step. Before trusting a green run:
break the model or the code on purpose and see the rule violated; confirm
every action is reachable (a scenario test per acceptance example); keep a
table mapping each model state and action to the implementation's function
or transaction; and state the explored bounds (how many actors, how many
items) in the report. Write the model from the requirements, not from the
implementation, or the implementation's bug becomes the model's rule. Keep
the model to the few variables the rule names, and let one step be one
transaction boundary of the real code: a model that drifts from the code
misses the bug it was written for, so a fix to an ordering bug updates the
model or the stateful test in the same change.
