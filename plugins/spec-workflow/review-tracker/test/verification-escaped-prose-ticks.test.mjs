import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

import { commandClaim } from "../server/orbstack.mjs";

test("escaped prose backticks leave the actual Verification span and producer intact", () => {
  const cmd = "./scripts/x/check.sh";
  const plan = [
    "## Steps",
    "### Step 1. Add the script",
    "Depends on: none",
    "Files: `scripts/x/check.sh`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f scripts/x/check.sh` |",
    "## Verification",
    "- Run the \\`check\\` with `" + cmd + "`",
  ].join("\n");
  const { problems, verificationObligations } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(problems, []);
  assert.deepEqual(verificationObligations.map(({ cmd, claim, state, waiting_on }) => ({ cmd, claim, state, waiting_on })), [
    { cmd, claim: commandClaim(cmd), state: "deferred", waiting_on: ["T-1"] },
  ]);
});
