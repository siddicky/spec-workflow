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
| `broken-clean` | the body ignores `UseKey` (the guard is switched off in name only) | Broken.cfg: clean pass, 30 distinct states | 0 |
| `broken-deadlock` | `Finished` also requires `UseKey`, so Broken.cfg (`UseKey = FALSE`) deadlocks | Broken.cfg: `Error: Deadlock reached.` | 11 |
| `broken-cfg-error` | `UseKey = ` in Broken.cfg (a configuration file syntax error) | Broken.cfg: `Error: TLC threw an unexpected exception.` (ConfigFileException) | 255 |
| `broken-other-rule` | a second rule `AttemptsBounded == attempts <= 2` in Normal.cfg, and Broken.cfg changes only `MaxAttempts = 3` | Broken.cfg: `Error: Invariant AttemptsBounded is violated.` | 12 |

`parse-error` is a Normal.cfg output; the tests also replay it as the Broken.cfg output, where a syntax error in the model body
would show up the same way. The exit codes are TLC's own (11 deadlock, 12 invariant violation, 150 and 255 setup errors).
`test-tlc-check.sh` also builds one synthetic output in the same format (a 60-state trace with long values) to exercise the
cap on the printed path; it is not captured and is marked as synthetic there.
