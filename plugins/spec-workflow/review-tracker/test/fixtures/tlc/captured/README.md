# Captured TLC output

Real output of TLC 2.19 (tla2tools 1.7.4, Java 27) for variants of `../checkout/`, one TLC run each (`<name>.out`) with its exit
code (`<name>.rc`). `../capture.sh` records them through the real runner, so the arguments are the runner's own
(`-workers 1 -metadir states -config <cfg> <module>`) and the output is exactly what the runner read. The temp directory is
written as `/work`, the home directory as `~`. `../fake-tlc.sh` replays them for `test-tlc-check.sh`.

| fixture | variant of the example | run | exit |
|---|---|---|---|
| `pass-normal` | the example as it is | Normal.cfg: no violation, 30 distinct states | 0 |
| `witness-reached` | the example | the witness run: `NotWitness` violated after Send, Handle, Timeout, Send, Receive | 12 |
| `broken-violated` | the example | Broken.cfg: `AtMostOneCharge` violated (two charges) | 12 |
| `normal-violated` | Normal.cfg replaced by Broken.cfg (the guard is off in the normal configuration) | Normal.cfg: rule violated with a trace | 12 |
| `continue-violations` | same, and TLC run with `-continue` | Normal.cfg: 10 violations, then "Model checking completed. No error has been found." | 0 |
| `initial-state-violated` | the rule is `charges >= 1`, false in the initial state | Normal.cfg: "is violated by the initial state:" and no `State 1:` header | 12 |
| `normal-deadlock` | `Finished` removed from `Next` | Normal.cfg: `Error: Deadlock reached.` with a trace | 11 |
| `zero-states` | `/\ FALSE` added to `Init` | Normal.cfg: "No error has been found" with 0 distinct states | 0 |
| `parse-error` | a syntax error in `Checkout.tla` (`/\ client = `) | Normal.cfg: `***Parse Error***`, `Error: Parsing or semantic analysis failed.` | 150 |
| `witness-unreached` | `MaxAttempts = 1` in Normal.cfg (no retry is possible) | the witness run: clean, 10 distinct states | 0 |
| `broken-clean` | Broken.cfg replaced by Normal.cfg (the guard is still on) | Broken.cfg: clean pass, 30 distinct states | 0 |
| `broken-deadlock` | `Finished` also requires `UseKey`, so Broken.cfg (`UseKey = FALSE`) deadlocks | Broken.cfg: `Error: Deadlock reached.` | 11 |
| `broken-cfg-error` | `UseKey = ` in Broken.cfg (a configuration file syntax error) | Broken.cfg: `Error: TLC threw an unexpected exception.` (ConfigFileException) | 255 |
| `broken-other-rule` | `AttemptsBounded == attempts < 1` in Rules.tla, and Broken.cfg checks it instead of the rule | Broken.cfg: `Error: Invariant AttemptsBounded is violated.` | 12 |
| `broken-second-rule-violated` | a second rule `NoRetryWithoutTimeout == attempts >= 2 => timedOut` with its own guard constant `UseTimeout` (the client may send while still waiting when it is FALSE); `Broken.NoRetryWithoutTimeout.cfg` is Normal.cfg with only `UseTimeout = FALSE` (`capture.sh` variant `second_rule`) | Broken.NoRetryWithoutTimeout.cfg: `Error: Invariant NoRetryWithoutTimeout is violated.` | 12 |

Three of the captures (`broken-clean`, `broken-cfg-error`, `broken-other-rule`) are recorded "direct": the runner now refuses
those broken configs before TLC (they are not one constant apart from Normal.cfg), so `capture.sh` runs `record-tlc.sh` in a copy
of the variant model with the runner's own Broken-run arguments (`-workers 1 -metadir states -config Broken.cfg Rules`). The output
is still real TLC output. `sh capture.sh only <variant>` records one variant (it first checks the pinned jar's sha256 and prints
`capture: <variant> jar <sha256> out <sha256 of the .out> rc <rc>`); `CAPTURE_DRY_RUN=1` lists each fixture's mode and arguments
and starts nothing.

`parse-error` is a Normal.cfg output; the tests also replay it as the Broken.cfg output, where a syntax error in the model body
would show up the same way. The exit codes are TLC's own (11 deadlock, 12 invariant violation, 150 and 255 setup errors).

## SYNTHETIC fixtures

These five are NOT captured from TLC: each is a real captured output edited, or given an exit code TLC did not give, to be the
shape of a run that did not finish or whose exit code disagrees with its output. The runner decides a run only when TLC finished
(a `Finished in` line) and its exit code agrees with the output.

| fixture | made from | shape | exit |
|---|---|---|---|
| `signal-exit` | `pass-normal.out`, complete | TLC killed after it printed everything (SIGTERM) | 143 |
| `unfinished-clean` | `pass-normal.out` cut before its `Model checking completed` line | a run stopped while exploring | 0 |
| `unfinished-footer` | `pass-normal.out` with only its `Finished in` line removed (the clean marker and the state count kept) | a run that printed a verdict and no footer | 0 |
| `unfinished-violation` | `witness-reached.out` cut after the violation and its trace, before the statistics and `Finished in` | a violation seen, TLC then stopped | 12 |
| `clean-nonzero-exit` | `pass-normal.out`, complete | "No error has been found" from a process that exited 1 | 1 |

`test-tlc-check.sh` also builds synthetic outputs at run time (a 60-state trace with long values, to exercise the cap on the
printed path, and complete fixtures replayed with another exit code); they are not captured and are marked as synthetic there.
