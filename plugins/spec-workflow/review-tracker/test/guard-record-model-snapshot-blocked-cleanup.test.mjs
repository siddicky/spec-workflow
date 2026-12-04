import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("a blocked recording removes its model copy after a transient cleanup error", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".blocked-model-cleanup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const preload = path.join(root, "fail-once.cjs");
  const report = path.join(root, "cleanup.json");
  fs.writeFileSync(preload, `
    const fs = require("node:fs");
    const path = require("node:path");
    if (path.basename(process.argv[1] || "") === "guard-record.mjs") {
      let failedPath;
      const remove = fs.rmSync;
      fs.rmSync = function (target, ...args) {
        if (!failedPath && typeof target === "string" &&
            path.dirname(target) === process.env.TMPDIR &&
            path.basename(target).startsWith("guard-model-")) {
          failedPath = target;
          throw Object.assign(new Error("injected transient cleanup error"), { code: "EIO" });
        }
        return remove.call(this, target, ...args);
      };
      process.on("exit", () => {
        if (failedPath) {
          fs.writeFileSync(process.env.CLEANUP_REPORT, JSON.stringify({
            path: failedPath,
            exists: fs.existsSync(failedPath),
          }));
        }
      });
    }
  `);

  const fixture = fileURLToPath(new URL(
    "./guard-record-model-snapshot-coverage-directory.test.mjs", import.meta.url,
  ));
  const env = {
    ...process.env,
    TMPDIR: root,
    NODE_OPTIONS: `--require ${JSON.stringify(preload)}`,
    CLEANUP_REPORT: report,
  };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", fixture], { env, encoding: "utf8" });

  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.ok(fs.existsSync(report), "the recorder reached the injected cleanup error");
  const observed = JSON.parse(fs.readFileSync(report, "utf8"));
  assert.equal(observed.exists, false, `the recorder left ${observed.path} at exit`);
});
