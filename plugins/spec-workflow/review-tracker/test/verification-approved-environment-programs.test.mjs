import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { parsePlan } from "../server/impl.mjs";

const repo = process.cwd();

function parse(cmd) {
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
  return parsePlan(plan, process.env.PATH, repo, null, "HEAD");
}

test("a program glob that expands to an executable reaches Verification", () => {
  const glob = "./plugins/spec-*/review-tracker/bin/routing.mjs";
  const cmd = glob + " export /dev/stdin";
  const tracker = '{"tracker_format":1,"routing":{"decisions":[]}}';
  const expanded = spawnSync("/bin/sh", ["-c", "printf '%s\\n' \"$1\" | " + cmd, "sh", tracker], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(expanded.status, 0, expanded.stderr);
  const parsed = parse(cmd);
  assert.deepEqual(parsed.verificationObligations.map(({ state }) => state), ["active"]);
  assert.deepEqual(parsed.verification, [{ cmd }]);
});

test("an absolute verification program can be resolved by the approved environment", () => {
  const cmd = "/opt/tools/bin/lint src";
  const parsed = parse(cmd);
  assert.deepEqual(parsed.verificationObligations.map(({ state }) => state), ["active"]);
  assert.deepEqual(parsed.verification, [{ cmd }]);
});
