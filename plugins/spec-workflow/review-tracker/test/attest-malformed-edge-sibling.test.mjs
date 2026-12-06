import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const block = (id, cites, realism, closed = true) => {
  const file = `tests/attest-realism-${id.toLowerCase()}.test.mjs`;
  return [
    `REPRO ${id}: fixture defect`,
    `FILE: ${file}`,
    `CMD: node --test ${file}`,
    `CITES: ${cites}`,
    `REALISM: ${realism}`,
    "```js",
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'test("fixture", () => assert.fail("fixture defect"));',
    ...(closed ? ["```"] : []),
  ].join("\n");
};

const cite = 'AC-1 — "every merge records one row"';

function record(t, blocks) {
  const output = "/virtual/attest.out.md";
  const answer = [...blocks, "ATTEST T-1: PARTIAL — reviewed"].join("\n");
  const head = "a".repeat(40);
  const task = { id: "T-1", status: "active", ac_refs: ["AC-1"], local_checks: [], history: [] };
  const lane = {
    id: "L-1", task_id: task.id, status: "attesting", executor: "claude",
    last_head_sha: head, iterations: 1, history: [{ iter: 1, head_sha: head, all_passed: true }],
    attest: { lane: "codex", snapshot: head, output_file: output, iteration: 1 },
  };
  const state = {
    repo: process.cwd(), handover: 1, wave: 1, lane_iter_cap: 3,
    repro_cite: true, stakes: [], acs: [{ ac: "AC-1", text: "Every merge records one row." }],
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

test("a malformed uncited sibling prevents notes-only closure", (t) => {
  const result = record(t, [
    block("R-1", cite, "EDGE — trigger: concurrent merges; signal: a duplicate row"),
    block("R-2", "none", "EDGE — trigger: t; signal: s", false),
  ]);
  assert.equal(result.repros.filed[0].why, "rated EDGE by the attester (trigger: concurrent merges; signal: a duplicate row)");
  assert.equal(result.accepted_on_notes, undefined);
  assert.notEqual(result.lane_status, "done");
});
