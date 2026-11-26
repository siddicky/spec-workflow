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

  // The same plan parses the same whatever its final line ending is.
  const lf = plan.replace(/\r\n/g, "\n");
  const variants = [plan, plan.replace(/\r\n$/, ""), plan.replace(/\r\n$/, "\r\n\r\n"), lf, lf.replace(/\n$/, "")];
  for (const v of variants) {
    const r = parsePlan(v, process.env.PATH, process.cwd(), null, "HEAD");
    assert.deepEqual(r.tasks.map((t) => t.builds_on), [[]]);
    assert.deepEqual(r.problems, []);
  }
});
