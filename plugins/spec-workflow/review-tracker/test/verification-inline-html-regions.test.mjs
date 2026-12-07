// Inline HTML is a hidden region wherever it sits (review F-015): inside a table cell, and across the continuation lines of a
// list item. Nothing inside it is a check or a declared path; the text around it stays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

const parse = (stepLines, cell) => parsePlan([
  "## Steps",
  "### Step 1. A",
  "Depends on: none",
  ...stepLines,
  "## AC trace table",
  "| AC | Delivering step | Verified by |",
  "|---|---|---|",
  `| AC-1 | 1 | ${cell} |`,
  "## Verification",
  "- `node --version`",
].join("\n"), process.env.PATH, process.cwd(), null, "HEAD");

test("a comment in a Verified by cell hides its command; the visible command beside it is the check", () => {
  const parsed = parse(["Files: `a.txt`"], "<!-- `git status` --> `node --version`");
  assert.deepEqual(parsed.tasks[0].local_checks.map(({ cmd }) => cmd), ["node --version"]);
});

test("a comment spanning a list item's continuation lines hides the path inside it", () => {
  const parsed = parse(["- Files: `a.txt` <!-- old", "  `b.txt` --> `c.txt`"], "`node --version`");
  assert.deepEqual(parsed.tasks[0].files, ["a.txt", "c.txt"]);
});
