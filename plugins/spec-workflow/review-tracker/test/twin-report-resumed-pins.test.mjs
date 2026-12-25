import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { parsePlan, registerImplTools } from "../server/impl.mjs";

test("P-7.2 a resumed build reports pins that its stored parser omitted", async (t) => {
  for (const twins of [undefined, true]) {
    await t.test(twins ? "older twins build" : "build without twins", async (sub) => {
      const approved = [
        "# Shared check", "## Steps", "1. **Create the values.**", "   Depends on: none",
        "2. **Connect the values.**", "   Depends on: step 1",
        "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
        "| AC-1 | 1, 2 | [behavioral_test] `node --test test/values.test.mjs` |",
        "## Pins", "- P-1.1 the first value is 4", "  Wrong answer: returns 5",
        "## Pins for edge cases", "- P-1.2 the second value is 6", "  Wrong answer: returns 7",
      ].join("\n");
      const storedInput = approved.split("\n## Pins for edge cases")[0];
      const { acs, tasks } = parsePlan(storedInput, process.env.PATH, process.cwd());
      if (!twins) delete acs[0].pins[0].wrong_answer;
      const head = "a".repeat(40);
      const source = "/virtual-t11-resume/approved.md";
      const state = {
        repo: "/virtual-t11-resume", integration_branch: "integration", base_sha: head,
        slug: "shared", run_id: "fixture", plan_path: source,
        plan_sha256: createHash("sha256").update(approved).digest("hex"),
        handover: 1, status: "open", wave: 1, wave_cap: 1,
        ...(twins ? { twins } : {}),
        tasks, acs, lanes: [], merge_checks: [],
        waves: [{ n: 1, base_sha: head, task_ids: [], merge: { head_sha: head, merged: [], conflicts: [] } }],
      };
      let report;
      const readFileSync = fs.readFileSync;
      sub.mock.method(fs, "readFileSync", (file, ...args) => file === source ? approved : readFileSync(file, ...args));
      sub.mock.method(fs, "mkdirSync", () => {});
      sub.mock.method(fs, "writeFileSync", (file, contents) => {
        if (file.endsWith("/report.md")) report = contents;
      });
      const noop = () => {};
      const tools = {};
      registerImplTools(tools, {
        ToolError: Error, loadRun: () => state, requireOpen: noop, git: () => head,
        nowIso: () => "2026-12-25T00:00:00Z", saveRun: noop, pushEvent: noop,
      });
      await tools.close_impl_run.run({ run_id: state.run_id, outcome: "wave_cap" });
      assert.deepEqual(state.acs[0].pins.map(({ id }) => id), ["P-1.1"]);
      const section = report.split("## Must-fail twins")[1]?.split("## Gate cycles")[0] ?? "";
      assert.match(section, /^- P-1\.1: not run \(/m);
      assert.match(section, /^- P-1\.2: not run \(/m);
    });
  }
});
