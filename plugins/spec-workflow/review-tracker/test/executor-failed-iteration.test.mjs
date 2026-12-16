import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

// A failed executor run fails the iteration even when every check passes (harbor build i-dc46c22e, T-1 iteration 4: a DNS
// outage left executor_exit 1, committed false and head == base, and the lane went back to attesting on the old commit).
const HEAD = "1".repeat(40);
const NEXT = "2".repeat(40);
const check = { ac: "AC-1", cmd: "test -f src/f1.txt" };

async function record(t, result, laneExtra = {}) {
  const outDir = "/fixture/lane-1/iter-1";
  let state = {
    run_id: "fixture", repo: "/fixture", handover: 1, wave: 1,
    lane_iter_cap: 3, waves: [{ n: 1, base_sha: "0".repeat(40) }], merge_checks: [],
    tasks: [{ id: "T-1", status: "active", local_checks: [check], history: [] }],
    lanes: [{
      id: "L-1", task_id: "T-1", branch: "lane-1", wave: 1,
      status: "running", iterations: 0, current_iter: 1, out_dir: outDir, history: [], ...laneExtra,
    }],
  };
  const results = new Map([[`${outDir}/result.json`, JSON.stringify({ iter: 1, all_passed: true, checks: [{ ...check, exit: 0 }], ...result })]]);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...options) => results.has(file) ? results.get(file) : read(file, ...options));
  const tools = {};
  registerImplTools(tools, {
    ToolError: class extends Error {},
    loadRun: () => structuredClone(state),
    saveRun: (next) => { state = structuredClone(next); },
    requireOpen() {},
    requireString: (value) => value,
    nowIso: () => "2026-01-01T00:00:00.000Z",
    pushEvent() {},
    git: () => result.head_sha,
  });
  const answer = await tools.record_lane_iteration.run({ run_id: state.run_id, lane_id: "L-1", jev: false, jev_skip_reason: "No model needed for this fixture" });
  return { answer, state };
}

test("a nonzero executor exit with no new commit fails the iteration though the checks pass", async (t) => {
  const { answer, state } = await record(t, { executor_exit: 1, committed: false, base_sha: HEAD, head_sha: HEAD, changed_files: ["src/f1.txt"] });
  assert.equal(answer.lane_status, "checking");
  assert.equal(answer.all_passed, false);
  const executor = answer.failing.find((f) => f.ac === "executor");
  assert.ok(executor, "the failing list names the executor");
  assert.equal(executor.exit, 1);
  assert.match(executor.reason, /exited 1 and made no new commit/);
  assert.equal(state.lanes[0].history.at(-1).all_passed, false);
});

test("no new commit fails the iteration of a lane that already has a diff", async (t) => {
  const { answer } = await record(t, { executor_exit: 0, committed: false, base_sha: HEAD, head_sha: HEAD, changed_files: ["src/f1.txt"] });
  assert.equal(answer.lane_status, "checking");
  assert.match(answer.failing.find((f) => f.ac === "executor").reason, /made no new commit/);
});

test("a nonzero exit fails the iteration even when it committed", async (t) => {
  const { answer } = await record(t, { executor_exit: 2, committed: true, base_sha: HEAD, head_sha: NEXT, changed_files: ["src/f1.txt"] });
  assert.equal(answer.lane_status, "checking");
  assert.match(answer.failing.find((f) => f.ac === "executor").reason, /^the executor exited 2$/);
});

test("a timeout that committed is still attested; a clean run and an older result without executor fields too", async (t) => {
  for (const result of [
    { executor_exit: 124, executor_timed_out: true, committed: true, base_sha: HEAD, head_sha: NEXT, changed_files: ["src/f1.txt"] },
    { executor_exit: 0, committed: true, base_sha: HEAD, head_sha: NEXT, changed_files: ["src/f1.txt"] },
    { head_sha: NEXT, changed_files: ["src/f1.txt"] },
  ]) {
    const { answer } = await record(t, result);
    assert.equal(answer.lane_status, "attesting", JSON.stringify(result));
    assert.deepEqual(answer.failing, []);
    t.mock.restoreAll();
  }
});

test("a whole-lane empty diff keeps the empty-diff rules; a conflict lane may commit nothing", async (t) => {
  const empty = await record(t, { executor_exit: 0, committed: false, base_sha: HEAD, head_sha: HEAD, changed_files: [] });
  assert.equal(empty.answer.lane_status, "returned");
  assert.equal(empty.answer.empty_diff, true);
  t.mock.restoreAll();
  const conflict = await record(t, { executor_exit: 0, committed: false, base_sha: HEAD, head_sha: HEAD, changed_files: ["src/f1.txt"] }, { conflict_branch: "lane-0" });
  assert.equal(conflict.answer.lane_status, "attesting");
});
