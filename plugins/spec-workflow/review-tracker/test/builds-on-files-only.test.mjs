import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("a prerequisite's prose cannot supply a Builds on path", () => {
  const plan = [
    "## Steps",
    "",
    "1. Discuss `src/future-build-input.txt`.",
    "   Builds on: nothing (new)",
    "   Files: `docs/notes.md`",
    "2. Consume the input.",
    "   Depends on: step 1",
    "   Builds on: `src/future-build-input.txt`",
    "   Files: `src/consumer.mjs`",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 2 | `node --version` |",
  ].join("\n");

  const { problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.ok(
    problems.some((problem) => /step 2\b.*Builds on.*src\/future-build-input\.txt/.test(problem)),
    `Expected a step 2 Builds on problem, got ${JSON.stringify(problems)}`,
  );
});
