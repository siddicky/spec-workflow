import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

function fixture(t, monotonic_gate = false) {
  const file = "/__effect_attestation_probe_only__";
  const realRead = fs.readFileSync;
  let output;
  t.mock.method(fs, "readFileSync", (name, ...args) =>
    name === file ? output : realRead(name, ...args));

  const attestation = {
    lane: "codex",
    snapshot: "HEAD",
    flag_misses: 0,
    output_file: file,
    flags: [{ id: "E-1", kind: "undeclared_effect", effect: "fs", file: "src/app.mjs", line: 1 }],
  };
  const lane = {
    id: "L-1", task_id: "T-1", wave: 1, iterations: 1,
    status: "attesting", executor: "claude", last_head_sha: "HEAD",
    attest: attestation, history: [],
  };
  const task = { id: "T-1", status: "running", declared_effects: [], history: [] };
  const state = {
    handover: 1, wave: 1, monotonic_gate, repro_handoff: false,
    repo: process.cwd(), tasks: [task], lanes: [lane],
  };

  const tools = {};
  registerImplTools(tools, {
    ToolError: Error,
    loadRun: () => state,
    requireOpen() {},
    laneBase: (name) => name,
    git() { assert.fail("the attestation fixture should not need Git"); },
    saveRun() {},
    pushEvent() {},
    nowIso: () => new Date(0).toISOString(),
  });

  return {
    lane,
    task,
    submit(flag) {
      output = [flag, "ATTEST T-1: FIXED — reviewed", ""].filter(Boolean).join("\n");
      return tools.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });
    },
  };
}

test("effect flags need a reason before FIXED can close the task", async (t) => {
  for (const answer of ["OK", "PROBLEM"]) {
    await t.test(`empty Markdown after ${answer}`, async (sub) => {
      const { submit } = fixture(sub, true);
      const result = await submit(`FLAG E-1: ${answer} — ${"``"}`);
      assert.deepEqual([result.needs_reattest, result.unanswered_flags], [true, ["E-1"]]);
    });
  }

  for (const retry of ["", "FLAG E-1: OK", "FLAG E-1: PROBLEM"]) {
    await t.test(`second answer: ${retry || "omitted"}`, async (sub) => {
      const { lane, task, submit } = fixture(sub);
      const first = await submit("");
      assert.deepEqual([first.needs_reattest, first.unanswered_flags], [true, ["E-1"]]);

      // Model reassignment of the same snapshot, which keeps flag_misses.
      delete lane.attest.needs_reattest;
      const second = await submit(retry);
      assert.notEqual(second.stance, "FIXED");
      assert.notEqual(task.status, "done");
    });
  }
});
