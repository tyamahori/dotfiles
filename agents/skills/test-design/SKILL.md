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

Before editing or delegating, name what must change, stay the same, or never
happen. For each material risk, describe a plausible failure and the
observable result that would distinguish it from success. Give workers
those criteria before ruling any verification method in or out. Respect
the user's scope and the repository's required checks.

Use the smallest reliable check that can see that failure. Reuse existing
checks when they can tell the difference. A type check can settle a type
rename. For scrolling, a component mounting says nothing about where the
viewport stops. Measure its position and timing in a browser; use a recording
to judge motion. For a performance budget, measure under the specified load.

Separate evidence for this change from protection against recurrence.
When a consequential or likely regression can be detected reliably and
repeatedly, close gaps in automated coverage in this change at the narrowest
layer that observes the outcome. A one-off visual comparison may suffice
for a low-risk styling adjustment. State what the evidence leaves uncertain.

## Which tests a change needs

When writing tests, follow the repository's runner, layout and naming.
Read two neighbouring test files for examples and size.

| Change | Verification |
| --- | --- |
| Bug fix | Pair a reproduction that fails for the reported reason before the fix and passes after with a working case that passes on both versions, using the same caller steps. Reuse existing coverage. Include affected sibling callers and each viewpoint marked *test* below. |
| New behaviour | Verify each observable contract: the happy path, relevant boundaries (empty, one, max, off-by-one) and errors the caller must handle. Automate the cases marked *test* in the walk below. |
| Refactoring, dependency upgrade or replacement | Check the outcomes that must survive, even when the surrounding code has tests. Compare before and after where needed. Characterise unclear behaviour first (below); separate intentional behaviour changes. |
| Public interface change | Existing tests updated to the new contract; a migration-path test only if consumers can hit both shapes at once. |
| Script, hook, skill, config | Run it against controlled input and assert output, exit code, or side effect. Never assert that the source contains a line. |
| Trivial forwarding, constants, getters, wiring | None. Assert the first consumer-visible result that depends on them instead. |
| Prose for humans | None. |

If the fix crosses an external boundary, try a failed call or malformed
reply and check the caller sees the specified outcome. A later successful
step must not mask an unresolved failure. If retries or competing cleanup
paths can repeat an effect, exercise both paths and check the effect occurs
exactly once on success, never on a rejected request.

Discard scratch checks once their evidence is captured. Keep regression
checks with the repository's tests, sized like their neighbours.

## Walk the viewpoints before choosing tests

A missed viewpoint is the bug no test, review, or mutation check catches:
when nobody thought of a case, the code has no branch for it either, so
reading or mutating the code reveals nothing. Derive viewpoints from the
contract (ticket, spec, the inputs and environments a caller can actually
produce), not from the branches the code already has.

For new behaviour and bug fixes, first place the code in the depth table
after the viewpoints, then walk every row and mark it *test*, *covered
elsewhere* (naming the upstream or existing test that covers it), *not
applicable* (with a one-line reason), or *out of scope*. A row that applies
but sits outside the code's depth is *covered elsewhere*, never *not
applicable*; if no test covers it yet, it is *test*, written at the layer
whose depth includes it:

| Viewpoint | Ask |
| --- | --- |
| Input domain | Equivalence classes and their boundaries; null, empty, whitespace, very long, non-ASCII, negative, duplicate, unsorted, malformed. |
| State | Each state the target can be in when called: first run, already done, half-finished after a failure. Invalid transitions. The same operation twice (double submit, retry, re-running an idempotent script). |
| Combination | Conditions that change the outcome together: a decision table when two or more flags or inputs interact. |
| Time | Timezone and DST, month end and leap day, expiry exactly at the boundary, a clock that moved backwards. |
| Dependencies | Each way a dependency fails: missing, timeout, partial or out-of-order response, permission denied, rate limit. |
| Concurrency | Two callers at once, a write racing a read, re-entry. Check-then-act: a value read when the user confirms (stock, balance, permission) is changed by someone else before the commit. |
| Authority | Both directions for every actor the feature serves, logged out and the lowest role included: allowed actors still succeed, the rest are refused (unauthenticated, unauthorised, another tenant's or user's resource). After an auth or middleware change, run each feature it now covers as a logged-out visitor. Escaped once: an auth change made a feature meant for logged-out visitors require login, and no test ran logged out. |
| Environment | OS and version differences, a tool missing from PATH, absent or old-format config and data. |
| Scale | Zero, one, many, more than fits in memory or on one page. |
| Sibling paths | Other callers and entry points that reach the changed code. |

How deep the walk goes depends on the kind of code:

| Code | Depth |
| --- | --- |
| Domain logic, algorithms, parsers, validation | Every applicable row, thoroughly: boundaries, decision tables, state transitions. Bugs here are cheap to test and spread downstream. |
| Orchestration (controllers, use cases, command entry points, glue calling several parts) | One representative happy path, plus failures that appear only when the parts are combined (a later step fails after an earlier one succeeded). Do not re-test value ranges the logic's own tests cover. |
| Presentation (CLI output, formatting) | Structure only (headers, column order, row count); values belong to the tests of the code that computes them. Move input validation into a pure function and test it there. |
| Trivial code | None (see the table above). |
| Logic tangled with many dependencies | Split it first (pure logic out, a thin shell around the I/O), then test each part at its depth. Needing many mocks to reach one rule is the signal. |

When a bug escapes, add the viewpoint that would have caught it to the
viewpoint table in the same change as the fix: a new row, or a sharper
question in an existing one. Phrase it generically; this file is public.
The viewpoint table is the record of what has been missed before.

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

## Name the break before writing the body

State the production change that would make this test fail, then classify
it:

- **A bug** (wrong branch, missing side effect, wrong argument, off-by-one,
  missing validation of empty, zero, nil, unauthorised, or malformed input):
  write the test.
- **Only an intentional decision** (a constant's value, message wording,
  private structure, a call order nothing depends on): a change detector.
  Test the behaviour that depends on the decision instead; not
  `MAX_RETRIES == 5` but "the sixth attempt never happens".
- **Nothing**: redesign around an observable behaviour or drop the test.

## What to assert

Assert what a consumer observes: return value, persisted state, emitted
event, response body, exit code. Derive the expected value by hand, as a
literal or a hand-checked fixture, never by calling the code under test or
its helpers; a mirror assertion passes whatever the code does. Table-driven
tests with literal `want` columns are the preferred shape for several inputs
of one behaviour.

For a bug fix, the expected value is the intended behaviour, not what the
buggy code returns today (two notifications sent: expect one). Never weaken
an existing assertion (`toBe(1)` to `toBeGreaterThanOrEqual(1)`) to make a
change pass; change it only when the intended behaviour itself changed, and
say why in the commit body.

Test your contract at your boundary, not the framework's mechanics: the route
you register, the query you emit, the payload you produce. Asserting that the
router invokes a registered handler is the router's test. When a dependency's
behaviour genuinely surprised you, one narrow characterisation test naming
the assumption is enough.

One behaviour per test, named by behaviour, condition, and outcome
(`rejects expired token`, `returns empty list when no orders`), not by the
method it calls. Arrange, act, assert. Keep the arrange readable in place
(DAMP over DRY): helpers for setup are fine, helpers that hide the assertion
are not.

## Test doubles

Use the real thing unless it is slow, external or non-deterministic. Before
using or changing a double, read [Test doubles](references/test-doubles.md).
Prefer a fake, then a stub; mock only when the call itself is the contract.

## Sizes and determinism

Push each test to the smallest size that can catch its break: unit for the
pure core (milliseconds, no I/O), integration for one real boundary (DB,
file, subprocess), end-to-end for a few critical paths only. Inject the clock
and randomness; no sleeps, no order dependence, no shared mutable fixtures;
every test passes alone and in the full suite. A flaky test is a bug to fix
or a test to delete, never one to retry.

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

## Delete these on sight

Tests that pin wording, private structure, or source text; mirror
assertions; bare "does not throw" or "length grew"; tests that can fail only
through a crash; tests whose setup and assertion share the same object;
same-path parameter rows that exercise nothing new; tests written for
coverage that check no outcome. This applies regardless of who wrote them;
never re-pin such a test to the new text.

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
