// Shared support for the tests that read what Node's own test runner prints: they spawn the installed `node` on a fixture in a
// temp directory, under the spec reporter and under the TAP reporter, and hand checkResult the log of what it printed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REPORTERS = ["spec", "tap"];

export const esmTest = (title) => `import { test } from "node:test";\ntest(${JSON.stringify(title)}, () => {});\n`;
export const NO_TEST = "// This file registers no tests.\n";

// Writes `fixtures` ({relative path: text}) into a fresh temp directory (removed after the test), runs
// `node --test --test-reporter=<reporter> <args>` there with NODE_TEST_CONTEXT removed, and returns { log, exit }: the log file
// holding what it printed, and the exit status (which must be 0 unless allowFail is set).
export function nodeReportLog(t, { fixtures, args, reporter, allowFail = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(fixtures)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, ...args], { cwd: dir, encoding: "utf8", env });
  if (!allowFail) assert.equal(run.status, 0, `${reporter}: ${run.stdout}${run.stderr}`);
  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, run.stdout);
  return { log, exit: run.status };
}
