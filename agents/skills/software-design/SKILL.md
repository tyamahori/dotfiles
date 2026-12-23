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

- **Deep modules.** Hide complexity behind a small interface. Can callers do
  more while knowing less? Remove pass-through layers.
- **Cohesion.** Group code that changes together. Split modules with unrelated
  reasons to change; gather one rule scattered across files.
- **Trust boundaries.** Parse untrusted input, files, environment and external
  responses once at the edge into typed values the core can trust.
- **Invariants.** Make invalid states unrepresentable, e.g. mutually exclusive
  variants instead of independent flags. Otherwise enforce the rule in one
  constructor or transition. Could another caller bypass it?
- **Errors.** Follow project policy or choose one if none exists.
  Represent expected outcomes explicitly;
  fail fast on defects or infrastructure failures. Add context at boundaries.
  Never swallow failures or lose data; eliminate impossible error cases.
- **Abstraction.** Wait for three concrete examples of the same shape or an
  actual boundary to swap now. No speculative flags, config or wrappers.
- **Readability.** A reader should see the entry point, data flow, state
  changes and failure paths in thirty seconds. If not, simplify.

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

For auth, permissions, secrets, untrusted input, file or command execution,
outbound requests or CI/deploy privileges, **before writing**, read and
answer the [full security gate](references/security-gate.md). Pair allowed
and refused cases. The independent review, sandbox requirements and reporting
limits there are mandatory; a guidance review never authorizes a full audit.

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
