---
"@typeonce/effect-machine": minor
"@typeonce/effect-machine-tla": minor
---

Extend `MachineTest.FiniteModel` and its independent interpreter with finite
FIFO raised events.

Add rich finite-statechart verification for compound and parallel states,
choice, always and completion transitions, shallow/deep history, and raised
events. Rich certificates compare startup and observed microstep graphs between
the independent interpreter and real planner, then ask TLC to check and
reproduce the complete explicit finite relation.
