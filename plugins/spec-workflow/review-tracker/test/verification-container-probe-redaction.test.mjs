import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("returned probe signatures use the same line redaction as deployment logs", async (t) => {
  const run = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
  const id = "a".repeat(32);
  const state = "/review-memory";
  const dir = path.join(state, "orbstack", run, id);
  const files = new Map([
    [path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" })],
    [path.join(dir, "compose.json"), "{}"],
  ]);
  t.mock.method(fs, "mkdtempSync", () => "/review-memory/tmp");
  t.mock.method(fs, "chmodSync", () => {});
  t.mock.method(fs, "rmSync", () => {});
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : read(file, ...args));
  t.mock.method(fs, "writeFileSync", (file, contents) => files.set(file, contents));

  const realExec = childProcess.execFile;
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (_file, args) => {
    if (args.includes("ps")) return { stdout: '[{"ID":"web-1","Service":"web","State":"running"}]', stderr: "" };
    assert.equal(args.at(-1), "base");
    const stdout = "src/env.ts(3,7): error TS2322: Invalid value 'passwordField'.\n";
    throw Object.assign(new Error("command failed"), { code: 2, stdout, stderr: "" });
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  });

  const { deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const base = await store.probe(run, id, {
    service: "web", argv: ["tsc", "base"], expected: "AC-1: holds", observation: "typecheck",
  }, 600);
  assert.equal(base.disposition, "baseline-captured");
  assert.deepEqual(base.sigs, ["[redacted line]"]);
});
