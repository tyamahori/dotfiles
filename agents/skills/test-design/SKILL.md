---
name: test-design
description: >
  Load before choosing verification for features, fixes, refactors,
  dependency changes or performance work, and before writing, changing or
  deleting tests, mocks or test helpers. Covers risk-based checks, security
  boundaries, behaviour lists, invariants, assertions, test doubles,
  characterisation, property-based, stateful and differential tests, model
  checking, blast radius and mutation checks.
---

# test-design

## Choose evidence before choosing tests

Before editing or delegating, name what changes, what must stay true and
what must never happen. For each material risk, describe a plausible failure
and the observation that distinguishes it from success. Give workers those
criteria. Use the smallest check that can see the failure, including existing
checks and all repository requirements. State what remains unverified.

Before writing, changing or deleting tests, read [Writing and changing
tests](references/writing-tests.md). Name the consumer-visible bug or
specified behaviour change first. Keep the intended result as the oracle;
never weaken an assertion to match a defect.

## Which tests a change needs

Follow the project runner and layout; read two neighbouring tests for style.
Automate material regressions at the narrowest layer that can observe them;
discard scratch checks. A frequent, consequential or easily repeated failure
deserves lasting coverage.

| Change | Evidence |
|---|---|
| Bug | Reproduce the reported symptom before fixing. Same caller steps pass after; keep a working control. |
| New behaviour | Happy path, material boundaries and errors the caller must handle. |
| Refactor or replacement | Preserve observable outcomes, including edge cases. Test intentional changes separately. |
| Public interface | Test the new contract. Test both forms only during required coexistence. |
| Performance | Measure against the budget under the specified load. |
| Scrolling or motion | Measure position and timing in a real browser; mounting proves neither. |
| Script, hook, skill, config | Run on controlled input; check output, exit code or side effect, not source text. |
| Forwarding, constants, getters, wiring | Check the first consumer-visible effect, not the wiring. |
| Human prose | None. |

For external boundaries test failure or malformed input and caller-visible
failure. Later success must not mask it. For retries, interruptions or cleanup,
verify exactly one effect on success and none on rejection.

## Walk the viewpoints before choosing tests

Derive cases from the contract, not existing branches. For new behaviour and
bug fixes, choose the depth below and walk every row. Mark each **test**,
**covered elsewhere** (name the check), **not applicable** (why), or **out
of scope**. Exercise every **test**. For applicable cases outside this layer,
name the covering check or add one at the owning layer.

- **Input:** empty, one, many, limit ±1, null, malformed, duplicates,
  order, negative, Unicode, whitespace, huge values.
- **Combination:** interacting flags, inputs and rules; use a decision table.
- **State:** initial, partial, completed, retry, rollback, recovery, duplicate calls.
- **Time:** before/at/after expiry, clock changes, zones, DST and leap days.
- **Concurrency:** overlapping actors, state changes while awaiting confirmation,
  partial writes, timeout after success.
- **Dependencies:** missing, slow, denied, rate-limited, failed, malformed,
  stale or out-of-order replies.
- **Authority:** check allowed and refused cases on every affected path,
  including missing login, insufficient roles and another user's or tenant's
  resource. After auth changes run each affected feature once logged out
  (including public pages) and once as the least privileged allowed user.
- **Environment:** OS, versions, missing tools, old config.
- **Scale:** zero, one, many, beyond memory or a single page.
- **Sibling paths:** other entry points and callers.

Test applicable rows reaching domain rules, parsers, money, permissions
and state transitions thoroughly. For thin orchestration or CLI/UI glue
cover one happy path per behaviour, important errors and failures at the
joins; leave value ranges to lower layers. Check what the user sees
(headers, row count, order), not presentation internals.
Move validation into pure functions and test it there. If testing needs many
mocks, separate the logic from I/O first.

When a bug escapes, add the general viewpoint that would have caught it to
this file in the same fix. Omit project-specific details.

## Behaviour list

When planning, adding multiple behaviours, changing state shared by actors
or steps, or crossing a security boundary, read [Writing the behaviour
list](references/behaviour-list.md) and list what to confirm and what remains
unverified. Skip the lists for single-site fixes, refactors and config edits
when the test or `done-contract` already states the whole contract.

Put sourced invariants first for shared state. For every boundary covered
by `software-design`'s security gate, answer the gate and pair each allowed
case with a refused one.

Write list items, test names and comments for someone who knows the domain
but not the code. Use one sentence per behaviour: what the caller does and
what must happen. Split multiple conditions. Use the caller's words, not
variables, data structures or test terms; put code names in parentheses
after the sentence if needed. Define coined terms and abbreviations on first
use. In Japanese, keep the subject and particles and end on a verb, not a
noun or `=true`.

## Test doubles

Use the real thing unless it is slow, external or non-deterministic. Before
using or changing a double, read [Test doubles](references/test-doubles.md).
Prefer a fake, then a stub; mock only when the call itself is the contract.

## Characterisation tests before touching legacy code

When intent is unclear and existing checks miss an outcome, capture the
current result for representative inputs before refactoring. Use it as a
baseline for comparison, not as a specification. Label suspected quirks.
If the intended result is known, use it for regression tests; do not make
a known defect the expected behaviour. Keep fixes separate from refactoring.

## Property-based tests where the contract is a property

Keep direct examples for simple rules. For interacting conditions, rounding
at a threshold or order-dependent state, follow [Searching for a
counterexample](references/counterexample-search.md). Enumerate small
domains and short sequences with ordinary loops first. For larger domains,
stateful tests, races or model checking, read [Property-based tests and
models](references/property-tests.md) before choosing a generator or model.

## Differential tests where the old system is the oracle

When a rewrite or migration must keep behaviour and the old implementation
still runs, feed both the same inputs and diff the outputs: generated inputs
or a sample of real traffic, not only hand-picked examples. Normalise what
may legitimately differ (whitespace, ordering, timestamps) and keep the
intended differences as an explicit list; any other difference is a bug or
an unannounced breaking change.

## Blast radius of an existing diff

When asked what a diff could break, or when a small diff's safety is
unclear, follow [Blast radius](references/blast-radius.md) to trace and
report the assumptions beyond the immediate callers.

## Mutation check before finishing

For each realistic mistake (wrong value, wrong branch, missing side effect
or validation), identify which observation would change. If none would,
strengthen the check or report the gap if blocked. When detection is in
doubt, try a safe, isolated counterexample where permitted. Distinguish a
predicted failure from one you actually observed. Use the viewpoint walk
for missing cases that have no code to mutate.

Sources: obra/superpowers `test-driven-development/writing-good-tests.md`
(name the break, mock gates, mutation check); addyosmani/agent-skills
`test-driven-development` (discover the stack first, real over fake over
stub over mock, DAMP); Feathers, *Working Effectively with Legacy Code*
(characterisation tests); Khorikov, *Unit Testing Principles, Practices, and
Patterns* (邦訳『単体テストの考え方/使い方』; depth by kind of code); 市川裕也
「AIがテストを書く中で、『あるべき仕様』を単体テストで担保するために工夫して
みていること」, future-architect.github.io/articles/20260615a (behaviour
list before implementing, exclusion vocabulary, readable behaviour items);
poteto's pstack `blast-radius` (`cursor/plugins`); Addy Osmani, "How the
Claude Code team thinks about verification" (claude.dev, 2026-11-16;
differential tests); karamage「【TLA+】AIにテストケースを書かせるな。ルールを
書け」, zenn.dev/karamage/articles/73027ee36796dc (2026-11-21; rules over
cases, check-then-act, Quint model checking and model-based testing).
