import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlan } from "../server/impl.mjs";
import { commandClaim } from "../server/orbstack.mjs";

for (const [kind, open, close] of [
  ["fence", "~~~markdown", "~~~"],
  ["comment", "<!--", "-->"],
]) {
  test(`a heading in a Markdown ${kind} preserves the visible Verification check`, () => {
    const cmd = "./scripts/x/check.sh";
    const plan = [
      "## Steps",
      "### Step 1. Add the check",
      "Depends on: none",
      "Files: `scripts/x/check.sh`",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "| AC-1 | 1 | [static_assertion] `test -f scripts/x/check.sh` |",
      "## Verification",
      "- `node --version`",
      "",
      open,
      "## Sample heading",
      "An example section.",
      close,
      "",
      "+ `" + cmd + "`",
    ].join("\n");

    const parsed = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
    assert.deepEqual(
      parsed.verificationObligations.map(({ cmd, claim, state, waiting_on }) => ({
        cmd, claim, state, waiting_on,
      })),
      [
        { cmd: "node --version", claim: commandClaim("node --version"), state: "active", waiting_on: [] },
        { cmd, claim: commandClaim(cmd), state: "deferred", waiting_on: ["T-1"] },
      ],
    );
  });
}
