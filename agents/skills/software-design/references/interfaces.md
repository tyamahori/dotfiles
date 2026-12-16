# Modules and interfaces

**Dependency direction (the Clean Architecture rule).** Source dependencies
point inward only: entities and use cases know nothing of HTTP, DB,
filesystem, clock, UI, or framework; adapters at the edge depend on the
core, never the reverse. Where the core must call outward (a repository, a
gateway), the core owns the interface and the edge implements it. Crossing
a boundary passes simple data, not framework objects. Do not add the four
named layers to a small program: the rule is the direction, not the layer
count. *Can the core be exercised without network, disk, or a real clock,
and does any core file import an edge?*

**Observable behaviour is the contract (Hyrum's law).** Anything a consumer
can observe (ordering, timing, error text, undocumented fields) will be
depended on. Expose less; extend by addition (optional fields, new
functions) rather than modification; keep naming and list/filter shapes
consistent with the neighbours. *What am I exposing that I do not want to
support?*

**Do one thing, compose (UNIX philosophy).** A program, command, or function
has one job and stops there; combine small ones instead of growing one.
Tools speak plain text or one structured format (JSON lines) on stdin and
stdout so they chain; diagnostics go to stderr; success is silent and
failure is a non-zero exit. Prefer a filter over a mode flag, and a pipeline
of existing tools over a new binary. *Could this be two things joined by a
pipe or a call, and does its output feed the next tool unchanged?*

## Sketch the shape before filling it in

For a new public interface, or a boundary with no precedent in the
repository:

1. Write the call site first, the few lines a caller will write; then the
   types and signatures, with bodies that throw "not implemented". The
   sketch is the contract.
2. When the boundary is expensive to reverse and more than one shape is
   viable, sketch at least two structurally different ones (one function vs
   a stateful type, push vs pull), not two variants of one. Choose with the
   [gate questions](../SKILL.md#gate-before-writing), except when the shapes differ in what a user or
   caller can observe (layout, latency, interaction): then build a quick,
   throwaway prototype of each and choose on recorded output (screenshot,
   timing, read-back value). Record why the other lost: in the ADR's
   Alternatives when the decision warrants one, otherwise in the commit body.
   Otherwise sketch the neighbouring convention once.
3. While filling in the bodies, scrap the sketch and redesign when any of
   these appears: the same workaround in unrelated call sites; an `any`, a
   forced cast, or an argument the sketch did not have; a lock on state the
   sketch said was not shared; callers that must know the internal
   initialisation order; the same mismatch in two independent places. One
   occurrence is friction, not a reason to scrap.
