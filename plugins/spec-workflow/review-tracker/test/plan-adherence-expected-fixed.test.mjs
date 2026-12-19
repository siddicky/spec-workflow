import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerImplTools } from "../server/impl.mjs";

const output = "/virtual/attest.out.md";

test("FIXED on a flagged task without an AC ignores EXPECTED blocks with rejected Stakes quotes", async (t) => {
  for (const [label, realism] of [["explicit EXPECTED", "REALISM: EXPECTED"], ["implicit EXPECTED", null]]) {
    await t.test(label, async (t) => {
      const task = { id: "T-1", status: "assigned", local_checks: [], ac_refs: [], history: [] };
      const lane = {
        id: "L-1", task_id: task.id, wave: 1, executor: "claude", status: "attesting",
        iterations: 1, worktree: "/virtual/repo", last_head_sha: "b",
        history: [{ iter: 1, head_sha: "b" }],
        attest: { lane: "codex", snapshot: "b", iteration: 1, flags: [], output_file: output },
      };
      const state = {
        handover: 1, rules: 2, repo: "/virtual/repo", runtime: {},
        proof_reasons: { "T-1": "fixture claim exempt" },
        stakes: ["An exported multi-track file whose master box is wrong."],
        monotonic_gate: true, plan_adherence: true, repro_cite: true, repro_container: { on: true },
        tasks: [task], lanes: [lane], wave: 1, waves: [{ n: 1 }], lane_iter_cap: 5,
      };
      const answer = [
        "REPRO R-1: wrong box", "FILE: tests/box.test.mjs", "CMD: node --test tests/box.test.mjs",
        'CITES: STAKES — "words that are absent from the plan"',
        ...(realism ? [realism] : []),
        "```js", 'import test from "node:test";', 'test("box", () => { throw Error("wrong box"); });', "```",
        "ATTEST T-1: FIXED — reviewed",
      ].join("\n");
      const tools = {};
      registerImplTools(tools, {
        ToolError: Error, git: () => null, loadRun: () => state, requireOpen() {},
        laneBase: (vendor) => vendor, nowIso: () => "2026-01-02T00:00:00Z", pushEvent() {}, saveRun() {},
      });
      const read = fs.readFileSync.bind(fs);
      t.mock.method(fs, "readFileSync", (file, ...opts) => file === output ? answer : read(file, ...opts));
      t.mock.method(fs, "mkdirSync", () => {});
      t.mock.method(fs, "writeFileSync", () => {});

      await tools.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });

      assert.deepEqual(task.repro_notes ?? [], []);
    });
  }
});
