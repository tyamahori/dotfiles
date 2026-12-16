---
name: software-design
description: >
  Load before fixing bugs; designing module boundaries, public interfaces,
  error policy or data models; refactoring beyond a rename; writing design
  docs or making decisions that outlive a commit (ADR); or changing auth,
  secrets, untrusted input, file/command execution, outbound requests or
  CI/deploy privileges. Covers TS/JS design, security gates and independent review.
---

# software-design

Ponytail decides how much to build; this skill decides the shape of what gets
built. Review skills (`verified-review` and its entry points) check the result
afterwards; apply this before and while writing. Harness and repository rules
take precedence over the norms below.

## Discover the repository's shape first

Read the neighbouring module, its tests, and any architecture note (README,
`docs/`, ADRs) before designing. Existing layering, error style, naming, and
directory layout override this skill; a second convention beside an existing
one is a defect, not a design choice. When the existing convention is the
problem, change it in its own commit with the reason in the body, or record
an ADR; never introduce the new style piecemeal.

Before changing code that looks wrong, find out why it is that way: its
Why-not comment, then `git blame` or `git log -L` to the commit that
introduced it and that commit's body, then the linked PR or issue. "Nothing
found" is a finding; report it instead of inventing a reason. Before
proposing the change, list what must be preserved, what changes, what stays
untouched, and which risks remain unverified.

For a bug fix, trace one working request through the same path before choosing
a fix. Name what the caller supplies, what happens automatically, and what the
caller observes. Reject a fix that makes the caller acknowledge, retry, or
configure something new unless the requested contract requires that change.
Use this working request as the control in `test-design`.

## Design norms

Read the applicable guidance before designing:

- For module boundaries, caller-visible behaviour or CLI tools, read
  [Modules and interfaces](references/interfaces.md). Point dependencies
  inward, preserve observable contracts and keep tools composable. For a
  new public interface or unprecedented boundary, follow the sketch and
  prototype steps there before implementation.
- For data models, mutable or derived state, time, randomness, remote calls
  or concurrent work, read [State, time and concurrency](references/state.md).
  Store facts, make claims atomic, account for unknown outcomes and ensure
  retries converge. Separate writers before adding locks.

**Deep modules.** An interface should be small relative to the functionality
it hides. A module whose interface is as large as its implementation
(pass-through methods, one-line wrappers, a "manager" forwarding to one
callee) adds a layer without hiding anything; inline it. *Does the caller
need to know less than before?*

**Thirty-second trace.** A new reader should be able to say where a value
comes from and what can change it within thirty seconds; if not, there is a
layer or a piece of state too many, and it gets removed rather than
documented. *Can a reader answer "where does X come from, what changes X"
for each value or piece of state they must trace to follow this change?*

**Validate at trust boundaries, trust inside.** User input, third-party
responses, environment, and files are untrusted; parse them into typed values
once at the edge and let internal code assume them valid. Re-validating
between internal functions hides which layer owns correctness. *Where does
this value cross a trust boundary, and is it parsed there exactly once?*

**Invariants in one place.** State what must always hold (non-empty cart,
unique key, ordered range) and enforce it where the value is created
(constructor, factory, DB constraint), not in every consumer. Prefer types
that make the illegal state unrepresentable: a sum type over a flag plus a
nullable, a parsed `Email` over a `string`. *Which single site guarantees
this invariant, and can a caller bypass it?*

**One error policy.** Follow the codebase's existing one; if there is none,
pick one and apply it everywhere. Expected outcomes (not found, invalid
input, conflict) are return values or a documented error type; programmer
errors and infrastructure failures fail fast. Define errors out of existence
when a total definition is safe (deleting a missing row is a no-op, an
out-of-range slice is empty). Add context where an error crosses a layer;
never swallow it, never catch-log-continue on the path that owns the data.
*Can the caller tell an expected outcome from a bug, and does any path drop
the error?*

**Abstract at the third concrete case, or at a boundary that must swap now.**
An interface with one implementation, a factory for one product, a config
knob for a value that never changes, a base class "for later": all
speculative generality, all deleted. Introduce the abstraction when three
call sites share the same shape, or when the seam is needed today for a
test double or a real second implementation. *What concrete second case
exists right now?*

**Cohesion by change axis.** Things that change together live together; a
module you describe with "and" is two modules. Shotgun surgery (one change
touching many files) and divergent change (one file changed for unrelated
reasons) are the two symptoms. *If requirement X changes, how many files
move?*

## TypeScript and JavaScript

Before writing or changing TS/JS code, read
[TypeScript and JavaScript](references/typescript-javascript.md) for the
language-specific design norms and lint limits. Runtime and verification
guidance remains in `efficient-ts-js`.

## Gate before writing

Answer each in one line; a blank answer means the design is not ready.

1. Which existing module does this belong to, and why not there?
2. What does the caller need to know (interface), and what is hidden (depth)?
3. Where does untrusted data enter, and what type does it become?
4. What must always hold, and which site enforces it?
5. What does failure look like to the caller?

## Security gate

Answer it when a change touches authentication or authorization, secrets,
untrusted input, file or command execution, outbound requests, or CI/deploy
privileges. Question 3 above already places the trust boundary; answer each of
these that applies in one line:

1. Who may do what to which resource, and who must be refused (a logged-out
   visitor, the lowest role, another user's or tenant's resource)?
2. Where is the allow/deny decision made? It belongs to the trusted server
   or the resource's owner, on every path to the action, never to a client,
   a UI state, or a value the caller supplies.
3. Which existing API makes the dangerous form impossible: parameterized
   queries, an argv array without a shell, a path joined and then checked to
   stay under its root, the repository's own auth and secret helpers? No
   hand-rolled escaping or crypto.
4. Does a failed or missing check refuse, and does the error stay silent
   about secrets and internals?
5. As applicable: do secrets come from the environment or a secret store and
   stay out of logs, output, argv, URLs, and commits; does untrusted work
   have size and time limits; do outbound requests reach only intended
   destinations; do CI jobs get least permissions and no persisted
   credentials?

A flagged diff then gets an independent review: a fresh-context reviewer
reads the diff and its callers with `security-audit` in guidance mode,
using only the parts relevant to the touched boundary. Loading that skill
authorizes neither its six-phase full audit, output directory, and report
files, which run only when the user asks for a full audit, nor live probes,
paid scans, or Strix runs. The review runs once: after fixes, rerun only
each adopted finding's check, and list a new finding below high as a
follow-up in the report instead of starting another round.

The review inspects source read-only. Executing target code in it (builds,
tests, fixtures, reproductions) follows `security-audit`'s universal
execution safety in either mode: an OS-enforced sandbox with no external
network, an environment built from an allowlist with a scratch `HOME`, a
read-only target and toolchain with writes only to scratch, and low CPU,
memory, process, file-size, disk, and time limits. An ordinary agent sandbox or an
OrbStack container alone does not provide this. Without every control the
reviewer executes nothing and reports the point as needs-validation with a
safe plan. The implementer's tests stay development work, not evidence of a
sandboxed audit, and the reviewer does not escape these limits by calling
its own reproduction a development test.

Report the refused cases that were tested, what stays unverified and why,
and any limit or refusal the reviewer hit. Never call a change safe because
the skill was read or the review found nothing.

## Refactoring

Refactor when the current shape resists the change you need (make the change
easy, then make the easy change), or on green after a feature lands.
Behaviour change and refactoring never share a commit.

Before refactoring, read [Refactoring](references/refactoring.md) for the
required sequence, verification and commit discipline, and smell-to-move table.

## Design docs

A design doc is the pre-implementation counterpart of an ADR: an ADR
records one decision, a design doc lays out a project so reviewers can find
the wrong decision before code exists. Write one when two or more hold:
several people implement it; more than about three months of work; it runs
in production for years; goals or requirements are ambiguous; a
catastrophic risk (security, data loss, legal) can be prevented at design
time. One "yes" is worth a one-pager; none means skip it.

Before drafting or reviewing a design doc, read
[Design docs](references/design-docs.md) for the content filter, required
sections, implementation-readiness criteria, how to review one, and
repository conventions.

## ADRs

Write an ADR for a decision that outlives a commit and is expensive to
reverse: a dependency or framework, a data model, a service or module
boundary, a protocol or API style, build or hosting. Local code choices go
in the commit body (Why) or a code comment (Why-not), not in an ADR.

Before creating or superseding an ADR, read [ADRs](references/adrs.md) for
repository placement, numbering, the template, and accepted-decision handling.

Sources: Ousterhout, *A Philosophy of Software Design*; Martin, *Clean
Architecture* (dependency rule); Raymond, *The Art of Unix Programming*
(do one thing, composition, silence on success); Fowler, *Refactoring*;
Feathers, *Working Effectively with Legacy Code*; Nygard's ADR format;
Lynch, "How to Write an Effective Software Design Document"
(refactoringenglish.com); addyosmani/agent-skills
`api-and-interface-design` and `documentation-and-adrs`; poteto's pstack
(`cursor/plugins`: `architect`, `why`, `principle-make-operations-idempotent`,
`principle-separate-before-serializing-shared-state`,
`principle-minimize-reader-load`); google/elephant-goldfish-model
(implementation-readiness, comprehension and zoom-out standards, resolve,
drift report).
