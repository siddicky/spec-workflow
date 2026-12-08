import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

test("three Verification commands survive mixed Markdown bullet markers", () => {
  const plan = [
    "## Steps",
    "### Step 1. Add the script",
    "Depends on: none",
    "Files: `scripts/x/check.sh`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f scripts/x/check.sh` |",
    "## Verification",
    "- `node --version`",
    "+ `bash scripts/x/check.sh`",
    "- `./tools/verify.sh`",
    "- [manual:x] Inspect the results.",
    "- Read the report.",
  ].join("\n");
  const { problems, verificationObligations } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(problems, []);
  assert.deepEqual(verificationObligations.map(({ cmd, state }) => ({ cmd, state })), [
    { cmd: "node --version", state: "active" },
    { cmd: "bash scripts/x/check.sh", state: "deferred" },
    { cmd: "./tools/verify.sh", state: "blocked" },
  ]);
  assert.equal(new Set(verificationObligations.map(({ claim }) => claim)).size, 3);
});
