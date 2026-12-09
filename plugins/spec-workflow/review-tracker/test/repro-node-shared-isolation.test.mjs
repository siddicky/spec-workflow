import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { nodeReportEnv, reproVerdict } from "../bin/lane-iter.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

test("a failing test body is credited with process isolation disabled", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repro-shared-isolation-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = "oracle.test.mjs";
  fs.writeFileSync(path.join(dir, file), `
    import { test } from "node:test";
    import assert from "node:assert/strict";
    test("fails", () => assert.equal(1, 2));
  `);
  const env = { ...process.env };
  for (const key of ["NODE_OPTIONS", "NODE_TEST_CONTEXT", "FORCE_COLOR", "NO_COLOR"]) {
    delete env[key];
  }

  const args = ["--test", "--test-isolation=none", file];
  const cmd = `node ${args.join(" ")}`;
  const capture = nodeReportEnv(env, cmd);
  const child = spawnSync(process.execPath, args, {
    cwd: dir, env: capture.env, encoding: "utf8",
  });
  const report = capture.collect();
  const text = child.stdout + child.stderr;
  assert.equal(child.status, 1, text);
  assert.match(text, /ERR_ASSERTION/);
  const log = path.join(dir, "oracle.log");
  fs.writeFileSync(log, text);

  assert.deepEqual({
    classification: classifyRun({ phase: "validate", cmd, exit: child.status, text, report }),
    verified: reproVerdict({ exit: child.status, report }, log, dir, cmd).ok,
  }, {
    classification: { class: "confirmed", executed: 1 },
    verified: true,
  });
});
