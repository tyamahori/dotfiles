# State, time and concurrency

**Facts, not derived state.** Persist and pass facts; compute views. Cached
or duplicated derived data needs an owner and an invalidation rule, so leave
it out until measured. Prefer a schema constraint to application code for
uniqueness, non-null, and referential integrity. *Which value is the source
of truth for this?*

**Time and concurrency are inputs.** Inject the clock and randomness. A
check-then-act sequence on shared state is a race; claim atomically (unique
constraint, compare-and-swap, `INSERT ... ON CONFLICT`). Any remote call has
three outcomes, success, failure, and unknown; record the intent before
calling out so a timeout after the effect applied can be resolved. *What
happens when two of these run at once, or the call times out after the
effect applied?*

**Re-runs converge; writers do not share.** A state-mutating step must reach
the same end state when it runs twice or after the previous run crashed at
any point: read the current state, compare it with the goal, apply only the
difference. Anything a run leaves behind (lock, temp file, half-written
record, claimed job) must be recognisable as stale by the next run; write to
a temp path and rename into place. Before adding a lock, ask whether the
concurrent actors need one shared write target at all: give each its own
file, key, or branch and merge when reading. Serialize (lock, single writer,
compare-and-swap) only when one shared target is a real invariant;
instructions and conventions are not concurrency control. *What happens if
this runs twice, crashed halfway, or two actors write at once?*
