# Writing and changing tests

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

## Sizes and determinism

Push each test to the smallest size that can catch its break: unit for the
pure core (milliseconds, no I/O), integration for one real boundary (DB,
file, subprocess), end-to-end for a few critical paths only. Inject the clock
and randomness; no sleeps, no order dependence, no shared mutable fixtures;
every test passes alone and in the full suite. A flaky test is a bug to fix
or a test to delete, never one to retry.

## Delete these on sight

Tests that pin wording, private structure, or source text; mirror
assertions; bare "does not throw" or "length grew"; tests that can fail only
through a crash; tests whose setup and assertion share the same object;
same-path parameter rows that exercise nothing new; tests written for
coverage that check no outcome. This applies regardless of who wrote them;
never re-pin such a test to the new text.
