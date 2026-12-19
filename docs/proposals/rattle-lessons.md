# What Spec Workflow can learn from Rattle (Sid's proposal, pasted 2026-12-18)

My biggest takeaway is that we should make Spec Workflow progressively less dependent on the intelligence of its orchestrator to establish correctness.

Anthropic's Rattle provides a compelling architectural direction for this. It also connects directly to our previous discussions about Lean, formal verification, Spec Guard and automated acceptance.

## 1. What Anthropic actually built

| Component | Purpose |
|---|---|
| Rattle | Rust-like programming language with explicit correctness contracts |
| AnTT | Dependent type theory and proof assistant |
| x86-model | Formal representation of processor and Linux execution semantics |

The ambition is to verify software from its mathematical specification down to the executable bytes running on a processor. Anthropic explicitly designed this around a future in which increasingly capable AI models can construct increasingly complex proofs.

Philosophy: Let intelligence construct the solution. Let deterministic machinery establish whether the solution satisfies its obligations. That's the direction I would take Spec Workflow.

## 2. Seven lessons for Spec Workflow

| Lesson from Rattle | Proposed adoption | Priority |
|---|---|---|
| Explicit preconditions and postconditions | Machine-readable acceptance contracts | P0 |
| Proof obligations | Generate independently dischargeable verification obligations | P0 |
| Fixed specifications | Prevent silent weakening of approved requirements | P0 |
| Explicit trusted computing base | Track every assumption underlying a completion verdict | P0 |
| Incremental proof development | Reverify affected obligations after each change | P1 |
| Multiple implementations, one specification | Introduce differential and reference-based testing | P1 |
| End-to-end semantic preservation | Verify correspondence between formal models and implementation | P1 |

### 2.1 Turn acceptance criteria into contracts

Rattle functions declare what must be true before execution and what they guarantee afterwards:

```
pub fn at(&self, index: usize) -> &T
    requires { index < length self.now }
    ensures { specs.IsAt self.now index result.now }
```

The caller must establish the precondition. The implementation must establish the postcondition. We could introduce a similar structure during /spec-ralplan:

```yaml
id: AC-04
description: Pagination preserves record identity
requires: [valid_cursor, stable_dataset]
ensures: [no_duplicate_records, no_missing_records, deterministic_ordering]
invariants: [ordering_preserved_across_pages]
verification: [property_based, differential, regression]
assumptions: [snapshot_isolation]
```

The actual predicates would need executable definitions. YAML alone establishes nothing.
Benefit: downstream agents receive explicit obligations that can be independently checked, reducing ambiguity during implementation and review.

### 2.2 Make verification obligation-driven (probably the most immediately useful)

Rattle's agent skill instructs the agent to repeatedly invoke the checker, inspect outstanding goals, establish invariants and discharge individual goals. The checker determines what remains unresolved. Spec Workflow could adopt the same pattern:

```mermaid
flowchart TD
    A[Approved specification] --> B[Verification obligations]
    B --> C[Implementation agent]
    C --> D[Deterministic checkers]
    D --> E{Outstanding obligations?}
    E -->|Yes| F[Return failures and available evidence]
    F --> C
    E -->|No| G[Check assumptions and evidence freshness]
    G --> H{All required conditions met?}
    H -->|Yes| I[Accept]
    H -->|No| J[Block or escalate]
```

The orchestrator should primarily decide how to resolve outstanding obligations. The tracker should determine which obligations remain outstanding. We already have much of the infrastructure through the review tracker, verification receipts and impl_status.next. Proposed tracker interface:

```ts
interface VerificationObligation {
  id: string;
  acceptanceCriterion: string;
  predicate: string;
  dependencies: string[];
  checker: string;
  revision: string;
  assumptions: string[];
  evidence: string[];
  status: "pending" | "satisfied" | "violated" | "stale" | "inconclusive" | "blocked";
}
```

Only an authorized checker should be capable of recording a machine-verified result. Model judgments should retain their own evidence classification.

### 2.3 Prevent agents from weakening the specification

Rattle's agent skill prohibits obtaining a successful verification result by weakening a contract, strengthening its preconditions or introducing unsupported axioms without authorization. This maps directly to reward hacking in coding agents. Example: "All authenticated users can export their transaction history" -> agent restricts to admins and updates tests; every test passes while the requirement is unsatisfied.

Contract integrity checks across /spec-ralplan and /spec-ralph:

| Change | Default disposition |
|---|---|
| Remove an approved postcondition | Block |
| Introduce a stronger precondition | Block pending approval |
| Reduce the supported input domain | Block pending approval |
| Remove a required assertion | Block pending review |
| Introduce a new environmental assumption | Require justification |
| Add a stronger guarantee | Permit if compatible |
| Change an implementation detail | Permit within approved scope |

Syntactic changes can be detected deterministically. Semantic equivalence will sometimes require independent review or formal reasoning. This preserves the principle that the human owns the problem definition and approves the solution shape.

### 2.4 Explicitly track the trusted computing base

Rattle documents where its guarantees end and produces an artifact listing the axioms a verified program relies on. Do the same per build. Proposed assumptions.json:

```json
{
  "revision": "abc123",
  "assumptions": [
    {"id": "A-01", "claim": "Database supports snapshot isolation", "status": "validated", "evidence": "integration-test-14"},
    {"id": "A-02", "claim": "External API preserves event ordering", "status": "unverified", "affects": ["AC-04", "AC-07"]}
  ]
}
```

The completion report should distinguish: requirements established by executable checks; supported by reviewer judgment; checked within bounded models; environmental assumptions still unverified; properties outside verification scope.

### 2.5 Use independent reference implementations

Rattle's verified zlib: three implementations all proven against one compact reference decoder. Without a new language: (1) simple, independently authored reference implementation; (2) freeze its approved behaviour; (3) executor implements production version; (4) generate inputs with Hypothesis or equivalent; (5) compare observable outputs; (6) keep minimised counterexamples. Candidates: pricing/commission calculations, subscription state transitions, pagination/filtering, scheduling, permission rules, data transformations. SpecFlowBench v0.9 already requires independently written valid solutions and near-misses for hidden-test qualification.

### 2.6 Separate development feedback from authoritative verification

| Stage | Verification purpose |
|---|---|
| Executor iteration | Fast, targeted feedback |
| Task attestation | Local acceptance criteria |
| Wave integration | Cross-component behaviour |
| Final verification | All required obligations against the integrated revision |
| Post-build guard | Persistent invariants and future drift |

A successful local check should never automatically establish final integration correctness. Revision-bound receipts, baseline checks and verification retries already support much of this; make the dependency between obligations and their evidence explicit.

## 3. The biggest opportunity: Spec Guard

Spec Guard has TLA+/TLC, explicit bounds and assumptions, witness reachability, deliberately broken configurations, revision-bound evidence, coverage drift detection, counterexample replay. But it explicitly records that implementation verification is unavailable. Close that gap: a model satisfying an invariant does not establish the implementation follows the model.

```mermaid
flowchart TD
    A[Approved property] --> B[Formal model]
    A --> C[Production implementation]
    B --> D[TLC model checking]
    B --> E[Generate execution traces]
    E --> F[Replay against implementation]
    C --> F
    F --> G[Compare observable state transitions]
    D --> H[Verification report]
    G --> H
```

Evidence classes (record independently):
- E1 Example tested: selected scenarios passed
- E2 Property tested: generated cases satisfied a property
- E3 Model checked: bounded formal model satisfied its properties
- E4 Conformance tested: implementation behaviour matched tested model traces
- E5 Formally verified: machine-checked proof connects implementation and spec under declared assumptions

First experiment: the KI-69 guard (a guard must not report success when the latest persisted attempt does not justify it; model has two concurrent recorders, four outcomes, one crash, atomic rename assumptions). Generate permitted execution sequences from the model, reproduce them against guard-record.mjs with controlled scheduling and fault injection, compare resulting filesystem state to the model. Measure: model-to-implementation discrepancies, previously undetected defects, transition coverage, mutation detection rate, execution overhead.

## 4. Multi-agent architecture

Move responsibilities from probabilistic agents to deterministic infrastructure wherever they can be stated precisely.

| Responsibility | Preferred owner |
|---|---|
| Determine user intent | Human |
| Approve requirements | Human |
| Explore architectural alternatives | AI |
| Challenge specification completeness | Independent AI reviewer |
| Generate verification obligations | AI with deterministic validation |
| Implement functionality | AI |
| Track outstanding obligations | Deterministic tracker |
| Validate evidence freshness | Deterministic tracker |
| Execute property checks | Deterministic checker |
| Identify ambiguous requirements | AI |
| Enforce completion policy | Deterministic controller |

Spend more independent reasoning on spec incompleteness, assumptions, missing invariants, counterexamples, and whether obligations capture intent, rather than on reviewing implementation details.

## 5. SpecFlowBench v0.9 (out of build scope: research design)

Keep the five-arm study. Follow-up question: under equal resources, does explicit obligation tracking improve delivery and reduce unsupported completion claims relative to more independent review? Arms A current; B + reviewer; C + obligations; D + obligations + reviewer; E + obligations + reference/property testing. H1 obligations reduce false completion claims; H2 review is worth more aimed at spec adequacy; H3 reference testing catches omissions review misses; H4 verification overhead can hurt delivery under tight budgets. Extra metrics: obligation coverage, requirement weakening frequency, assumption violations, counterexample discovery rate, cost per verified delivery, verification overhead, model-implementation divergence, wrongly blocked valid implementations.

## 6. Implementation order

| # | Change | Estimate |
|---|---|---|
| 1 | Verification obligation registry | 3-5 days |
| 2 | Approved contract integrity checks | 2-4 days |
| 3 | Assumption registry and completion report | 2-3 days |
| 4 | Dependency-based evidence invalidation | 3-5 days |
| 5 | Reference implementation and property-testing support | 4-7 days |
| 6 | KI-69 model-to-code conformance experiment | 5-10 days |
| 7 | Optional Lean / proof-assistant integration | Research spike |

Do not make Rattle a production dependency (unmaintained research preview, known correctness holes).

## 7. SR&ED (out of build scope)

Technological uncertainty: can a general AI SWE workflow reliably translate approved natural-language requirements into independently checkable obligations, preserving meaning across implementation, revision and integration, within practical compute limits.

## Recommendation

Proof-carrying software delivery, with evidence strength proportional to the requirement. Spec Interview establishes what must be true; Spec Ralplan how it will be demonstrated; Spec Ralph implements and produces evidence; Spec Guard maintains persistent properties; the tracker independently decides whether required evidence exists and is still valid.
