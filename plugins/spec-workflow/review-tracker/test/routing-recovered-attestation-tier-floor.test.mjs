import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { registerImplTools } from "../server/impl.mjs";
import { defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";

test("a recovered high-tier PARTIAL still sets the next attester's minimum tier", (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  process.env.REVIEW_TRACKER_REX = "0";
  t.mock.method(fs, "writeFileSync", () => {});

  const first = "a".repeat(40);
  const next = "b".repeat(40);
  const ts = "2026-12-03T10:00:00.000Z";
  const task = {
    id: "T-1", status: "active", title: "Update the parser", step_text: "Update the parser.",
    files: ["src/parser.mjs"], local_checks: [], history: [],
    attest_runs: [{ ts, verdict: "PARTIAL", ran_tier: "high" }],
  };
  const lane = {
    id: "L-1", task_id: task.id, wave: 1, status: "attesting", executor: "claude",
    worktree: "/routing-recovered-floor/worktree", out_dir: "/routing-recovered-floor/iteration",
    iterations: 2, last_head_sha: next, attest_count: 1,
    history: [
      { iter: 1, head_sha: first },
      { attest: "PARTIAL", reviewed_iter: 1, snapshot: first, ts, ran_tier: "high" },
      { iter: 2, head_sha: next },
    ],
  };
  const state = {
    repo: "/routing-recovered-floor", run_id: "recovered-floor", slug: "floor", handover: 1,
    executor: "claude", attester: "codex", attester_effort: "low",
    routing: { mode: "live", menu: defaultMenu(), ceiling: null, decisions: [] },
    tasks: [task], lanes: [lane], waves: [{ n: 1, base_sha: first }], wave: 1,
    lane_iter_cap: 5, repro_handoff: false,
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, saveRun() {}, requireOpen() {}, pushEvent() {},
    laneBase: (name) => name, resolveCompanion: (name) => `/routing-recovered-floor/${name}.mjs`,
    shq: (value) => `'${value}'`, nowIso: () => "2026-12-03T10:01:00.000Z",
    git: () => "1\t0\tsrc/parser.mjs\0",
  });

  const assigned = tools.assign_lane_attest.run({ run_id: state.run_id, lane_id: lane.id });
  assert.match(assigned.command, / --effort high\b/,
    "the saved high-tier verdict must keep the new launch above the trivial routing answer");
  pinRan(t, "R:routing-recovered-attestation-tier-floor");
});
