# Tracker acceptance and review-model fixes

## Priority 1: Reject all-skipped unittest suites

A Python `unittest` run can exit 0 and print `Ran 1 test` followed by `OK (skipped=1)`. The tracker counts that as one executed test. The same receipt feeds lane and merge verification, so both can accept behavior that was never exercised.

## Implementation

1. **Reproduce the false pass.** Extend the runner cases in `plugins/spec-workflow/review-tracker/test/reliability.mjs` with standard unittest summaries. Assert the receipt fields and `checkPassed`, not just process exit:

   | Summary | Selected | Executed | Expected |
   |---|---:|---:|---|
   | `Ran 1 test`, `OK (skipped=1)` | 1 | 0 | `did_not_run`; reject |
   | `Ran 3 tests`, `OK (skipped=2)` | 3 | 1 | `ran`; accept |
   | `Ran 1 test`, `OK` | 1 | 1 | `ran`; accept |
   | `Ran 0 tests`, `OK` | 0 | 0 | `did_not_run`; reject |

   Confirm the all-skipped regression fails before changing the parser.

2. **Fix the shared receipt.** In `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`, parse unittest's `Ran N tests` together with its terminal result. Keep `N` as the selected count; subtract the summary's skipped count to obtain executed count. Use the summary, not individual verbose skip lines. Keep exit-code, timeout, and baseline handling unchanged. Do not introduce separate rules in the lane and merge runners.

3. **Verify both consumers.** Run the focused shard with `zsh plugins/spec-workflow/review-tracker/test/test-reliability.sh`. Exercise a lane check and a wave merge with the same all-skipped receipt: neither may record a passing behavioral check. Run this control with one passing and one skipped test: both should accept it. Then run `zsh plugins/spec-workflow/review-tracker/test/run-all.sh`.

**Done when:** a zero exit with every unittest skipped cannot satisfy behavioral acceptance at either gate; mixed and ordinary passing suites still pass. No Orca changes, new dependencies, or changes to other runner adapters.

## Priority 2: Make the planning review's model choice unambiguous

`plugins/spec-workflow/skills/spec-ralplan/SKILL.md:51` describes non-light defaults but then directs the operator to prefix *every* lane command with those model exports. Section 3 separately requires `gpt-6-luna` for light Codex calls. The confirmation step also resolves model IDs from companion defaults or the environment, which can differ from the exports applied later.

1. Scope the non-light export instruction to non-light reviews, including retries and backups. Keep the light policy explicit: its Codex commands use `gpt-6-luna`. Use the requested review policy, not tracker `mode` alone, because the tracker stores light runs as `adversary`.
2. Resolve model IDs before showing the confirmation brief and reuse those values when constructing lane commands. Retain supported operator overrides for non-light reviews.
3. Check the rendered brief and command side by side for a light review, a normal review, and a non-light review with an explicit override. Include a retry and a backup launch. No paid calls are needed: verify the exported value for the selected companion matches the model shown for that lane.

**Done when:** following either branch yields a single unambiguous command, and the model shown before approval is the one the command requests.
