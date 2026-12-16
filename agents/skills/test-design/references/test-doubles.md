# Test doubles: real, then fake, then stub, then mock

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
