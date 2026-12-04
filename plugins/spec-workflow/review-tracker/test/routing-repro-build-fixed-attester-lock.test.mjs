import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";
import { defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";

test("a later live attestation preserves fixed settings that found a defect", (t) => {
  delete process.env.SPEC_ROUTING;
  delete process.env.REVIEW_TRACKER_ROUTING_FAKE_LOG;
  process.env.REVIEW_TRACKER_REX = "0";
  process.env.REVIEW_TRACKER_JEV_FAKE = "1";
  process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify({ throw: true });

  const task = {
    id: "T-1", status: "active", title: "Change the parser",
    step_text: "Change the parser. Files: `src/parser.mjs`.",
    files: ["src/parser.mjs"], local_checks: [], history: [],
  };
  const lane = {
    id: "L-1", task_id: task.id, wave: 1, status: "attesting", executor: "claude",
    worktree: "/routing-repro/worktree", out_dir: "/routing-repro/iter-1",
    last_head_sha: "b".repeat(40), iterations: 1, history: [{ iter: 1 }],
  };
  const state = {
    repo: "/routing-repro", run_id: "repro", slug: "repro", handover: 1,
    executor: "claude", attester: "codex", attester_model: "gpt-6-luna", attester_effort: "high",
    routing: { mode: "live", menu: defaultMenu(), ceiling: null, decisions: [] },
    tasks: [task], lanes: [lane], waves: [{ n: 1, base_sha: "a".repeat(40) }],
    wave: 1, lane_iter_cap: 5, repro_handoff: false,
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error,
    loadRun: () => state,
    saveRun() {},
    requireOpen() {},
    pushEvent() {},
    laneBase: (name) => name,
    resolveCompanion: (name) => `/routing-repro/${name}-companion.mjs`,
    shq: (text) => `'${text}'`,
    nowIso: () => "2026-01-01T00:00:00Z",
    git: () => "1\t0\tsrc/parser.mjs\0",
  });

  const files = new Map();
  t.mock.method(fs, "writeFileSync", (file, text) => files.set(file, text));
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (files.has(file)) return files.get(file);
    return readFileSync(file, ...args);
  });

  const args = { run_id: state.run_id, lane_id: lane.id };
  const first = tools.assign_lane_attest.run(args);
  assert.match(first.command, /--model 'gpt-6-luna' --effort high/);
  assert.equal(state.routing.decisions[0].fallback, "error");
  files.set(first.output_file, "ATTEST T-1: PARTIAL — The parser still drops empty inputs.\n");
  assert.equal(tools.record_lane_attest.run(args).stance, "PARTIAL");

  // The next checked iteration is ready for the second attestation.
  lane.iterations = 2;
  lane.last_head_sha = "c".repeat(40);
  lane.history.push({ iter: 2 });
  lane.status = "attesting";
  process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify({ complexity: 0, capability: 0 });

  const next = tools.assign_lane_attest.run(args);
  assert.match(next.command, /--model 'gpt-6-luna' --effort high/);
  assert.equal(state.routing.decisions.at(-1).fixed, "earlier attestation ran fixed settings");
  pinRan(t, "R:routing-repro-build-fixed-attester-lock");
});
