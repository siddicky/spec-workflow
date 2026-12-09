import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";
import { reproVerdict, nodeReportEnv } from "../bin/lane-iter.mjs";

test("TAP-like stdout does not hide a failing Node spec test", (t) => {
  const carrier = path.resolve("plugins/spec-workflow/review-tracker/server/repro-evidence.mjs");
  const fixture = `
    import test from "node:test";
    import assert from "node:assert/strict";
    test("real", () => {
      console.log("TAP version 13");
      assert.equal(1, 2);
    });
  `;
  const args = ["--test", "--import=data:text/javascript," + encodeURIComponent(fixture), carrier];
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  const cmd = ["node", ...args].map(quote).join(" ");
  const nodeReport = nodeReportEnv(env, cmd);
  const run = spawnSync(process.execPath, args, { encoding: "utf8", env: nodeReport.env });
  const report = nodeReport.collect();
  const text = run.stdout + run.stderr;
  assert.equal(run.status, 1, text);
  assert.match(text, /^ℹ fail 1$/m);
  assert.match(text, /AssertionError \[ERR_ASSERTION\]/);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...options) => file === carrier ? text : read(file, ...options));

  assert.deepEqual({
    classified: classifyRun({ phase: "validate", cmd, exit: run.status, text, report }),
    verified: reproVerdict({ exit: run.status, timed_out: false, report }, carrier, process.cwd(), cmd).ok,
  }, {
    classified: { class: "confirmed", executed: 1 },
    verified: true,
  });
});
