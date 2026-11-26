import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, registerImplTools, STEP_CLIP } from "../server/impl.mjs";

test("a clipped Builds on continuation does not cause a wave conflict", async () => {
  const title = "Change loader.";
  const header = "   Builds on:";
  const firstBullet = "   - `lib/input.txt`";
  const prefix = [title, "   ", header, firstBullet].join("\n");
  const padding = "   " + "x".repeat(STEP_CLIP - prefix.length + 5);
  const plan = [
    "## Steps", "",
    `1. ${title}`, padding, header, firstBullet,
    "   - `fixtures/golden.json`", "   Files: `src/loader.mjs`", "",
    "2. Update golden fixture.", "   Builds on: nothing (new)",
    "   Files: `fixtures/golden.json`", "",
    "## AC trace table", "",
    "| AC | Delivering step | Verified by |", "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
    "| AC-2 | 2 | `node --version` |",
  ].join("\n");
  const { tasks, acs, problems } = parsePlan(plan, process.env.PATH, process.cwd());
  assert.deepEqual(problems, []);
  assert.deepEqual(tasks[0].builds_on, ["lib/input.txt", "fixtures/golden.json"]);

  const state = {
    run_id: "test", handover: 1, layout: 2, repo: process.cwd(),
    integration_branch: "integration", tasks, acs, waves: [],
    wave: 0, wave_cap: 5, max_lanes: 2,
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error,
    loadRun: () => state,
    requireOpen() {},
    saveRun() {},
    pushEvent() {},
    nowIso: () => "2026-11-26T00:00:00Z",
    git: () => "a".repeat(40),
  });
  const wave = await tools.route_wave.run({
    run_id: state.run_id,
    candidates: tasks.map(({ id }) => ({ task_id: id })),
  });
  assert.deepEqual(wave.conflicts, []);
  assert.deepEqual(wave.picked, ["T-1", "T-2"]);
});
