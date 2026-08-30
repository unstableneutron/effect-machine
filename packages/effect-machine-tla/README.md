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

## Strong finite verification

Strong mode accepts a serializable finite IR rather than arbitrary JavaScript
callbacks. Guards, simultaneous updates, and invariants use `StrongExpr`, so
the package can compile them independently to TLA+ while executing the same IR
through a generated Effect Machine planner shell.

```ts
import { StrongExpr, verifyStrongModel } from "@typeonce/effect-machine-tla"

const result = verifyStrongModel({
  name: "Counter",
  controls: ["idle"],
  variables: [{ name: "count", values: [0, 1, 2] }],
  events: [{ name: "Increment", payloads: [{ amount: 1 }] }],
  initial: { control: "idle", values: { count: 0 } },
  transitions: [{
    source: "idle",
    event: "Increment",
    guard: StrongExpr.lessThan(StrongExpr.variable("count"), StrongExpr.literal(2)),
    updates: {
      count: StrongExpr.add(StrongExpr.variable("count"), StrongExpr.event("amount"))
    }
  }]
}, {
  jar: "/path/to/tla2tools.jar",
  plannerVersion: "0.31.0",
  tlcVersion: "1.8.0"
})
```

The verifier runs in this order:

1. TLC checks `TypeOK` and the declared invariants.
2. Effect Machine exhaustively explores every concrete input, including
   ignored and guard-disabled self-loops.
3. TLC dumps its action-labeled graph without symmetry reduction.
4. Initial states, states, and labeled edges are compared exactly.

Only a passing proof and equal graphs produce a
`finite-tla-planner-equivalence` certificate with status `equivalent`.
Invariant violations return a `proof-failed` certificate before planner
exploration; compiler or planner disagreements return `graph-mismatch`.

Strong mode currently supports finite string/boolean/integer variables,
finite portable event payloads, flat control states, deterministic guards,
simultaneous updates, and state invariants. Rich hierarchical statechart
semantics are layered on separately.
