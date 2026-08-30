---
"@typeonce/effect-machine": minor
"@typeonce/effect-machine-tla": minor
---

Extend `MachineTest.FiniteModel` with finite emitted-event tags and bounded
child identities. Transition observations now retain portable `SendTo` and
`Stop` commands plus emissions at both microstep and macrostep boundaries.

Rich verification can classify public events as finite Effect, timer, or child
outcomes. The outcome manifest is validated, included in the certificate and
domain hash, and explored without executing opaque Effects, clocks, or child
runtimes.
