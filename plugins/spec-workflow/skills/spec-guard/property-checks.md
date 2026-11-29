# Property checks

How to draft the model for one known issue in the guard stage. SKILL.md says when the stage runs; this file says how to write the model so that `holds` means something.

A rule check replaces "one test per ordering" with one rule and a bounded check of every ordering. It only helps if the rule is observed in the right place and the model can reach the scenario that matters. The parts below (witness, broken configuration) exist for those.

## What you draft

Under the specs directory, in `<slug>.guards/<KI id>/` (for example `.claude/specs/demo.guards/KI-2/`):

| File | Holds |
|---|---|
| `Rules.tla` | The rule, and `Witness`. Module `Rules`, `EXTENDS` the body. |
| `Normal.cfg` | The bounds. Its `INVARIANT` lines are the rules. |
| `Broken.cfg` | `Normal.cfg` with the guard off and nothing else changed. |
| `Broken.<R>.cfg` | Only when the model has more than one rule: the broken configuration for rule `<R>`. Every rule needs one that violates it. |
| `Property.md` | The rule sentence the operator agreed, a `Bounds:` line, an `Assumptions:` line and a `Rules:` line naming the same rules as `Normal.cfg`'s `INVARIANT` lines. |
| `<Body>.tla` | The body: the actions, mirroring the shipped code. |

Each broken configuration differs from `Normal.cfg` in exactly one constant (the guard), and the runner enforces it: a config that changes more than one constant, changes something outside `CONSTANTS`, or is the same as `Normal.cfg` is refused as `NOT CHECKED`. Every rule needs its own broken configuration that violates that rule.

A result is bound to what it was checked against: the revision of each repo (the build head and the checkout's HEAD, with no uncommitted change outside `.claude/specs/`), the digest of every file in the model directory, the digest of each config, the checker (the pinned TLC jar or its pinned container) and `Property.md`. Change any of them and the earlier result no longer describes the model. Each recording is an attempt kept under `<slug>.guards.evidence/<KI id>/<attempt>/`: its `result.json`, the runner's output and TLC's raw output and exit code for every run. Attempts are only added, never replaced; the guards section's History lists them. No copy of the runner goes in the model directory: the recording script runs the skill's own runner on it, in a private copy, and writes nothing into it. The directory holds regular files only (a symlink makes the entry `NOT CHECKED`).

Draft the files with the operator, in product language first: what the known issue is, what must never happen, how many attempts or users count. Then write the model from that. The rule and the bounds go into the guards file in the model's own words, so the operator reads them back there.

## Where to observe the rule

Write the rule where the damage is observed, not where the code reports success. "The provider records at most one successful charge" is the promise. "The client sees one success response" is not: it is true while the provider charges twice. So the model keeps the provider's own record (a variable) and the invariant reads that. The same applies to every promise: the order total in the database, the messages the recipient got, the rows left in the table.

## The body

- One action per thing that can happen between two lines of code: send, timeout, retry, late response. Do not copy the code's structure.
- Put the guard in a `CONSTANT` (`SameKey`). Then `Broken.cfg` differs from `Normal.cfg` in one value.
- A run that ends needs a stutter step so TLC does not report the end as a deadlock. Gate the stutter on a terminal state: use a `Done` step. In the example it is `Done == /\ done /\ UNCHANGED vars`, a disjunct of `Next`. An unconditional `UNCHANGED vars` step hides deadlocks: TLC can no longer report a state where nothing useful can happen. A deadlock before the terminal state is `NOT CHECKED`, and it is a real finding about the model.
- A pass establishes the safety invariants within the bounds. It does not establish liveness, and PROPERTY directives are refused: a `Normal.cfg` with a `PROPERTY` or `PROPERTIES` line is `NOT CHECKED`.

## The witness

`Witness` is a state predicate that is true in the state the scenario produces: a timeout, then a retry, then the late response processed. A predicate cannot say "then", so add a history variable that the last action of the scenario sets (`lateAfterRetry`). The runner checks that `Witness` is reachable with the bounds of `Normal.cfg`. Without it, a model that cannot retry passes every rule vacuously.

## The broken configuration

Same module, same bounds, only the guard off. Every other difference makes a violation prove nothing. The run needs TLC to report the named rule violated: a deadlock, a parse error, a different invariant or a clean pass is `NOT CHECKED`. If the broken configuration passes, the rule does not depend on the guard and the model is not testing what you think.

## Which result means what

Every recording is an attempt with one of three results. The guards section shows the latest; the History lists the earlier ones.

- **pass**: the rule holds in the normal bounds, `Witness` is reached there, every rule has a broken configuration that violates it with one constant changed, TLC finished each run with an exit code that agrees with its output, and the checker is the pinned one. The entry is `guarded`. A pass establishes the safety invariants within the bounds and nothing about liveness.
- **failed**: the rule fails in the normal bounds, with the shipped behaviour modelled. The model is a reproduction of the known issue: the guards file keeps the counterexample trace, and the entry is offered as a fix spec.
- **blocked**: the attempt proves nothing, and the section says why. The reason is the first that applies: the model content (a missing file, `Property.md` and `Normal.cfg` naming different rules, a rule not defined in `Rules.tla`, a `Property.md` without its sentence, `Bounds:` or `Assumptions:`); the revision (no build head, uncommitted changes outside `.claude/specs/`, a HEAD that does not descend from the build head); consistency (the model changed during the check, a missing raw output or exit code, no negative control for a rule); the checker (not the pinned one, or a custom `TLC_CMD`); or the runner's own `NOT CHECKED` reason (no witness, a broken configuration that does not break, a deadlock, a parse error, an unfinished run, Java missing). A blocked attempt is kept as evidence. If the entry was `guarded`, its Status becomes `guard blocked <date> (last pass <date>)`, so an old pass never looks current. Fix the model with the operator and record again.

## Bounds and assumptions

Bounds live in `Normal.cfg` (`MaxAttempts = 2`) and are told to the operator in product words: up to two attempts per purchase, responses may be late or lost. State what the model assumes too (the provider honours a key it has seen). Keep the model small: the example below has 13 states. TLC needs Java. The runner uses a local `java` when there is one, otherwise a pinned container through Docker or OrbStack.

## Running it

The recording script runs the checker for you:

```
node ${CLAUDE_SKILL_DIR}/scripts/guard-record.mjs <specs dir> <slug> KI-2 <specs dir>/<slug>.guards/KI-2 <tracker file>
```

To try the model alone first, run the runner on the directory:

```
sh ${CLAUDE_SKILL_DIR}/scripts/tlc-check.sh P-2.1 <specs dir>/<slug>.guards/KI-2
```

It prints detail lines, the counterexample path last, and one final line: `P-2.1: holds`, `P-2.1: VIOLATED` or `P-2.1: NOT CHECKED (<reason>)`. It exits 0 only when every pin holds.

## Example: a retry must not charge twice

The known issue: KI-2, "a retry after a timeout charges the customer twice". The rule in product words: for one purchase the provider records at most one successful charge across all attempts; up to two attempts; responses may be late or lost.

`Checkout.tla`, the body:

```tla
---- MODULE Checkout ----
EXTENDS Naturals, FiniteSets
CONSTANTS MaxAttempts, SameKey
VARIABLES sent, recorded, pending, timedOut, done, lateAfterRetry
vars == <<sent, recorded, pending, timedOut, done, lateAfterRetry>>

Key(n) == IF SameKey THEN 1 ELSE n

Init == /\ sent = 0 /\ recorded = {} /\ pending = {} /\ timedOut = {}
        /\ done = FALSE /\ lateAfterRetry = FALSE

\* The provider charges unless it has seen the key. A retry follows a timeout.
Send == /\ sent < MaxAttempts /\ ~done /\ (sent = 0 \/ sent \in timedOut)
        /\ sent' = sent + 1
        /\ recorded' = recorded \cup {Key(sent + 1)}
        /\ pending' = pending \cup {sent + 1}
        /\ UNCHANGED <<timedOut, done, lateAfterRetry>>

Timeout(n) == /\ n \in pending /\ n = sent /\ n \notin timedOut
              /\ timedOut' = timedOut \cup {n}
              /\ UNCHANGED <<sent, recorded, pending, done, lateAfterRetry>>

\* A response arrives. After a timeout and a retry, it is the late one.
Respond(n) == /\ n \in pending
              /\ pending' = pending \ {n}
              /\ done' = TRUE
              /\ lateAfterRetry' = (lateAfterRetry \/ (n \in timedOut /\ sent > n))
              /\ UNCHANGED <<sent, recorded, timedOut>>

\* A finished purchase stays finished. The stutter is gated on the terminal state.
Done == /\ done /\ UNCHANGED vars
Next == Send \/ (\E n \in 1..MaxAttempts : Timeout(n) \/ Respond(n)) \/ Done
Spec == Init /\ [][Next]_vars
====
```

`Rules.tla`:

```tla
---- MODULE Rules ----
EXTENDS Checkout
AtMostOneCharge == Cardinality(recorded) <= 1   \* what the provider recorded
Witness == lateAfterRetry                       \* timeout, retry, late response
====
```

`Normal.cfg`; `Broken.cfg` is the same file with `SameKey = FALSE`:

```
SPECIFICATION Spec
CONSTANTS MaxAttempts = 2
          SameKey = TRUE
INVARIANT AtMostOneCharge
```

`Property.md`, the sentence the operator agreed and the lines the recorder reads:

```
A retry after a timeout never makes the provider record a second successful charge for one purchase.
Bounds: up to two attempts per purchase; a response may be late or lost.
Assumptions: the provider honours a key it has seen.
Rules: AtMostOneCharge
```

With `SameKey = FALSE` the second attempt records a second key, and TLC reports `AtMostOneCharge` violated after send, timeout, send. A model of the code as it shipped (no key on the retry) has that value in `Normal.cfg`: the check is `VIOLATED`, the guards file keeps the trace, and the fix spec `<slug>-ki-2` is offered.
