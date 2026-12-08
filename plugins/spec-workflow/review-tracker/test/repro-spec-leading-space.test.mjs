import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";
import { nodeReportEnv } from "../bin/lane-iter.mjs";

const carrier = fileURLToPath(new URL("../server/repro-evidence.mjs", import.meta.url));
const env = { ...process.env };
for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];

const fixture = 'import test from "node:test"; import assert from "node:assert/strict"; test(" leading space", () => assert.equal(1, 2));';
const args = ["--test", "--import=data:text/javascript," + encodeURIComponent(fixture), carrier];
for (const color of [false, true]) {
  test("an assertion failure with leading whitespace in its title is confirmed (color=" + color + ")", () => {
    const cmd = ["node", ...args].join(" ");
    const nodeReport = nodeReportEnv(color ? { ...env, FORCE_COLOR: "1" } : env, cmd);
    const run = spawnSync(process.execPath, args, { encoding: "utf8", env: nodeReport.env });
    const report = nodeReport.collect();
    const text = run.stdout + run.stderr;
    assert.equal(run.status, 1, text);
    assert.match(text, /ERR_ASSERTION/);
    assert.deepEqual(classifyRun({ phase: "validate", cmd,
      exit: run.status, text, report }), { class: "confirmed", executed: 1 });
  });
}
