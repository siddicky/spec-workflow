# Failure fixes: what the evidence shows (2026-12-26, code at 851f3164)

Paths are under `plugins/spec-workflow/` unless they start with `~`. "Confirmed" says what it rests on: read in the code, seen in a build's files, or reproduced.

| # | Verdict | Cause and place | Evidence and test input |
|---|---|---|---|
| 1 | Confirmed (code) | Host judging: `reproVerdict` (`review-tracker/bin/lane-iter.mjs:868`) has no Jest rule. `isJestRun` exists only in `classifyRun` (`server/repro-evidence.mjs`), the container path. | handover-fixes KI-5 |
| 2 | Confirmed (code) | `startRepros` (`lane-iter.mjs:953`) writes a verified test back only when no file is there, and never compares the bytes. The hand-over (`server/impl.mjs:4840`) renames the id, not the file. | handover-fixes KI-13 |
| 3 | Confirmed (code, known issue) | Neither path tells a Vitest hook failure from a body failure. | handover-fixes KI-15: `Tests  1 failed (1)` |
| 4 | Confirmed (code); it is documented behaviour | `skills/spec-guard/scripts/guard-record.mjs:40`: a change in the model's other modules asks for no approval. | pdd-trace-replay KI-7 |
| 5a | Confirmed (build files) | `contractReceipts` (`impl.mjs:3455`) compares the receipt's argv with `checkDef.argv`. A `{runner, files}` check has no argv; the command comes from `synthesizeCheckArgv`. | osa run dbdcf1be, AC-2 and AC-3: receipt `verified`, clause outstanding |
| 5b | Confirmed (code) | `contractHolds` (`impl.mjs:3520` on) reads a flag's answer only from the last lane of the task that raised it. | osa step 13, J-1, answered OK in step 15 |
| 5c | Confirmed (build closed wave_cap) | No call settles a PROBLEM flag once its task is done. | handover-fixes KI-26 |
| 6 | Cause reproduced; link to the two old failures likely, not proven | Parallel `git worktree add` calls: one reads a sibling's half-made entry. `prune` is NOT the cause, against KI-19's guess: 30 failed adds in 2802 rounds of 6 with prune, 29 in 3067 without. Linux, git 2.47.3. No failure in 900 adds on macOS, git 2.54. | `worktree-race.sh`; `fatal: failed to read .git/worktrees/wN/commondir: Success`. Old receipts E-264e13c1 (runShellAsync failed, code=1) and E-12957e53 (another signature: execution-error) kept no output |
| 7 | Confirmed (reproduced with the logs) | `reportedTestFailure` (`bin/check-delta.mjs:1375`) reads printed text of passing scripts as failure counts. Only `ok N - ` lines are left out, not plain `ok   title`. | `ok   the sweep ran 26 failures`; `ok   each of the 3 failures is logged once`; `osa.takedown_sync_run marked=0 hidden=0 restored=1 failed=1`; `osa.emails_run claimed=1 failures=1`. The last two look like `passed=200 failed=5`, which must stay a failure |
| 8 | Confirmed (binary) | `TRUST_PROMPTS.claude` (`companions/_shared/rex-lane.mjs:182`) looks for "Is this a project you created or one you trust". Claude Code 2.1.358 no longer has that text; it has "Trust this repository?". The automatic answer can never fire. | clauth sessions each have their own `.claude.json`; 7 of 8 match the 69 trusted folders of `~/.claude.json`. How they are filled is not checked |
| 9 | Confirmed (session files) | The Codex session file records `task_complete` with `last_agent_message: null` and `codex_error_info: "cyber_policy"`; `readRollout` (`codex-companion.mjs`) ignores it, so the lane waits for its idle limit. `checkApprovedSettings` (`companion-core.mjs`) refuses any other model. | osa steps 8 and 11, round 3, T-26 |
| 10 | Confirmed (3 builds) | `observeRemoteRefs` (`impl.mjs`): an address unreadable at the start and still unreadable counts as a new `verification_unavailable` hold. | push address `no-push`: handover-fixes, pdd-trace, pdd-guards |
| 11 | Confirmed (transcript) | The lane gets the whole `process.env` (`lane-iter.mjs:1720`); companions pass it on. | pdd-trace-build L-5, session 60ff6b70, 2026-12-26T02:18:30Z: EXPLABS_API_KEY, TYPESAFE_API_KEY, OSC7577_TOKEN, CLAUDE_CODE_MESSAGING_TOKEN |
| 12 | Read only | pdd-mutation KI-22 (very large guard) and KI-17 (repaired known failure). Spec C is still building (steps 5, 6, 9 to 13 open). | |
| 13 | Known issues read | handover-fixes KI-6 (setUp), KI-8 (Vitest title), KI-7 (prefixed line). KI-7 can also let the other run decide, so it is not only "too strict". | |
| D | Confirmed (code) | rex-orchestra `mod/hooks/register.tsx:68` queues `lastReply(screen)` for a blocked pane too, so an old reply is sent. `parse.test.ts:70` expects the old text as the question. Not touched. | |

Spec C changes `lane-iter.mjs`, `twin-run.mjs`, `repro-evidence.mjs`, and will change `impl.mjs`, `review-tracker.mjs`, `guard-record.mjs`, `guard-report.mjs`. Line numbers here must be checked again after it lands.
