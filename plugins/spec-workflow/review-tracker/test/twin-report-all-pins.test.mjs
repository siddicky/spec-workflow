import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { parsePlan, registerImplTools } from "../server/impl.mjs";

test("P-7.2 shows shared pins from each Pins section in the report and gate", async (t) => {
  for (const second of ["## Pins for edge cases", "## Pins", "## **Pins**"]) {
    await t.test(second, async (sub) => {
      const text = [
        "# Shared check", "## Steps", "1. **Create the values.**", "   Depends on: none",
        "2. **Connect the values.**", "   Depends on: step 1",
        "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
        "| AC-1 | 1, 2 | [behavioral_test] `node --test test/values.test.mjs` |",
        "## Pins", "- P-1.1 the first value is 4", "  Wrong answer: returns 5",
        second, "- P-1.2 the second value is 6", "  Wrong answer: returns 7",
      ].join("\n");
      const { acs, tasks, problems, twin_problems } = parsePlan(text, process.env.PATH, process.cwd());
      assert.deepEqual([problems, twin_problems], [[], []]);

      const head = "a".repeat(40);
      const source = "/virtual-t11/approved.md";
      const state = {
        repo: "/virtual-t11", integration_branch: "integration", base_sha: head, slug: "shared", run_id: "fixture",
        plan_path: source, plan_sha256: createHash("sha256").update(text).digest("hex"),
        handover: 1, status: "open", twins: true, wave: 1, wave_cap: 1,
        tasks, acs, lanes: [], merge_checks: [], gate_run_id: "gate", gate_lanes: [],
        waves: [{ n: 1, base_sha: head, task_ids: [], gate_cycle: 1, merge: { head_sha: head, merged: [], conflicts: [] } }],
      };
      const gate = { cycle: 1, snapshots: { 1: head }, findings: [], lanes: {}, gate_routing: { cycle: 1 } };
      let report;
      const readFileSync = fs.readFileSync;
      sub.mock.method(fs, "readFileSync", (file, ...args) => file === source ? text : readFileSync(file, ...args));
      sub.mock.method(fs, "mkdirSync", () => {});
      sub.mock.method(fs, "writeFileSync", (file, contents) => {
        if (file.endsWith("/report.md")) report = contents;
      });

      const noop = () => {};
      const tools = { close_run: { run: noop } };
      registerImplTools(tools, {
        ToolError: Error, loadRun: (id) => id === "gate" ? gate : state, requireOpen: noop,
        git: () => head, nowIso: () => "2026-12-25T00:00:00Z", saveRun: noop, pushEvent: noop,
      });
      const { ac_list } = await tools.open_wave_gate.run({ run_id: state.run_id });
      await tools.close_impl_run.run({ run_id: state.run_id, outcome: "wave_cap" });
      const section = report.split("## Must-fail twins")[1]?.split("## Gate cycles")[0] ?? "";
      const results = ["P-1.1", "P-1.2"].map((pin) => [
        section.includes(`- ${pin}: not run (several steps deliver AC-1)`),
        new RegExp(`${pin.replace(".", "\\.")}: [^\\n]+\\n +wrong answer: returns [57] \\(no twin was run: name the test on the merged head that would reject it\\)`).test(ac_list),
      ]);
      assert.deepEqual(results, [[true, true], [true, true]], `report section: ${section}\ngate list: ${ac_list}`);
    });
  }
});
