# Blast radius of an existing diff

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
