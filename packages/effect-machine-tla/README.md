# `@typeonce/effect-machine-tla`

Bounded model checking for Effect Machine.

The package starts with an intentionally narrow claim: it turns a completed
`MachineTest.explore` result into a deterministic graph and a
`bounded-observational` certificate. A complete certificate means the planner
graph is exhaustive only relative to the concrete event representatives and
state equivalence supplied to that exploration. It is not yet a claim that an
independent TLA+ translation agrees with the planner.

```ts
import { verifyExploration } from "@typeonce/effect-machine-tla"
import { MachineTest } from "@typeonce/effect-machine/testing"

const verification = verifyExploration(
  MachineTest.explore(machine, {
    events: finiteEvents,
    stateKey: ({ snapshot }) => snapshot.value.count
  }),
  {
    backend: { name: "@typeonce/effect-machine", version: "0.31.0" },
    machine: { name: "counter", revision: 1 },
    domain: { counts: [0, 1, 2], events: ["Increment", "Reset"] },
    state: ({ node }) => ({
      configuration: node.configuration,
      count: node.snapshot.value.count
    }),
    action: ({ edge }) => ({ event: edge.event._tag })
  }
)
```

State, action, machine, and domain projections must be strict portable values:
null, booleans, finite numbers, strings, arrays, and plain objects. Class
instances, functions, symbols, sparse arrays, accessors, cycles, and
non-enumerable data are rejected. Two explored nodes may not project to the
same portable state.

The foundation also exports:

- exact canonical graph comparison;
- a TLC action-labeled DOT decoder;
- a time- and output-bounded `tla2tools.jar` runner with typed operational
  failures;
- versioned certificate metadata and deterministic SHA-256 hashes.

TLC and Java are development-time verification dependencies. They are not
loaded by the Effect Machine runtime.
