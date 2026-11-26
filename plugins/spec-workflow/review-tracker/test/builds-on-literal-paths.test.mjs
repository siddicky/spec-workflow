import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

for (const cited of ["src/t10-input#fragment", "src/t10 missing"]) {
  test(`a missing Builds on path is reported as written: ${cited}`, () => {
    const plan = [
      "## Steps",
      "",
      "1. Generate.",
      "   Builds on: nothing (new)",
      "   Files: `src/t10-input`",
      "2. Consume.",
      "   Depends on: step 1",
      `   Builds on: \`${cited}\``,
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 2 | `node --version` |",
    ].join("\n");

    const { problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
    assert.ok(
      problems.some((problem) => problem.startsWith("step 2:") && problem.includes(cited)),
      `Expected step 2 to report ${cited}. Got ${JSON.stringify(problems)}`,
    );
  });
}
