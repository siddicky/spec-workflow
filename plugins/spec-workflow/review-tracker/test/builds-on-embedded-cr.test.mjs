import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("reports an embedded carriage return in a Files token", () => {
  const plan = [
    "## Steps",
    "",
    "1. Consume.",
    "   Depends on: none",
    "   Builds on: nothing (new)",
    "   Files: `good.txt`, `bad\rpath`",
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
      problem.startsWith('step 1: "Files"') && problem.includes("bad\\x0dpath")
    ),
    JSON.stringify(problems),
  );
});
