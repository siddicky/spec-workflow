import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";

// R-7's rule beyond the [alias] tag: a bracketed Verification marker is read as written, not as markdown-it renders it, so a
// reference definition with the same label never turns the marker into a link.
const t = "`";
const base = [
  "## Steps", "### Step 1. A", "Depends on: none", "Files: " + t + "a.txt" + t,
  "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
  "| AC-1 | 1 | [static_assertion] " + t + "test -f a.txt" + t + " |",
];

test("a [manual:<id>] Verification marker survives a reference definition with the same label", () => {
  const plan = [...base, "## Verification", "- [manual:ui-check] open the page and look at it", "",
    "[manual:ui-check]: docs/ui.md"].join("\n");
  const parsed = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(parsed.manualVerification, ["manual:ui-check"]);
  assert.deepEqual(parsed.problems.filter((p) => /manual/.test(p)), []);
});

