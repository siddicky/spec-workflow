import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("a citation containing a null byte is a plan problem", () => {
  const plan = [
    "## Steps",
    "",
    "1. Consume.",
    "   Depends on: none",
    "   Builds on: `bad\0path`",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
  ].join("\n");

  let problems;
  assert.doesNotThrow(() => {
    ({ problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD"));
  });
  assert.ok(
    problems.some((problem) => /^step 1:.*Builds on/.test(problem) && problem.includes("bad")),
    JSON.stringify(problems),
  );
});
