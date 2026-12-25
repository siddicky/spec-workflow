import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const head = "a".repeat(40);
const cmd = "node --test test/value.test.mjs";
const ids = ["P-1.1", "P-1.2"];
const ok = (pin) => `TWIN ${pin}: OK — the test rejects the incorrect value`;
const [ok1, ok2] = ids.map(ok);
const wrong = "TWIN P-1.2: WRONG — it breaks the import";

function record(t, lines, judged = ids) {
  const outputFile = "/virtual-attestation.out.md";
  const output = [...lines, "ATTEST T-1: FIXED — reviewed", ""].join("\n");
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => file === outputFile ? output : read(file, ...args));
  const twins = judged.map((pin, i) => ({
    pin, cmd, outcome: "rejected", file_sha256: String(i + 1).repeat(64),
  }));
  const task = { id: "T-1", status: "active", history: [], local_checks: [{ ac: "AC-1", cmd }] };
  const lane = {
    id: "L-1", task_id: task.id, status: "attesting", iterations: 1, last_head_sha: head,
    executor: "claude", history: [{ iter: 1, head_sha: head, twins }],
    attest: { lane: "codex", snapshot: head, output_file: outputFile, twins },
  };
  const state = {
    handover: 1, wave: 1, lane_iter_cap: 3, twins: true, repro_handoff: false,
    tasks: [task], lanes: [lane],
    acs: [{ ac: "AC-1", steps: [1], check: { cmd }, pins: ids.map((id) => ({ id, wrong_answer: "returns a different value" })) }],
  };
  const tools = {};
  const noop = () => {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, requireOpen: noop, git: noop,
    laneBase: (vendor) => vendor, nowIso: () => "2026-12-25T00:00:00Z", pushEvent: noop, saveRun: noop,
  });
  const result = tools.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });
  return { result, lane, task };
}

test("P-6.3 quoted examples do not answer a twin, and the next real answer counts", async (t) => {
  for (const [name, example] of [
    ["fence in a numbered list", ["1. ```text", `   ${ok2}`, "   ```"]],
    ["tilde fence with an info string", ["~~~text `example`", ok2, "~~~"]],
  ]) {
    await t.test(name, (sub) => {
      const { result, task } = record(sub, [ok1, ...example]);
      assert.deepEqual([result.unanswered_twins, task.status], [["P-1.2"], "active"]);
    });
  }
  await t.test("final WRONG after a blockquoted fence", (sub) => {
    const { result, task } = record(sub, [ok1, ok2, "> ```text", "> example", "> ```", "", wrong]);
    assert.deepEqual([result.stance, task.status], ["PARTIAL", "active"]);
  });
});

test("P-6.3 an owed pin with no row is named in the retry request", (t) => {
  const { result, lane, task } = record(t, [ok1], ["P-1.1"]);
  assert.deepEqual([result.needs_reattest, result.unanswered_twins, lane.status, task.status],
    [true, ["P-1.2"], "attesting", "active"]);
});
