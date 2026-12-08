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

test("the default reporter credits a failing assertion with a multiline title", (t) => {
  const fixture = 'import test from "node:test"; import assert from "node:assert/strict"; test("first\\nsecond", () => assert.equal(1, 2));';
  const args = ["--test", "--import=data:text/javascript," + encodeURIComponent(fixture), carrier];
  const cmd = ["node", ...args].map((word) => "'" + word.replaceAll("'", "'\\''") + "'").join(" ");
  const nodeReport = nodeReportEnv(env, cmd);
  const run = spawnSync(process.execPath, args, { encoding: "utf8", env: nodeReport.env });
  const report = nodeReport.collect();
  const text = run.stdout + run.stderr;
  assert.equal(run.status, 1, text);
  assert.match(text, /ERR_ASSERTION/);
  assert.match(text, /^✖ first\nsecond \(/m);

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
