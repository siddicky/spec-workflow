import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

test("CRLF line separators are not part of Files and Builds on markers", () => {
  const plan = [
    "## Steps",
    "",
    "### Step 1",
    "Generate the fixture.",
    "   Depends on: none",
    "   Builds on: nothing (new)",
    "   Files: none",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
    "",
  ].join("\r\n");

  const { tasks, problems } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(tasks.map((task) => task.builds_on), [[]]);
  assert.deepEqual(problems, []);
});
