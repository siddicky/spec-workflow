import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

test("a path inside a quoted argument does not create a verification prerequisite", () => {
  const cmd = `node -e "console.log('using check.sh now')"`;
  const plan = [
    "## Steps",
    "### Step 1. Add a check",
    "Depends on: none",
    "Files: `check.sh`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f check.sh` |",
    "## Verification",
    "- `" + cmd + "`",
  ].join("\n");

  const { problems, verification, verificationObligations } = parsePlan(plan, process.env.PATH, process.cwd());
  assert.deepEqual(problems, []);
  assert.equal(verificationObligations.length, 1);
  const [obligation] = verificationObligations;
  assert.equal(obligation.state, "active");
  assert.deepEqual(obligation.waiting_on, []);
  assert.deepEqual(obligation.named_paths, []);
  assert.deepEqual(verification, [{ cmd }]);
});
