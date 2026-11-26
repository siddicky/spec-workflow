import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

for (const [token, escaped] of [
  ["\tplugins", "\\x09plugins"],
  ["plugins\t", "plugins\\x09"],
]) {
  test(`a tab in a metadata token: a problem on Builds on, a warning on Files: ${escaped}`, () => {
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

    const { problems, warnings } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
    const labelsOf = (list) =>
      list
        .filter((line) => line.startsWith("step 1:") && line.includes(escaped))
        .map((line) => line.match(/"(Files|Builds on)"/)?.[1])
        .filter(Boolean)
        .sort();
    assert.deepEqual(labelsOf(problems), ["Builds on"], JSON.stringify(problems));
    assert.deepEqual(labelsOf(warnings), ["Files"], JSON.stringify(warnings));
  });
}
