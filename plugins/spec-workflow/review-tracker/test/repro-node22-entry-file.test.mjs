// F-015: Node 22 never attaches `entryFile` to a test's events, so the harness's reporter must tell a file entry from a
// test some other way. Under Node 22, a passing oracle is credited as passed and a failing one as confirmed, each with an
// executed test, and a file that registered no test is still never credited. The same location rule applies without
// process isolation on the running Node, where no Node sets `entryFile` either.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { classifyRun } from "../server/repro-evidence.mjs";
import { reproVerdict, nodeReportEnv } from "../bin/lane-iter.mjs";

const NODE22 = path.join(os.homedir(), ".nvm/versions/node/v22.23.5/bin/node");
const missing = fs.existsSync(NODE22) ? false : `Node 22 not installed at ${NODE22}`;

function credits(nodeBin, flags) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repro-node22-"));
  try {
    fs.writeFileSync(path.join(dir, "pass.test.mjs"), 'import test from "node:test";\ntest("passes", () => {});\n');
    fs.writeFileSync(path.join(dir, "fail.test.mjs"),
      'import test from "node:test";\nimport assert from "node:assert";\ntest("fails", () => { assert.equal(1, 2); });\n');
    fs.writeFileSync(path.join(dir, "empty.test.mjs"), "export const nothing = 1;\n");
    const run = (file, phase) => {
      const cmd = `${JSON.stringify(nodeBin)} --test ${flags}${file}`;
      const env = { ...process.env };
      for (const name of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[name];
      const asked = nodeReportEnv(env, cmd);
      const res = spawnSync("sh", ["-c", `${cmd} 2>&1`], { cwd: dir, env: asked.env, encoding: "utf8" });
      const report = asked.collect();
      const log = path.join(dir, `${file}.log`);
      fs.writeFileSync(log, res.stdout);
      return {
        exit: res.status, report,
        classified: classifyRun({ phase, cmd, exit: res.status, text: res.stdout, report }),
        verified: reproVerdict({ exit: res.status, timed_out: false, report }, log, dir, cmd, []).ok,
      };
    };

    const pass = run("pass.test.mjs", "verify");
    assert.equal(pass.exit, 0, String(pass.report));
    assert.ok(pass.report, "Node 22 wrote the harness's report");
    assert.deepEqual(pass.classified, { class: "passed", executed: 1 }, pass.report);

    const fail = run("fail.test.mjs", "validate");
    assert.notEqual(fail.exit, 0, String(fail.report));
    assert.deepEqual(fail.classified, { class: "confirmed", executed: 1 }, fail.report);
    assert.equal(fail.verified, true, fail.report);

    // a file that registered no test passes too, but it is no executed test
    const empty = run("empty.test.mjs", "verify");
    assert.equal(empty.exit, 0, String(empty.report));
    assert.deepEqual(empty.classified, { class: "unresolved", reason: "no executed tests reported", executed: 0 }, empty.report);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("F-015 a Node 22 run credits its passing and failing tests", { skip: missing }, () => {
  const version = spawnSync(NODE22, ["--version"], { encoding: "utf8" }).stdout.trim();
  assert.match(version, /^v22\./);
  credits(NODE22, "");
});

test("F-015 a run without process isolation credits its passing and failing tests by the same rule", () => {
  credits(process.execPath, "--test-isolation=none ");
});
