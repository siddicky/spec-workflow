# TLC fixtures

- `checkout/`: a tiny real model for the property-pin runner (`skills/spec-guard/scripts/tlc-check.sh`). One purchase with
  retries and an idempotency key; the rule is "at most one recorded charge" (`Rules.tla`), the witness is a timeout, then a
  retry, then the late response processed. `Normal.cfg` has the key on, `Broken.cfg` only switches it off (`UseKey = FALSE`).
  30 distinct states in the normal bounds. `Checkout.tla` is the body (unbound in a plan). `Property.md` is the property in product
  words (the sentence, `Bounds:`, `Assumptions:`, `Rules:`).
- `captured/`: real TLC 2.19 output for variants of it, with exit codes. `captured/README.md` says which variant made which.
- `capture.sh`, `record-tlc.sh`: re-record `captured/` through the real runner (needs Java 11+ and the pinned jar); `sh capture.sh only <variant>`
  re-records one variant after checking the jar's sha256, `CAPTURE_DRY_RUN=1` lists what would run.
- `fake-tlc.sh`: the `TLC_CMD` that replays `captured/` for `test/test-tlc-check.sh` (in run-all).
- `test/tlc-live.sh` runs `checkout/` through the runner with real TLC (not in run-all; `FORCE_CONTAINER=1` uses docker).

Limits of the runner's cfg reading (`tlc-check.sh`): `Normal.cfg` and `Broken.cfg` take one directive per line. A line that
puts an INVARIANT next to another keyword (`INVARIANT X CONSTANTS ...`) is not understood. The model directory may hold regular
files only: a symlink or fifo anywhere in it makes the pin NOT CHECKED, naming the file. A broken config must match `Normal.cfg`
in every directive but one CONSTANT value, and every rule needs a broken config that violates it (`Broken.cfg`, or
`Broken.<Rule>.cfg`); the fake replays any config name `replay.map` lists, so the tests reuse the captured outputs for those.

The runner decides a run only when TLC finished and its exit code agrees with its output (`Finished in` line; violated needs exit
12, deadlock 11, clean 0), reads a double-quoted CONSTANT value as one token (so `"a b"` and `"a  b"` differ), refuses a
`Normal.cfg` with a PROPERTY (safety invariants only), and prints three `tlc-check: checker ...` lines (mode, jar sha256, runtime).
With `TLC_EVIDENCE_DIR` it writes each TLC run's output straight to `<pin>.<run>.out` there, and the exit code to `.rc`.
