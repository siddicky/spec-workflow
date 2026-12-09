import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";
import { nodeReportEnv } from "../bin/lane-iter.mjs";

test("spec classification credits an assertion after the test logs its own counters", () => {
  const carrier = fileURLToPath(new URL("../server/repro-evidence.mjs", import.meta.url));
  const source = `
    import test from "node:test";
    import assert from "node:assert/strict";
    test("fails", () => {
      console.log("ℹ pass 0\\nℹ fail 0");
      assert.equal(1, 2);
    });
  `;
  const args = ["--test", "--import=data:text/javascript," + encodeURIComponent(source), carrier];
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  const cmd = ["node", ...args].map(quote).join(" ");
  const nodeReport = nodeReportEnv(env, cmd);
  const run = spawnSync(process.execPath, args, { encoding: "utf8", env: nodeReport.env });
  const report = nodeReport.collect();
  const text = run.stdout + run.stderr;
  assert.equal(run.status, 1, text);
  assert.match(text, /^ℹ fail 0\n[\s\S]*^ℹ fail 1$/m);
  assert.match(text, /AssertionError \[ERR_ASSERTION\]/);

  assert.deepEqual(classifyRun({ phase: "validate", cmd, exit: run.status, text, report }), {
    class: "confirmed",
    executed: 1,
  });
});
