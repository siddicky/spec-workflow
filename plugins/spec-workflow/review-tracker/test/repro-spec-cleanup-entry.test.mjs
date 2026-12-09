import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";
import { reproVerdict, nodeReportEnv } from "../bin/lane-iter.mjs";

test("cleanup output after a Node report does not count as a failing body", (t) => {
  const carrier = path.resolve("plugins/spec-workflow/review-tracker/server/repro-evidence.mjs");
  const fixture = 'import test from "node:test"; test("passes", () => {}); process.exitCode = 1;';
  const args = ["--test", "--import=data:text/javascript," + encodeURIComponent(fixture), carrier];
  const script = '"$@"; status=$?; printf "\\n\\n%s\\n%s\\n%s\\n" "test at cleanup.mjs:10:3" "✖ cleanup (3ms)" "  cache is still locked"; exit "$status"';
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  const cmd = ["sh", "-c", script, "wrapper", "node", ...args].map(quote).join(" ");
  const nodeReport = nodeReportEnv(env, cmd);
  const run = spawnSync("sh", ["-c", script, "wrapper", process.execPath, ...args], { encoding: "utf8", env: nodeReport.env });
  const report = nodeReport.collect();
  const text = run.stdout + run.stderr;
  assert.equal(run.status, 1, text);
  assert.match(text, /^ℹ pass 1$/m);
  assert.match(text, /^  'test failed'\n+test at cleanup\.mjs:10:3\n✖ cleanup \(3ms\)/m);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...options) => file === carrier ? text : read(file, ...options));

  assert.deepEqual({
    classified: classifyRun({ phase: "validate", cmd, exit: run.status, text, report }),
    verified: reproVerdict({ exit: run.status, timed_out: false, report }, carrier, process.cwd(), cmd).ok,
  }, {
    classified: { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 },
    verified: false,
  });
});
