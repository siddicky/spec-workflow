import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("tree lookup compares the path after removing exactly one leading ./", () => {
  const plan = [
    "## Steps",
    "",
    "1. Consume.",
    "   Builds on: `././plugins`",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
  ].join("\n");

  const { problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.ok(
    problems.some((problem) =>
      problem.startsWith("step 1:") &&
      problem.includes("Builds on") &&
      problem.includes("./plugins")
    ),
    JSON.stringify(problems),
  );
});
