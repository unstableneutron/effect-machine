---
"@typeonce/effect-machine-tla": minor
---

Add `@typeonce/effect-machine-tla` with strict portable graph encoding, exact
graph comparison, bounded TLC execution, TLC DOT decoding, and honest
observational certificates over `MachineTest.explore`.

Observational certificates distinguish complete exploration from truncated
results and state explicitly that their claim is relative to the supplied
finite event representatives and state equivalence.

Strong mode adds a serializable finite IR for flat control states, finite
string/boolean/integer variables and event payloads, declarative guards,
simultaneous updates, and invariants. It independently compiles that IR to
TLA+, executes it through the real Effect Machine planner, and issues an
equivalence certificate only when TLC proof and exact graph comparison both
pass.
