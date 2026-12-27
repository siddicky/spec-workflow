// The environment faults a scenario can inject. A fault is armed when the operator is about to make the `nth` call of a tool (or
// launch) named in `on`. `times` n > 0: it strikes n times and is healed; -1: it stays until the operator repairs the environment,
// which it does only when the tracker's answer points at the environment (see operator.mjs `repair`).
//   file:    the fault is a counter file read by the stand-in container runtime / the repo's own scripts
//   apply:   the fault is done once, by code
//   repair:  what the operator's repair undoes (default: remove the counter file)
//   clue:    what the tracker's text must show for the operator to know the cause (default: the fault's own message)
const file = (name, text, extra = {}) => ({ file: name, text, ...extra });
const DEPLOY = ["preflight_impl_run", "record_lane_iteration", "record_wave_merge"];
const SHELLS = ["launch_lane", "launch_merge"];

export const FAULTS = {
  // containers
  container_build: file("docker-build", "failed to solve: process \"/bin/sh -c npm ci\" did not complete successfully: exit code: 1", { on: DEPLOY }),
  container_start: file("docker-up", "Error response from daemon: driver failed programming external connectivity: port is already allocated", { on: DEPLOY }),
  container_unhealthy: file("docker-unhealthy", "", { on: DEPLOY, clue: /not running and healthy|unhealthy/ }),
  container_network: file("docker-network", "curl: (6) Could not resolve host: registry.internal", { on: DEPLOY }),
  container_dns_test: file("suite-dns", "Error: getaddrinfo ENOTFOUND db.internal", { on: DEPLOY }),
  container_daemon: file("docker-daemon", "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", { on: DEPLOY }),
  // the container passes the check in the lane and fails it on the merged head
  merged_head_check: file("merged-check", "AssertionError: expected the merged data to hold the line", { on: ["launch_merge", "record_wave_merge"] }),
  // the merge
  merge_red_suite: file("merge-red", "the merged suite fails in this worktree only", { on: ["launch_merge"], needs: (s) => s.verification.includes("suite") }),
  merge_missing_deps: file("merge-deps", "Error: Cannot find module 'left-pad'", { on: ["launch_merge"], needs: (s) => s.verification.includes("suite") }),
  merge_flaky_suite: file("merge-flaky", "not ok 7 - times out under load", { on: ["launch_merge"], needs: (s) => s.verification.includes("suite") }),
  merge_zero_tests: file("merge-zero", "", { clue: /no test|zero test/i, on: ["launch_merge"], needs: (s) => s.verification.includes("suite") }),
  merge_branch_lock: { on: ["launch_merge"], oneShot: true, maxNth: 2, clue: /index\.lock/, apply: (w) => w.lockIntegration(), repair: (w) => w.unlockIntegration() },
  merge_killed: { on: ["launch_merge"], oneShot: true, maxNth: 2, launch: "kill" },
  merge_truncated: { on: ["launch_merge"], oneShot: true, maxNth: 2, launch: "truncate" },
  // lanes
  lane_killed: { on: ["launch_lane"], oneShot: true, launch: "kill" },
  lane_truncated: { on: ["launch_lane"], oneShot: true, launch: "truncate" },
  lane_result_lost: { on: ["launch_lane"], oneShot: true, launch: "lose" },
  lane_flaky_check: file("lane-flaky", "not ok 3 - connection reset by peer", { on: ["launch_lane"] }),
  lane_check_infra: file("lane-infra", "Error: getaddrinfo EAI_AGAIN db.internal", { on: ["launch_lane"] }),
  setup_fails: file("setup", "npm error network request to https://registry.npmjs.org failed", { on: SHELLS }),
  // remotes
  remote_external: { on: ["record_wave_merge", "assign_wave_merge", "record_lane_iteration"], oneShot: true, needs: (s) => s.remote, apply: (w) => w.teammatePush() },
  remote_run_owned: { on: ["record_wave_merge", "assign_wave_merge"], oneShot: true, needs: (s) => s.remote, apply: (w) => w.publishRunBranch() },
  remote_down: { on: ["launch_merge", "record_wave_merge"], oneShot: true, needs: (s) => s.remote, clue: /ls-remote|remote/i, apply: (w) => w.remoteDown(), repair: (w) => w.remoteUp() },
  // evidence that goes stale
  integration_moved: { on: ["open_wave_gate", "close_impl_run", "record_wave_gate"], oneShot: true, maxNth: 2, apply: (w) => w.moveIntegration() },
  environment_changed: { on: ["open_wave_gate", "close_impl_run"], oneShot: true, maxNth: 2, apply: (w) => w.changeMergeEnvironment() },
  merge_worktree_dirty: { on: ["assign_wave_merge", "open_wave_gate", "record_wave_merge"], oneShot: true, maxNth: 2, clue: /dirty|uncommitted|README\.md/i, apply: (w) => w.dirtyMergeWorktree(), repair: (w) => w.cleanMergeWorktree() },
  spec_edited: { on: ["route_wave", "assign_wave_merge"], oneShot: true, maxNth: 2, needs: (s) => s.spec, apply: (w) => w.changeSpec() },
  spec_weakened: { on: ["route_wave", "assign_wave_merge"], oneShot: true, maxNth: 2, needs: (s) => s.spec && s.steps.some((x) => x.n === 2 && !x.noAc), apply: (w) => w.weakenSpec(), clue: /restore it in/, repair: (w) => w.restoreSpec() },
  // the tracker process
  restart: { on: ["record_lane_iteration", "record_lane_attest", "record_wave_merge", "open_wave_gate", "record_wave_gate", "route_wave", "launch_lane", "launch_merge"], oneShot: true, apply: (w) => w.restart() },
  killed_mid_call: { on: ["record_lane_iteration", "record_lane_attest", "record_wave_merge", "open_wave_gate", "record_wave_gate", "route_wave", "assign_wave_merge", "assign_lane_iteration"], oneShot: true, io: "kill" },
  disk_full: { on: ["record_lane_iteration", "record_lane_attest", "record_wave_merge", "open_wave_gate", "record_wave_gate", "route_wave", "assign_wave_merge", "assign_lane_iteration"], oneShot: true, io: "enospc" },
};
