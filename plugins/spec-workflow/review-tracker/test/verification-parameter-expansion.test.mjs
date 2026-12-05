import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

test("a pipe inside an assignment value preserves the declared program", () => {
  const cmd = "MODE=${MODE:-positive|negative} ./scripts/x/check.sh";
  const plan = [
    "## Steps",
    "### Step 1. Add a check",
    "Depends on: none",
    "Files: `scripts/x/check.sh`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f scripts/x/check.sh` |",
    "## Verification",
    "- `" + cmd + "`",
  ].join("\n");

  const parsed = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(parsed.problems, []);
  assert.equal(parsed.verificationObligations.length, 1);
  const [obligation] = parsed.verificationObligations;
  assert.equal(obligation.cmd, cmd);
  assert.equal(obligation.state, "deferred");
  assert.deepEqual(obligation.waiting_on, ["T-1"]);
  assert.deepEqual(obligation.named_paths, ["scripts/x/check.sh"]);
});
