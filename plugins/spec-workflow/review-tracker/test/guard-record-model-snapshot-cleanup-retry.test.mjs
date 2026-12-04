import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const snapshotSuite = fileURLToPath(
  new URL("./guard-record-model-snapshot.test.mjs", import.meta.url),
);

test("a transient removal failure leaves no model copy when the recorder exits", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".snapshot-cleanup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const preload = path.join(root, "fail-once.cjs");
  const report = path.join(root, "cleanup.json");
  fs.writeFileSync(preload, `
    const fs = require("node:fs");
    const path = require("node:path");
    if (path.basename(process.argv[1] || "") === "guard-record.mjs") {
      let copy;
      const remove = fs.rmSync;
      fs.rmSync = function (target, ...args) {
        if (!copy && typeof target === "string" &&
            path.basename(target).startsWith("guard-model-") &&
            path.dirname(target) === process.env.TMPDIR) {
          copy = target;
          throw Object.assign(new Error("injected transient cleanup failure"), { code: "EIO" });
        }
        return remove.call(this, target, ...args);
      };
      process.on("exit", () => {
        if (copy) {
          fs.writeFileSync(process.env.SNAPSHOT_CLEANUP_REPORT, JSON.stringify({
            copy,
            leftover: fs.existsSync(copy),
          }));
        }
      });
    }
  `);

  const env = {
    ...process.env,
    TMPDIR: root,
    NODE_OPTIONS: `--require ${JSON.stringify(preload)}`,
    SNAPSHOT_CLEANUP_REPORT: report,
  };
  delete env.NODE_TEST_CONTEXT;

  const run = spawnSync(process.execPath, [
    "--test", "--test-name-pattern", "^P-2\\.4 ", snapshotSuite,
  ], { env, encoding: "utf8" });

  assert.ifError(run.error);
  assert.ok(fs.existsSync(report), `cleanup fault was not reached\n${run.stdout}\n${run.stderr}`);
  const { copy, leftover } = JSON.parse(fs.readFileSync(report, "utf8"));
  assert.equal(leftover, false, `the recorder left its snapshot copy at ${copy}`);
});
