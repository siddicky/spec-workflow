# Property checks

How to draft the model for a `[property: model]` pin. SKILL.md says when a plan has one; this file says how to write it so that `P-3.1: holds` means something.

A rule pin replaces "one test per ordering" with one rule and a bounded check of every ordering. It only helps if the rule is observed in the right place, the model can reach the scenario that matters, and the model matches the code. The three parts below (witness, broken configuration, seam test) exist for those three.

## What you draft

In `.claude/specs/<slug>.model/`, under the repo-relative directory the files will have in the repo (`formal/checkout/`):

| File | Holds | In `## Property files` |
|---|---|---|
| `Rules.tla` | The rule, and `Witness`. Module `Rules`, `EXTENDS` the body. | `sha256:` |
| `Normal.cfg` | The bounds and the guard on. Its `INVARIANT` lines are the rules. | `sha256:` |
| `Broken.cfg` | `Normal.cfg` with the guard off and nothing else changed. | `sha256:` |
| `tlc-check.sh` | Copy of `${CLAUDE_SKILL_DIR}/scripts/tlc-check.sh` (`cp -p`; it must stay executable). | `sha256:` |
| `Checkout.tla` | The body: the actions, mirroring the code. | `unbound` |

The first four define what success means, so the build binds them by digest and a lane cannot change them. The body has to follow the code as the lane writes it, so it stays open to the lane, and listing it lets the gate see when a wave touched it.

## Where to observe the rule

Write the rule where the damage is observed, not where the code reports success. "The provider records at most one successful charge" is the promise. "The client sees one success response" is not: it is true while the provider charges twice. So the model keeps the provider's own record (a variable) and the invariant reads that. The same applies to every promise: the order total in the database, the messages the recipient got, the rows left in the table.

## The body

- One action per thing that can happen between two lines of code: send, timeout, retry, late response. Do not copy the code's structure.
- Put the guard in a `CONSTANT` (`SameKey`). Then `Broken.cfg` differs from `Normal.cfg` in one value.
- A run that ends needs a step that is always enabled (`Idle == UNCHANGED vars` in `Next`). TLC reports a deadlock otherwise, and a deadlock is `NOT CHECKED`.

## The witness

`Witness` is a state predicate that is true in the state the scenario produces: a timeout, then a retry, then the late response processed. A predicate cannot say "then", so add a history variable that the last action of the scenario sets (`lateAfterRetry`). The runner checks that `Witness` is reachable with the bounds of `Normal.cfg`. Without it, a model that cannot retry passes every rule vacuously.

## The broken configuration

Same module, same bounds, only the guard off. Every other difference makes a violation prove nothing. The run needs TLC to report the named rule violated: a deadlock, a parse error, a different invariant or a clean pass is `NOT CHECKED`. If the broken configuration passes, the rule does not depend on the guard and the model is not testing what you think.

## The seam test

The model is true of the code only where the guard maps to it. Write an ordinary test of that mapping, as its own AC: stub the provider, force a timeout, assert both requests carry the same idempotency key. Changing only the adapter to send a fresh key must fail this test while the model stays green. `Covers:` names the production files the model mirrors, so a later wave that touches them gets the pin reviewed again.

## Bounds and assumptions

Bounds live in `Normal.cfg` (`MaxAttempts = 2`) and the plan states them in product words: up to two attempts per purchase, responses may be late or lost. State what the model assumes too (the provider honours a key it has seen). The reviewer judges both. Keep the model small: a build times a check out at 600 s, and the example below has 13 states. TLC needs Java. The runner uses a local `java` when there is one, otherwise a pinned container through Docker or OrbStack.

## Running it

```
.claude/specs/<slug>.model/formal/checkout/tlc-check.sh P-3.1
```

It prints detail lines, the counterexample path last, and one final line per pin: `P-3.1: holds`, `P-3.1: VIOLATED` or `P-3.1: NOT CHECKED (<reason>)`. It exits 0 only when every pin holds. Two property pins on one AC use one command: `tlc-check.sh P-3.1 formal/a P-3.2 formal/b`. `holds` needs all three: the rule holds in the normal configuration, `Witness` is reached there, and the broken configuration violates the rule. Re-run it and re-digest after every edit to a listed file.

## Example: a retry must not charge twice

The plan:

```
## Pins
- P-3.1 [property: model] For one purchase, the provider records at most one successful charge across all attempts.
  Covers: `src/pay/adapter.ts`, `src/pay/retry.ts`

## Property files
- P-3.1 `formal/checkout/Rules.tla` sha256:<digest>
- P-3.1 `formal/checkout/Normal.cfg` sha256:<digest>
- P-3.1 `formal/checkout/Broken.cfg` sha256:<digest>
- P-3.1 `formal/checkout/tlc-check.sh` sha256:<digest>
- P-3.1 `formal/checkout/Checkout.tla` unbound
```

with AC-3 the promise (`formal/checkout/tlc-check.sh P-3.1` `[static_assertion]`), AC-4 "an ordinary purchase completes" and AC-5 the seam ("the adapter sends the same key on both attempts").

`Checkout.tla`, the unbound body:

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

Idle == UNCHANGED vars
Next == Send \/ (\E n \in 1..MaxAttempts : Timeout(n) \/ Respond(n)) \/ Idle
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

With `SameKey = FALSE` the second attempt records a second key, and TLC reports `AtMostOneCharge` violated after send, timeout, send.
