import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

// A warning, not a problem: plans written before step 10 name files without backticks (test/experiment.mjs has one)
// and must still build. The text is never dropped silently: the warning names the step and the text.
test("unquoted text on a Files line is a plan warning naming the step and the text, and does not refuse the plan", () => {
  const plan = [
    "## Steps",
    "",
    "1. Generate.",
    "   Depends on: none",
    "   Builds on: nothing (new)",
    "   Files: src/generated.mjs",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
  ].join("\n");

  const { problems, warnings } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.ok(
    warnings.some((warning) => /^step 1:.*Files.*src\/generated\.mjs/.test(warning)),
    JSON.stringify(warnings),
  );
  assert.deepEqual(problems.filter((problem) => /Files/.test(problem)), [], JSON.stringify(problems));
});
