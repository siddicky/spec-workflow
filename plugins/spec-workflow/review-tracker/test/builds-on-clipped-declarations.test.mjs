import assert from "node:assert/strict";
import { test } from "node:test";
import { declaredPaths, parsePlan, STEP_CLIP } from "../server/impl.mjs";

test("a clipped Builds on bullet does not add declared paths", () => {
  const prefix = "Change loader.\n   \n   Builds on:\n   - `lib/input.txt`";
  const plan = [
    "## Steps", "", "1. Change loader.",
    "   " + "x".repeat(STEP_CLIP - prefix.length + 5),
    "   Builds on:", "   - `lib/input.txt`", "   - `fixtures/golden.json`",
    "   Files: `src/loader.mjs`", "",
    "## AC trace table", "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|", "| AC-1 | 1 | `node --version` |",
  ].join("\n");
  const { tasks } = parsePlan(plan, process.env.PATH, process.cwd());
  assert.deepEqual(declaredPaths(tasks[0].step_text), ["src/loader.mjs"]);
});
