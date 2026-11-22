#!/bin/zsh
# The orchestration changes, all on by default: the replan signal (streak across lanes, replan in record_lane_attest and impl_status,
# the executor and attester prompts, PRIOR lines, the report), the task-split lint, ready_log written by ordinary tool calls,
# finished_at, pause_impl_run / unpause_impl_run, the unattended flag, impl_status.next_actions, the Time waiting report section,
# and a tracker from before any of it. The node test prints its own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
node "$TD/orchestration.mjs" || exit 1
