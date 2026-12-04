import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { registerImplTools } from "../server/impl.mjs";
import { defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";

test("resuming live routing uses the latest fixed executor iteration across lanes", async (t) => {
  resetRouting();
  setFake({ complexity: 2, capability: 2, stakes: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  const base = "a".repeat(40);
  const task = {
    id: "T-1", status: "pending", title: "Change the parser",
    step_text: "Change the parser. Files: `src/parser.mjs`.",
    files: ["src/parser.mjs"], local_checks: [], history: [],
  };
  const state = {
    repo: "/routing-repro", run_id: "repro", run8: "repro", slug: "repro", handover: 1,
    executor: "claude", executor_effort: "high", attester: "codex", attester_model: "gpt-6-luna", attester_effort: "high",
    routing: { mode: "live", menu: defaultMenu(), ceiling: null, decisions: [] },
    tasks: [task], lanes: [], waves: [{ n: 1, base_sha: base, task_ids: [task.id], lanes: [] }],
    wave: 1, lane_seq: 0, lane_iter_cap: 5, replan_after: 0, repro_handoff: false,
    review_contract_version: 0,
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, saveRun() {}, requireOpen() {}, pushEvent() {},
    laneBase: (name) => name, resolveCompanion: (name) => `/routing-repro/${name}-companion.mjs`,
    shq: (value) => `'${value}'`, nowIso: () => "2026-01-01T00:00:00Z",
    git: () => "1\t0\tsrc/parser.mjs\0",
  });
  const files = new Map();
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "rmSync", (file) => files.delete(file));
  t.mock.method(fs, "writeFileSync", (file, value) => files.set(file, value));
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) =>
    files.has(file) ? files.get(file) : readFileSync(file, ...args));

  const taskArgs = { run_id: state.run_id, task_id: task.id };
  const laneArgs = (lane) => ({ run_id: state.run_id, lane_id: lane.lane_id });
  // Supply the persisted result of the lane runner. Assignments and attestation
  // bookkeeping use the tracker tools.
  const completeIteration = (assignment, head, status) => {
    const lane = state.lanes.find((entry) => entry.id === assignment.lane_id);
    const resultPath = path.join(assignment.out_dir, "result.json");
    files.set(resultPath, JSON.stringify({
      iter: assignment.iteration, base_sha: base, head_sha: head, checks: [],
    }));
    lane.history.push({ iter: assignment.iteration, head_sha: head, result_path: resultPath });
    Object.assign(lane, { iterations: assignment.iteration, last_head_sha: head, status });
  };

  const first = tools.assign_lane_iteration.run(taskArgs);
  assert.equal(state.routing.decisions.at(-1).ran.tier, "standard");
  completeIteration(first, "b".repeat(40), "checking");
  assert.equal((await tools.reset_lane.run(laneArgs(first))).status, "returned");

  process.env.SPEC_ROUTING = "off";
  const fixed = tools.assign_lane_iteration.run(taskArgs);
  assert.notEqual(fixed.lane_id, first.lane_id);
  assert.equal(state.routing.decisions.length, 1);
  completeIteration(fixed, "c".repeat(40), "attesting");
  const attest = tools.assign_lane_attest.run(laneArgs(fixed));
  files.set(attest.output_file, "ATTEST T-1: PARTIAL — The parser still drops empty inputs.\n");
  assert.equal(tools.record_lane_attest.run(laneArgs(fixed)).stance, "PARTIAL");

  delete process.env.SPEC_ROUTING;
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  const resumed = tools.assign_lane_iteration.run(taskArgs);
  assert.equal(resumed.iteration, 2);
  const decision = state.routing.decisions.at(-1);
  assert.equal(decision.facts.streak, 1);
  assert.deepEqual({ previous: decision.facts.prev_tier, launched: decision.ran.tier },
    { previous: null, launched: "standard" });
  pinRan(t, "R:routing-repro-previous-fixed-executor");
});
