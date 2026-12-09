import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

import { reproVerdict, nodeReportEnv } from "../bin/lane-iter.mjs";

const carrier = fileURLToPath(new URL("../server/repro-evidence.mjs", import.meta.url));
const env = { ...process.env };
for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];

test("a wrapper's cleanup message does not turn a file-process failure into a failed test", (t) => {
  const fixture = 'import test from "node:test"; test("passes", () => {}); process.exitCode = 1;';
  const script = '"$@"; result=$?; printf "%s\n" "✖ cleanup incomplete"; exit "$result"';
  const args = ["--test", "--import=data:text/javascript," + encodeURIComponent(fixture), carrier];
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  const cmd = ["sh", "-c", script, "wrapper", "node", ...args].map(quote).join(" ");
  const nodeReport = nodeReportEnv(env, cmd);
  const run = spawnSync("sh", ["-c", script, "wrapper", process.execPath, ...args], { encoding: "utf8", env: nodeReport.env });
  const report = nodeReport.collect();
  const text = run.stdout + run.stderr;
  assert.equal(run.status, 1, text);
  assert.match(text, /^ℹ pass 1$/m);
  assert.match(text, /^  'test failed'$/m);
  const log = fileURLToPath(import.meta.url);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...options) => file === log ? text : read(file, ...options));
  assert.deepEqual({
    classified: classifyRun({ phase: "validate", cmd, exit: run.status, text, report }),
    verified: reproVerdict({ exit: run.status, timed_out: false, report }, log, process.cwd(), cmd).ok,
  }, {
    classified: { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 },
    verified: false,
  });
});
