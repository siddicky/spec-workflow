import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

function record(t, answer, reproCitations) {
  const output = "/virtual/attest.out.md";
  const head = "a".repeat(40);
  const task = { id: "T-1", status: "active", ac_refs: ["AC-1"], local_checks: [], history: [] };
  const lane = {
    id: "L-1", task_id: task.id, status: "attesting", executor: "claude",
    last_head_sha: head, iterations: 1, history: [{ iter: 1, head_sha: head, all_passed: true }],
    attest: { lane: "codex", snapshot: head, output_file: output, iteration: 1 },
  };
  const state = {
    repo: process.cwd(), handover: 1, wave: 1, lane_iter_cap: 3,
    repro_cite: reproCitations, stakes: [],
    acs: [{ ac: "AC-1", pins: [{ id: "P-1.1", text: "Every merge records one row." }] }],
    tasks: [task], lanes: [lane],
  };
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...options) => file === output ? answer : read(file, ...options));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", () => {});
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, saveRun() {}, requireOpen() {},
    laneBase: (vendor) => vendor, nowIso: () => "2026-12-05T00:00:00Z", pushEvent() {},
    git: () => null,
  });
  return tools.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });
}

function edgeBlock(id, close) {
  const file = `tests/edge-block-${id}.test.mjs`;
  return [
    `REPRO R-${id}: a merge records a duplicate row`,
    `FILE: ${file}`,
    `CMD: node --test ${file}`,
    'CITES: P-1.1 — "every merge records one row"',
    "REALISM: EDGE — trigger: t; signal: s",
    "```js",
    'throw new Error("fixture defect");',
    ...(close ? ["```"] : []),
  ];
}

test("a malformed REPRO header still separates its fence from the preceding block", (t) => {
  const result = record(t, [
    ...edgeBlock(1, true),
    ...edgeBlock(2, false),
    "REPRO R-3 missing colon",
    "```",
    "ATTEST T-1: PARTIAL — reviewed",
  ].join("\n"), true);

  assert.equal(result.repros.filed[0].id, "N-1");
  assert.equal(result.accepted_on_notes, undefined, JSON.stringify(result.repros));
  assert.equal(result.lane_status, "checking");
});
