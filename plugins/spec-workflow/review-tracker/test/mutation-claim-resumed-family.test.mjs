import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const head = "a".repeat(40);
const outputFile = "/virtual/attest-1.out.md";
const claimLine = "CLAIM 1: EQUIVALENT — only the equality case changes branch and both return ten";
const verdict = "ATTEST T-1: FIXED — checks passed";
const before = "export const f = (n) => { const m = Number(n); return m > 10 ? 10 : m; };";
const row = {
  id: "comparison@1:62", file: "src/value.mjs", line: 1, original: ">", replacement: ">=",
  before, after: before.replace(" > ", " >= "), outcome: "survived",
  file_sha256: createHash("sha256").update(before).digest("hex"),
  claim: { reason: "Both branches return ten at the equality boundary." },
};

test("P-5.3 a pre-update same-family assignment cannot confirm a claim after resuming", async (t) => {
  const task = { id: "T-1", status: "active", history: [], local_checks: [] };
  const lane = {
    id: "L-1", task_id: task.id, executor: "agy", status: "attesting", iterations: 1,
    last_head_sha: head, attempts: [{ execution: { vendor: "agy", model: "claude-sonnet-5-6" } }],
    history: [{ iter: 1, head_sha: head, failing: [], mutation: { ran: true, rows: [row] } }],
    attest: { lane: "claude", snapshot: head, iteration: 1, output_file: outputFile,
      execution: { vendor: "claude", model: "claude-opus-5-6" } },
  };
  const state = { run_id: "test", repo: "/virtual", handover: 1, wave: 1, waves: [],
    tasks: [task], lanes: [lane], lane_iter_cap: 2, repro_handoff: false };
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) =>
    file === outputFile ? [claimLine, verdict].join("\n") : readFile(file, ...args));
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, requireOpen() {}, saveRun() {}, pushEvent() {},
    nowIso: () => "2026-12-26T00:00:00.000Z", laneBase: (vendor) => vendor, git() {},
  });

  try {
    await tools.record_lane_attest.run({ run_id: state.run_id, lane_id: lane.id });
  } catch (error) {
    assert.match(error.message, /family|re-assign|assign_lane_attest|model/i);
  }
  assert.notEqual(task.status, "done");
  assert.deepEqual(task.confirmed_claims ?? [], []);
});
