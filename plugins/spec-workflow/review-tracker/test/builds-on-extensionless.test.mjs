import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("an extensionless Files declaration satisfies direct and transitive Builds on citations", () => {
  const plan = [
    "## Steps",
    "",
    "1. Generate the input.",
    "   Builds on: nothing (new)",
    "   Files: `src/t10-generated-input`",
    "2. Consume the input.",
    "   Depends on: step 1",
    "   Builds on: `src/t10-generated-input`",
    "   Files: `src/consumer.mjs`",
    "3. Consume the input again.",
    "   Depends on: step 2",
    "   Builds on: `src/t10-generated-input`",
    "   Files: `src/other.mjs`",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 3 | `node --version` |",
  ].join("\n");

  const { problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(problems.filter((problem) => problem.includes("Builds on")), []);
});
