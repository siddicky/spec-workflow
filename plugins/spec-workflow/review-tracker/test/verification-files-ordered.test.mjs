import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";
import { commandClaim } from "../server/orbstack.mjs";

test("an ordered Files continuation supplies the producer for a directly invoked verification script", () => {
  const cmd = "./scripts/x/check.sh";
  const plan = [
    "## Steps",
    "### Step 1. Add the script",
    "Depends on: none",
    "Files:",
    "  1. `scripts/x/check.sh`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f scripts/x/check.sh` |",
    "## Verification",
    "- `" + cmd + "`",
  ].join("\n");
  const parsed = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(
    parsed.verificationObligations.map(({ cmd, claim, state, waiting_on }) => ({ cmd, claim, state, waiting_on })),
    [{ cmd, claim: commandClaim(cmd), state: "deferred", waiting_on: ["T-1"] }],
  );
});
