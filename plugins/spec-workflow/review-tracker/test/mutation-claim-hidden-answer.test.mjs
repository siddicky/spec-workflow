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

async function record(t, lines) {
  const task = { id: "T-1", status: "active", history: [], local_checks: [] };
  const lane = {
    id: "L-1", task_id: task.id, executor: "claude", status: "attesting", iterations: 1,
    last_head_sha: head, attempts: [{ execution: { vendor: "claude", model: "claude-sonnet-5-6" } }],
    history: [{ iter: 1, head_sha: head, failing: [], mutation: { ran: true, rows: [row] } }],
    attest: { lane: "codex", snapshot: head, iteration: 1, output_file: outputFile, claim_model: "gpt-6.2-sol",
      execution: { vendor: "codex", model: "gpt-6.2-sol" } },
  };
  const state = { run_id: "test", repo: "/virtual", handover: 1, wave: 1, waves: [],
    tasks: [task], lanes: [lane], lane_iter_cap: 2, repro_handoff: false };
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) =>
    file === outputFile ? [...lines, "", verdict].join("\n") : readFile(file, ...args));
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, requireOpen() {}, saveRun() {}, pushEvent() {},
    nowIso: () => "2026-12-26T00:00:00.000Z", laneBase: (vendor) => vendor, git() {},
  });
  const result = await tools.record_lane_attest.run({ run_id: state.run_id, lane_id: lane.id });
  return { result, task };
}

test("P-5.2 a claim line hidden by earlier Markdown cannot confirm a change", async (t) => {
  await t.test("visible answer", async (t) => {
    const { task } = await record(t, [claimLine]);
    assert.equal(task.status, "done");
  });
  const hidden = {
    "inline comment with a visible ending": ["Archived draft: <!--", claimLine + " --> kept for reference."],
    "link title": ['Archived [draft](/docs/value.md "Original:', claimLine, '")'],
    "image description": ["Archived screenshot: ![Draft:", claimLine, "](/draft.png)"],
    "hidden inline HTML": ["Archive: <span hidden>", claimLine, "</span>"],
  };
  for (const [name, lines] of Object.entries(hidden)) {
    await t.test(name, async (t) => {
      const { result, task } = await record(t, lines);
      assert.deepEqual({ unanswered: result.unanswered_claims, status: task.status, kept: task.confirmed_claims ?? [] },
        { unanswered: [1], status: "active", kept: [] });
    });
  }
});
