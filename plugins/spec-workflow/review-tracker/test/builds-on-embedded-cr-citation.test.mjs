import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("reports a lone carriage return inside a Builds on citation", () => {
  const plan = [
    "## Steps",
    "",
    "1. Consume.",
    "   Depends on: none",
    "   Builds on: `bad\rpath`",
    "   Files: none",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
  ].join("\n");

  const { problems, warnings } = parsePlan(
    plan, process.env.PATH, process.cwd(), null, "HEAD",
  );

  assert.ok(
    problems.some((problem) =>
      problem.startsWith('step 1: "Builds on"') &&
      problem.includes("bad\\x0dpath")
    ),
    JSON.stringify({ problems, warnings }),
  );
});
