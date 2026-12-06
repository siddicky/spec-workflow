import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

test("P-5.2 a red latest lane cannot be accepted through a previous green lane", async (t) => {
  const goodHead = "1".repeat(40);
  const redHead = "2".repeat(40);
  const check = { ac: "AC-1", cmd: "test -f src/f1.txt" };
  const firstResultPath = "/fixture/lane-1/result.json";
  const green = JSON.stringify({ iter: 1, head_sha: goodHead, all_passed: true, checks: [{ ...check, exit: 0 }] });
  let state = {
    run_id: "fixture", repo: "/fixture", handover: 1, wave: 2,
    lane_iter_cap: 2, waves: [{ n: 1 }, { n: 2, base_sha: redHead }], merge_checks: [],
    tasks: [{ id: "T-1", status: "active", last_branch: "lane-1", local_checks: [check], history: [] }],
    lanes: [
      {
        id: "L-1", task_id: "T-1", branch: "lane-1", wave: 1,
        status: "returned", last_head_sha: goodHead,
        history: [{
          iter: 1, head_sha: goodHead, all_passed: true, failing: [],
          result_path: firstResultPath, result_sha256: crypto.createHash("sha256").update(green).digest("hex"),
        }, { attest: "PARTIAL" }],
      },
      {
        id: "L-2", task_id: "T-1", branch: "lane-2", wave: 2,
        status: "running", iterations: 0, current_iter: 1, out_dir: "/fixture/lane-2/iter-1", history: [],
      },
    ],
  };
  const results = new Map([[firstResultPath, green]]);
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
    git: (_repo, args) => args.at(-1) === "refs/heads/lane-1^{commit}" ? goodHead : redHead,
  });

  for (const iter of [1, 2]) {
    const lane = state.lanes[1];
    if (iter === 2) Object.assign(lane, { status: "running", current_iter: iter, out_dir: "/fixture/lane-2/iter-2" });
    results.set(lane.out_dir + "/result.json", JSON.stringify({
      iter, head_sha: redHead, committed: false, changed_files: [],
      all_passed: false, checks: [{ ...check, exit: 1 }],
    }));
    const recorded = await tools.record_lane_iteration.run({
      run_id: state.run_id, lane_id: lane.id, jev: false, jev_skip_reason: "No model needed for this fixture",
    });
    assert.equal(recorded.empty_diff, true);
    assert.equal(recorded.lane_status, iter === 1 ? "checking" : "returned");
    assert.deepEqual(recorded.failing.map(({ cmd }) => cmd), [check.cmd]);
  }

  const before = JSON.stringify(state);
  assert.throws(() => tools.resolve_task.run({
    run_id: state.run_id, task_id: "T-1", resolution: "accepted", reason: "Accept the latest checked head",
  }), /test -f src\/f1\.txt/);
  assert.equal(JSON.stringify(state), before);
});
