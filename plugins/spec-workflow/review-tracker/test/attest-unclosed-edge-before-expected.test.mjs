import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

function block(id, rating, close = true) {
  const file = `tests/fence-boundary-${id.toLowerCase()}.test.mjs`;
  return [
    `REPRO ${id}: a merge records a duplicate row`,
    `FILE: ${file}`,
    `CMD: node --test ${file}`,
    'CITES: P-1.1 — "every merge records one row"',
    `REALISM: ${rating}`,
    "```js",
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'test("one merge records one row", () => assert.equal(2, 1));',
    ...(close ? ["```"] : []),
  ].join("\n");
}

test("an unclosed EDGE block followed by an EXPECTED block prevents notes-only closure", (t) => {
  const head = "a".repeat(40);
  const output = "/virtual/attest.out.md";
  const edge = "EDGE — trigger: concurrent merges; signal: a duplicate row";
  const answer = [
    block("R-1", edge),
    block("R-2", edge, false),
    block("R-3", "EXPECTED"),
    "ATTEST T-1: PARTIAL — reviewed",
  ].join("\n");
  const task = { id: "T-1", status: "active", ac_refs: ["AC-1"], local_checks: [], history: [] };
  const lane = {
    id: "L-1", task_id: task.id, status: "attesting", executor: "claude",
    last_head_sha: head, iterations: 1, history: [{ iter: 1, head_sha: head, all_passed: true }],
    attest: { lane: "codex", snapshot: head, output_file: output, iteration: 1 },
  };
  const state = {
    repo: process.cwd(), handover: 1, wave: 1, lane_iter_cap: 3, repro_cite: true, stakes: [],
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
  const result = tools.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });
  assert.equal(result.accepted_on_notes, undefined, JSON.stringify(result.repros));
  assert.notEqual(result.lane_status, "done");
});
