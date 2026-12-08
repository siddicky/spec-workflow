import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

for (const cmd of [">/dev/null ./tools/verify.sh", "! MODE=strict ./tools/verify.sh"]) {
  test(`a shell prefix preserves the missing program in ${cmd}`, () => {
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

    const parsed = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
    assert.deepEqual(parsed.problems, []);
    assert.equal(parsed.verificationObligations.length, 1);
    const [obligation] = parsed.verificationObligations;
    assert.equal(obligation.cmd, cmd);
    assert.equal(obligation.state, "blocked");
    assert.equal(obligation.reason, "no declared producer for tools/verify.sh");
    assert.deepEqual(obligation.named_paths, ["tools/verify.sh"]);
  });
}
