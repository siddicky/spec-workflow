import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

test("a merge-conflict task retains the effects of the plan step it delivers", async (t) => {
  const cases = [
    { line: "Effects: fs", effects: ["fs"] },
    { line: "Effects: none", effects: [] },
  ];
  for (const { line, effects } of cases) {
    await t.test(line, async (sub) => {
      const manifest = "/__effect_conflict_manifest__";
      const receipt = "/__effect_conflict_receipt__";
      const task = {
        id: "T-1", title: "Change the adapter", plan_step: "1", status: "done",
        step_text: `Change the adapter\n${line}`, declared_effects: effects,
        local_checks: [], ac_refs: [], history: [],
      };
      const lane = { id: "L-1", task_id: task.id, wave: 1, status: "done", branch: "adapter", history: [] };
      const wave = {
        n: 1, task_ids: [task.id], base_sha: "base",
        merge_assigned: { repro_rows: [], result_path: receipt, manifest_file: manifest },
      };
      const state = {
        layout: 2, handover: 1, run_id: "fixture", tracker_file: "/__effect_conflict_tracker__",
        status: "open", wave: 1, task_seq: 1, waves: [wave], tasks: [task], lanes: [lane],
        repo: process.cwd(), base_sha: "base", acs: [], merge_checks: [], verification: [],
      };
      const merge = {
        wave: 1, base_sha: "base", head_sha: "head", merged: [], already: [],
        conflicts: [{ lane: lane.id, branch: lane.branch, files: ["src/adapter.mjs"] }],
        verification: [], merge_checks: [], local_checks: [],
      };
      const read = fs.readFileSync;
      sub.mock.method(fs, "readFileSync", (name, ...args) => {
        if (name === receipt) return JSON.stringify(merge);
        if (name === manifest) return "{}";
        return read(name, ...args);
      });
      let saved;
      const tools = {};
      registerImplTools(tools, {
        ToolError: Error, loadRun: () => state, requireOpen() {}, git: () => "",
        saveRun: (value) => { saved = structuredClone(value); },
        pushEvent() {}, logErr() {}, nowIso: () => "2027-01-01T00:00:00Z",
      });
      const { new_tasks: [id] } = await tools.record_wave_merge.run({ run_id: state.run_id });
      const retry = saved.tasks.find((row) => row.id === id);
      assert.equal(retry.plan_step, task.plan_step);
      assert.deepEqual(retry.declared_effects, effects);
    });
  }
});
