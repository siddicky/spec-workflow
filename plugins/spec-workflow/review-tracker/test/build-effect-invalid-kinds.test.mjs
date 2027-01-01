import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("malformed effect names produce a step-level plan problem", async (t) => {
  for (const value of ["dep_s", "`f_s`", "n*one", "d`e`ps"]) {
    await t.test(value, () => {
      const plan = [
        "## Steps",
        "### Step 1. Change the adapter",
        "Depends on: none",
        "Files: `src/app.mjs`",
        `- **Effects:** ${value}`,
        "",
        "## AC trace table",
        "| AC | Delivering step | Verified by |",
        "|---|---|---|",
        "| AC-1 | 1 | attestation |",
      ].join("\n");
      const result = parsePlan(plan, process.env.PATH, process.cwd());
      assert.ok(
        result.problems.some((problem) => problem.startsWith("step 1: Effects: unknown effect")),
        `${value} was accepted as ${JSON.stringify(result.tasks[0].declared_effects)}`,
      );
    });
  }
});
