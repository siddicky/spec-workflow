import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("non-word values remain prose after the Effects label", async (t) => {
  for (const line of ["- **Effects:** —", "Effects: …", "Effects: pending,, review"]) {
    await t.test(line, () => {
      const plan = [
        "# Fixture plan", "## Steps", "### Step 1. Record the outcome",
        "Depends on: none", "Files: `src/out.mjs`", line,
        "Record what changed.", "## AC trace table",
        "| AC | Delivering step | Verified by |", "|---|---|---|",
        "| AC-1 | 1 | [static_assertion] [new] `test -f src/out.mjs` |",
      ].join("\n");
      const { tasks: [task], problems, warnings } = parsePlan(plan, process.env.PATH, process.cwd());
      const expectedWarning = warnings.some((warning) =>
        warning.startsWith("step 1:") &&
        warning.includes(line) &&
        /read as text.*Effects: none/.test(warning)
      );
      assert.deepEqual({
        declared: task.declared_effects,
        problems,
        keptInPlace: task.step_text.includes(`\n${line}\nRecord what changed.`),
        warning: expectedWarning,
      }, { declared: null, problems: [], keptInPlace: true, warning: true });
    });
  }
});
