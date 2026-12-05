import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";

for (const [description, opener, content] of [
  ["a quote marker before tildes inside an ordinary fence", "~~~markdown", "> ~~~"],
  ["an HTML comment marker in the info string", "~~~markdown <!-- info", "Fenced example:"],
]) {
  test(description + " preserves exactly the visible Verification obligations", () => {
    const plan = [
      "## Steps",
      "### Step 1. Add the check",
      "Depends on: none",
      "Files: `scripts/x/check.sh`",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "| AC-1 | 1 | [static_assertion] `test -f scripts/x/check.sh` |",
      "## Verification",
      "+ `node --version`",
      "- `bash scripts/x/check.sh`",
      "",
      opener,
      content,
      "+ `node -p 42`",
      "~~~",
      "",
      "+ `./tools/verify.sh`",
      "- [manual:x] Read the report",
      "- Read the report by hand.",
    ].join("\n");

    const parsed = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
    assert.deepEqual(parsed.verification, [{ cmd: "node --version" }]);
    assert.deepEqual(parsed.verificationObligations.map(({ cmd, state }) => [cmd, state]), [
      ["node --version", "active"],
      ["bash scripts/x/check.sh", "deferred"],
      ["./tools/verify.sh", "blocked"],
    ]);
    assert.equal(new Set(parsed.verificationObligations.map(({ claim }) => claim)).size, 3);
    assert.deepEqual(parsed.manualVerification, ["manual:x"]);
  });
}
