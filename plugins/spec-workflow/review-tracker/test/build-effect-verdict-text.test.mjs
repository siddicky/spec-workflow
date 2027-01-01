import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

function submit(t, output) {
  const file = "/__effect_verdict_text_fixture__";
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (name, ...args) =>
    name === file ? output : readFile(name, ...args));

  const head = "HEAD";
  const lane = {
    id: "L-1", task_id: "T-1", wave: 1, iterations: 1, status: "attesting",
    last_head_sha: head, executor: "claude", history: [],
    attest: {
      lane: "codex", snapshot: head, flag_misses: 0, output_file: file,
      flags: [{ id: "E-1", kind: "undeclared_effect", effect: "fs", file: "src/app.mjs", line: 1 }],
    },
  };
  const task = { id: "T-1", status: "running", declared_effects: [], history: [] };
  const state = {
    handover: 1, wave: 1, repro_handoff: false, repo: process.cwd(),
    tasks: [task], lanes: [lane],
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error,
    loadRun: () => state,
    requireOpen() {},
    laneBase: (name) => name,
    git() { assert.fail("fixture should not call Git"); },
    saveRun() {},
    pushEvent() {},
    nowIso: () => "2026-12-30T00:00:00Z",
  });
  return tools.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });
}

test("effect flags require a verdict line with an actual reason", async (t) => {
  const verdict = "ATTEST T-1: FIXED — reviewed";
  const explained = "FLAG E-1: OK — the step needs to read a file";
  const cases = {
    "empty link reason": ["FLAG E-1: OK — [](#example)", verdict],
    "HTML comment as reason": ["FLAG E-1: OK — <!-- example -->", verdict],
    "empty HTML as reason": ["FLAG E-1: OK — <span></span>", verdict],
    "code example": ["```text", explained, "```", verdict],
    "answer after the verdict": [verdict, explained],
  };
  for (const [name, lines] of Object.entries(cases)) {
    await t.test(name, async (sub) => {
      const result = await submit(sub, lines.join("\n"));
      assert.deepEqual([result.needs_reattest, result.unanswered_flags], [true, ["E-1"]]);
    });
  }
});
