import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { parsePlan } from "../server/impl.mjs";

test("a tilde-expanded program reaches Verification in the approved environment", (t) => {
  const repo = process.cwd();
  const savedHome = process.env.HOME;
  process.env.HOME = path.join(repo, ".t12-repro-home");
  t.after(() => {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
  });

  const cmd = "~/bin/check src";
  const plan = [
    "## Steps",
    "### Step 1. Add an input",
    "Depends on: none",
    "Files: `src/example.txt`",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "| AC-1 | 1 | [static_assertion] `test -f src/example.txt` |",
    "## Verification",
    "- `" + cmd + "`",
  ].join("\n");

  const parsed = parsePlan(plan, process.env.PATH, repo, null, "HEAD");
  assert.deepEqual(parsed.verificationObligations.map(({ state }) => state), ["active"]);
  assert.deepEqual(parsed.verification, [{ cmd }]);
});
