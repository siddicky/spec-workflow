import assert from "node:assert/strict";
import { test } from "node:test";
import { declaredPaths, parsePlan, STEP_CLIP, stepNames } from "../server/impl.mjs";

test("a step clipped inside a Builds on bullet keeps whole lines, so the saved text alone still reads right", () => {
  const prefix = "Change loader.\n   \n   Builds on:\n   - `lib/input.txt`";
  const plan = [
    "## Steps", "", "1. Change loader.", "   " + "x".repeat(STEP_CLIP - prefix.length + 5),
    "   Builds on:", "   - `lib/input.txt`", "   - `fixtures/golden.json`", "   Files: `src/loader.mjs`", "",
    "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|", "| AC-1 | 1 | `node --version` |",
  ].join("\n");
  const { problems, tasks } = parsePlan(plan, process.env.PATH, process.cwd());
  assert.deepEqual(problems, []);
  const text = tasks[0].step_text;
  assert.ok(!text.includes("`lib/input\n"), "no cut fragment of a bullet");
  assert.equal(stepNames(text, "fixtures/golden.json"), false);
  assert.deepEqual(declaredPaths(text), ["src/loader.mjs"]);
});
