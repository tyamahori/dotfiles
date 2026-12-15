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

## Write the behaviour list when planning multi-behaviour or high-risk changes

The walk's result is for a human to check before code exists, where a wrong or
missing behaviour is cheapest to catch. Write the two lists below when drafting
a plan, adding multi-behaviour functionality, changing state touched by several
actors or steps, or crossing a security boundary. Skip them for single-site
fixes, refactors, and config edits where the test or `done-contract` already
states the whole contract.

- **Behaviours to confirm**: name the check and expected observation for
  each outcome, including those preserved by a refactor. Count an existing,
  integration or manual check here when it observes the outcome.
- **Behaviours left unverified**: state why and what could still go wrong.
  Distinguish out-of-scope risks from viewpoints that do not apply.

When the change holds state that several actors or steps touch (stock,
money, balances, quotas, permissions, a multi-step flow), put first in
**Behaviours to confirm** the rules that must hold after any sequence of
operations, by anyone, in any order: 「売れたチケットの枚数は、最初の在庫数を
超えない。」 Each rule names its source (ticket, spec, the user's words). A
rule read off the implementation is no oracle: code and tests written from
the same assumptions miss the same cases and pass together. The rules are
what the user checks. Generate the cases that exercise them by enumeration
or with a stateful property test (below).

When the change touches authentication or authorization, secrets, untrusted
input, file or command execution, outbound requests, or CI/deploy privileges,
answer `software-design`'s security gate, and for each touched boundary list
the refused case beside the allowed one: the Authority row's two directions; a
hostile input (a path that climbs out of its root, shell metacharacters, an
oversized value) rejected or kept inert; a secret that never reaches logs,
output, or argv; an outbound request to an unintended destination refused. The
allowed case keeps its own item, so a change that refuses everyone still fails
a test.

In the final report, note only items that changed from the plan during
implementation instead of repeating unchanged lists.

Write each item so that someone who knows the domain but not the code can
judge it. Test names and comments follow the same rules.

- One sentence stating what the user or caller does and what must then
  happen. One behaviour per item; split an item that carries several
  conditions.
- The user's words, not the code's: no variable name, internal data
  structure, or test term as subject or predicate. Name code, if needed, in
  parentheses after the sentence. Define a coined term or abbreviation at
  first use.
- In Japanese, end on a verb, not a noun or `=true`, and keep the subject
  and particles.

Not `auth middleware coverage for public routes`, but
「ログアウトしている利用者が公開ページを開くと、ログインを求められずに表示される。」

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

## Test doubles: real, then fake, then stub, then mock

Use the real thing until it is slow, external, or non-deterministic
(network, third-party service, clock, randomness, a large filesystem). Then
prefer, in order: a **fake** (working in-memory implementation of the same
interface), a **stub** (canned answer), a **mock** (asserts how it was
called). A mock is right only when the call itself is the contract: a
notification was sent once, with this payload.

Rules that hold at every level:

- Mock the level below the side effects the test depends on. Learn what the
  real method does first; a mock that swallows the config write the assertion
  reads passes for the wrong reason.
- A double mirrors the complete real structure, all documented fields, not
  just the ones this test reads; partial doubles pass while integration
  breaks.
- The mock earns no assertions about its own existence. If the assertion
  fails only when the mock is removed, unmock it or delete the assertion.
- A "was not called" assertion also passes when the test never reaches the
  call site or watches the wrong dependency. Pair it with a case that drives
  the same dependency with inputs that require the call, and asserts it.
- Give each branch (success, error, malformed) its own fixture, so the wrong
  branch cannot satisfy the expectation.
- Cleanup only tests need lives in test utilities, never as a method on the
  production class.
- Mock setup longer than the test logic, or breaking whenever the mock
  changes: switch to an integration test with real components.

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

For interacting conditions, rounding near a threshold or order-dependent
state, follow [Searching for a counterexample](references/counterexample-search.md).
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

## Differential tests where the old system is the oracle

When a rewrite or migration must keep behaviour and the old implementation
still runs, feed both the same inputs and diff the outputs: generated inputs
or a sample of real traffic, not only hand-picked examples. Normalise what
may legitimately differ (whitespace, ordering, timestamps) and keep the
intended differences as an explicit list; any other difference is a bug or
an unannounced breaking change.

## Blast radius of an existing diff

When a diff looks small but you cannot vouch for it, or someone asks what it
can break, look for breakage grep does not show; listing callers is grep's
job, not this one.

1. Describe the behaviour the diff adds, changes, or removes, including what
   the diff does not spell out.
2. Find the one or two facts that make it safe ("this call only drops caches
   that are already invalid"). Most scary-looking changes are made safe by
   one such fact, so spend time here before enumerating risks.
3. Look where grep does not reach: the source and local patches of the
   library version in use, timing (microtasks, teardown), the JSON an API
   returns, DB columns, wire formats and other-language readers of the same
   bytes, feature flags, consumers several hops downstream.
4. For each safety fact, state how far you raised it: (1) asserted, worthless
   alone; (2) cited `file:line` or the library source; (3) traced the failure
   path step by step to show it is unreachable; (4) ran a script or test that
   calls the real code; (5) reproduced it in the running app. Raise it to (4)
   when that is cheap and paste the output; below that, call it unproven.

Report the safety facts with their level and evidence, what you checked and
found fine, and the smallest test or repro to run before merging.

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
