import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

test("a declared glob operand keeps the Verification command active", () => {
  const plan = [
    "## Steps",
    "### Step 1. Add test cases",
    "Depends on: none",
    "Files: `test/*.test.mjs`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f test/example.test.mjs` |",
    "## Verification",
    "- `node --test test/*.test.mjs`",
  ].join("\n");
  const { problems, verificationObligations } = parsePlan(plan, process.env.PATH, process.cwd());
  assert.deepEqual(problems, []);
  assert.equal(verificationObligations.length, 1);
  assert.equal(verificationObligations[0].state, "active");
  assert.deepEqual(verificationObligations[0].named_paths, []);
});
