# Red-first tests

**Experimental and off by default.** A build runs it only when created with `red_first: true`.

## The idea

An executor that writes the implementation and its tests together can write tests that pass because they mirror the code. Red-first separates the two: the tests for a task are written, shown to fail, and reviewed by another vendor's model before any implementation exists. Then they are frozen.

## What happens in a lane

A task whose plan pins are its own (its AC is delivered by that step alone) starts in a **red phase**.

1. **Red iteration.** The executor writes tests only: one per pin, with the pin id in the test name, and expected values taken from the plan or spec. The harness then checks, in code:
   - only test files changed;
   - every pin id appears in a changed test;
   - every check fails because a test failed, not because it could not run (exit 126 or 127, no tests found, a missing script, a timeout).

   A broken rule sends the lane to another red iteration, up to `red_iter_cap` (default 2).
2. **Red review.** An attester from a different vendor reads the tests before any implementation and answers per pin: `RED P-1.1: OK|WEAK — reason`. WEAK means the test is vacuous, bypasses the production path, restates a constant, would pass with the behaviour missing, or expects a wrong value. All OK: the lane turns green. WEAK: another red iteration while under the cap; at the cap the lane turns green anyway and the report lists the weak pins.
3. **Green iterations.** The executor implements, with only the nonblank lines contributed by the cumulative red phase frozen at the red commit:
   - changing, deleting or skipping a red test fails the iteration (`red-test-changed`), and the next prompt says how to restore it;
   - adding more tests is free;
   - lines that were in the file before the red phase may be changed (a plan step can require it), but each such change is shown to the final attester, who checks that no red test was weakened through a helper, fixture or setup block it calls;
   - a check that passes without running a test fails the iteration (`passed-without-running`).
4. **Disputes.** Submit a minimal correction and save its pin and reason in the dispute sidecar or report `RED-DISPUTE <pin>: <reason>`. The independent reviewer can uphold specific candidate hunks using `DISPUTE <pin>: UPHELD — H-1 — reason`, reject the dispute, or ask for a separable patch with `NEEDS-CORRECTION`. The tracker freezes approved hunks on later attempts and keeps the original protection for other changes.
5. **Final attestation** sees every changed red file, including insertion-only edits. If Jev was skipped (including when TypeSafe is not configured, where a heuristic check still flags what it can), the attester must answer the required flags with evidence. A missing pin test, a weakened assertion or disabled test, or a WEAK pin no new test covers prevents a FIXED verdict.

Gate findings follow the same flow when the plan has a `## Test runner`: the finding id is the pin, and once fixed, the red tests become a regression check on every later merge.

## Turning it on

Ask for it when the build starts; the skill passes `red_first: true` to `create_impl_run`. The plan needs `## Pins`, and a `## Test runner` if gate findings should run red-first too. Expect more iterations: each pinned task adds a red iteration and a red review.

## Evidence so far

- **Contract tests:** the red rules are covered offline by `test/test-red.sh`, `test/test-runners.sh` and, for workspaces, `test/test-workspace.sh`.
- **One live pilot, 2026-11-14.** A green-first and a red-first build of the same small plan, with a claude executor and a codex attester. The red phase ran end to end: valid red iterations, an OK review on every pin, and no green iteration changed a frozen test. Both builds passed all 43 held-out checks and their tests caught all 14 seeded defects, so the task was too small to tell the modes apart. The red-first build took more iterations, mostly from the attester asking about unusual inputs. Full write-up: [`pilot-2026-11-14.md`](../plugins/spec-workflow/review-tracker/validation/red-first/results/pilot-2026-11-14.md).

So: the phase works with real lanes. Whether it improves results is not yet shown.

## Validating it yourself

[`validation/red-first/`](../plugins/spec-workflow/review-tracker/validation/red-first/README.md) is a kit for a controlled comparison:

- `make-fixture.sh` creates a small repo with an approved, pinned plan;
- `hidden/` holds held-out behaviour checks the build never sees;
- `mutants.mjs` holds seeded defects;
- `score.mjs` reports the share of held-out checks passed and the share of seeded defects the build's own tests catch.

Run one build per mode with identical settings and score both. One run per mode is a smoke test; to measure an effect, repeat each mode several times and use more than one task.
