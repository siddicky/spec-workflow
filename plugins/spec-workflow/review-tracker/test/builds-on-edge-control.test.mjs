import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

for (const [token, escaped] of [
  ["\tplugins", "\\x09plugins"],
  ["plugins\t", "plugins\\x09"],
]) {
  test(`reports a tab in both metadata tokens: ${escaped}`, () => {
    const plan = [
      "## Steps",
      "",
      "1. Consume.",
      "   Depends on: none",
      `   Builds on: \`${token}\``,
      `   Files: \`${token}\``,
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | `node --version` |",
    ].join("\n");

    const { problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
    const labels = problems
      .filter((problem) => problem.startsWith("step 1:") && problem.includes(escaped))
      .map((problem) => problem.match(/"(Files|Builds on)"/)?.[1])
      .filter(Boolean)
      .sort();
    assert.deepEqual(labels, ["Builds on", "Files"], JSON.stringify(problems));
  });
}
