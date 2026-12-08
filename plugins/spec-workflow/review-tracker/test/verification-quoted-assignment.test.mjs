import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

test("a quoted environment assignment preserves inference for the missing verification program", () => {
  const cmd = 'MODE="strict mode" ./tools/verify.sh';
  const plan = [
    "## Steps",
    "### Step 1. Add a file",
    "Depends on: none",
    "Files: `src/example.txt`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f src/example.txt` |",
    "## Verification",
    "- `" + cmd + "`",
  ].join("\n");

  const { problems, verificationObligations } = parsePlan(plan, process.env.PATH, process.cwd());
  assert.deepEqual(problems, []);
  assert.equal(verificationObligations.length, 1);
  const [obligation] = verificationObligations;
  assert.equal(obligation.cmd, cmd);
  assert.equal(obligation.state, "blocked");
  assert.equal(obligation.reason, "no declared producer for tools/verify.sh");
  assert.deepEqual(obligation.named_paths, ["tools/verify.sh"]);
});
