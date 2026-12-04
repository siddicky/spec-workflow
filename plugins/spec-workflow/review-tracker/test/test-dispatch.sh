#!/bin/zsh
# bin/dispatch.mjs, the dispatcher of unattended spec-ralph build runs: it takes the mechanical impl_status.next_actions (route_wave,
# assign/record a lane iteration, a lane attest, a wave merge) over MCP stdio, launches each worker command detached and records it when
# it is done, and at the first decision (gate, replan, a lane to reset, a failed merge, a vanished worker, the close as complete) it runs a
# decider session, a headless orchestrator (bin/decider.mjs), then goes on; --no-decider stops there instead. A pause, a remote hold, the
# wave cap, a close other than complete, --max-decisions and two sessions that change nothing always end it.
# Real server, lane-iter and wave-merge; a fake executor, a fake attester companion and a fake decider (a node script that calls tracker
# tools; the default command is `claude`, so SPEC_RALPH_DECIDER is a tripwire and a shim leads PATH: no real session can start, and the
# last test checks neither was touched); the lock, the log, the stop file and the exit codes (0 stop, 2 error or no progress, 3 not
# authorized) are asserted. The node test prints its own "N passed, M failed" line.
TD=${RT_TD:-${0:A:h}}
export SPEC_ROUTING=${SPEC_ROUTING:-off}   # routing tests must never reach TypeSafe (model-routing plan step 2)
node "$TD/dispatch.mjs" || exit 1
