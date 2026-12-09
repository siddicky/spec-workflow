import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";
import { reproVerdict, nodeReportEnv } from "../bin/lane-iter.mjs";

test("a cleanup status after TAP does not turn a file exit into a failing test", (t) => {
  const carrier = fileURLToPath(new URL("../server/repro-evidence.mjs", import.meta.url));
  const source = 'import test from "node:test"; test("passes", () => {}); process.exitCode = 1;';
  const args = ["--test", "--test-reporter=tap", "--import=data:text/javascript," + encodeURIComponent(source), carrier];
  const script = '"$@"; status=$?; printf "%s\\n" "not ok 1 - cleanup incomplete"; exit "$status"';
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  const cmd = ["sh", "-c", script, "wrapper", "node", ...args].map(quote).join(" ");
  const nodeReport = nodeReportEnv(env, cmd);
  const run = spawnSync("sh", ["-c", script, "wrapper", process.execPath, ...args], { encoding: "utf8", env: nodeReport.env });
  const report = nodeReport.collect();
  const text = run.stdout + run.stderr;
  assert.equal(run.status, 1, text);
  assert.match(text, /^# pass 1$/m);
  assert.match(text, /^  exitCode: 1$/m);
  assert.match(text, /^# duration_ms [^\n]+\nnot ok 1 - cleanup incomplete$/m);

  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...rest) => file === carrier ? text : read(file, ...rest));
  assert.deepEqual({
    classified: classifyRun({ phase: "validate", cmd, exit: run.status, text, report }),
    verified: reproVerdict({ exit: run.status, timed_out: false, report }, carrier, process.cwd(), cmd).ok,
  }, {
    classified: { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 },
    verified: false,
  });
});
