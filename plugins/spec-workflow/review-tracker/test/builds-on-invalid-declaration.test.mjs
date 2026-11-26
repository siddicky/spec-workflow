import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("an invalid Files token is reported with its step", () => {
  const token = "src/../bad.mjs";
  const plan = [
    "## Steps",
    "",
    "1. Generate.",
    "   Builds on: nothing (new)",
    `   Files: \`${token}\``,
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
  ].join("\n");

  const { problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.ok(
    problems.some((problem) => problem.startsWith("step 1:") && problem.includes(token)),
    JSON.stringify(problems),
  );
});
