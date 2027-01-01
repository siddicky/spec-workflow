import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("Effects in a heading is part of the title", async (t) => {
  for (const title of ["Effects: Document the adapter", "Effects: fs", "Effects: none"]) {
    await t.test(title, () => {
      const plan = [
        "## Steps",
        `### Step 1. ${title}`,
        "Depends on: none",
        "Files: `src/app.mjs`",
        "",
        "## AC trace table",
        "| AC | Delivering step | Verified by |",
        "|---|---|---|",
        "| AC-1 | 1 | [static_assertion] [new] `test -f src/app.mjs` |",
      ].join("\n");
      const { problems, tasks } = parsePlan(plan, process.env.PATH, process.cwd());
      assert.deepEqual(
        { problems, declared: tasks[0].declared_effects },
        { problems: [], declared: null },
      );
    });
  }
});
