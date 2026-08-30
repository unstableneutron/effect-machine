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

## Rich finite statecharts

Rich mode accepts `MachineTest.FiniteModel`, the serializable statechart AST
already used by Effect Machine's independent reference interpreter. It covers
compound and parallel states, shallow/deep history, deterministic choices,
always and completion transitions, finite raised and emitted events, and
portable commands addressed to bounded child identities.

```ts
import { RichExpr, verifyRichModel } from "@typeonce/effect-machine-tla"

const result = verifyRichModel(model, {
  jar: "/path/to/tla2tools.jar",
  plannerVersion: "0.31.0",
  tlcVersion: "1.8.0",
  externalOutcomes: [
    { event: "LoadSucceeded", source: { _tag: "Effect", id: "load", result: "success" } },
    { event: "TimeoutFired", source: { _tag: "Timer", id: "deadline", result: "fired" } },
    { event: "ChildDone", source: { _tag: "Child", id: "worker-0", result: "done" } }
  ],
  invariants: [{
    name: "history pseudo-state is transient",
    predicate: RichExpr.not(RichExpr.active("workspace.exact"))
  }]
})
```

The verifier compares three artifacts:

1. A complete BFS graph from `MachineTest.interpretModel`, which is independent
   of the planner and finite-model compiler.
2. A complete BFS graph from the compiled real Effect Machine planner.
3. TLC's graph for an explicit finite relation generated from the reference
   graph.

Planner/reference edges include the public event and all internal microsteps:
selected transition branches, intermediate logical states, exit/entry paths,
raised events, emitted events, portable `SendTo`/`Stop` commands, and
completion. Macrostep command/emission aggregates are compared as well, so a
planner cannot pass by retaining the right microsteps but exposing the wrong
execution plan. Startup choice, always, completion, commands, and emissions
are compared separately. Hitting any depth, state, or transition budget
returns a `truncated` certificate and TLC is not run.

### Abstract work and bounded children

Effects, timers, and child runtimes are never executed during verification.
Their possible finite observations are declared as ordinary public events and
classified with `externalOutcomes`. The statechart decides when each outcome
is enabled; delivery in any other state remains an observed ignored-input
self-loop. This gives the environment a finite nondeterministic choice without
calling a network, waiting on a clock, or starting an actor.

Every child command and child outcome must reference an identity in
`FiniteModel.children`, which is capped at 32 identities. The executable
finite-model subset stages only portable `SendTo` and `Stop` commands. It does
not serialize closures, run dynamic spawn logic, or claim equivalence for a
child implementation. Model child lifecycle state in the parent and enumerate
its finite `done`, `failed`, and `stopped` outcome events instead.

The sorted outcome manifest and its hash are retained in the certificate and
contribute to `domainSha256`. Reordering the declarations therefore does not
change the checked domain, while adding or changing an outcome does.

The certificate claim is intentionally
`explicit-reference-relation-checked-by-tlc`. TLC checks reachability and the
serialized `RichExpr` invariants over that relation, then reproduces its exact
observed graph. TLC does not independently compile rich statechart semantics;
the independent semantic check is the exact reference/planner comparison.

Rich verification inherits `MachineTest.compileModel`'s executable subset.
Models rejected by that compiler receive an operational failure rather than a
certificate. In particular, the current compiler cannot construct an initial
choice nested in one region of a root parallel snapshot; verify those features
in separate finite compositions until the core compiler supports that cross
product.
