import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
const id = "a".repeat(32);
const state = "/review-memory";
const dir = path.join(state, "orbstack", run, id);

function mockDeployment(t, environment, execute) {
  const files = new Map([
    [path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" })],
    [path.join(dir, "compose.json"), JSON.stringify({ services: { web: { environment } } })],
  ]);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : read(file, ...args));
  t.mock.method(fs, "mkdtempSync", () => path.join(state, "tmp"));
  t.mock.method(fs, "chmodSync", () => {});
  t.mock.method(fs, "rmSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, contents) => {
    if (file === path.join(state, "tmp", "output.log")) {
      throw Object.assign(new Error("temporary filesystem full"), { code: "ENOSPC" });
    }
    files.set(file, contents);
  });
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });

  const realExec = childProcess.execFile;
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (_file, args, options) => {
    if (args.includes("ps")) return { stdout: '[{"ID":"web-1","Service":"web","State":"running"}]', stderr: "" };
    if (args.includes("inspect")) return { stdout: "sha256:fixture", stderr: "" };
    assert.ok(args.includes("exec"));
    return execute(args, options);
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  });
}

test("a failed log write preserves a legacy check's successful exit and receipt", async (t) => {
  mockDeployment(t, {}, () => ({ stdout: "AC-1: holds\n", stderr: "" }));
  const { deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const result = await store.check(run, {
    deployment_id: id, claim: "AC-1", service: "web", argv: ["node", "check.mjs"],
    expected: "AC-1: holds", observation: "assertion reached",
  }, 600);
  const receipt = store.evidence(run, result.evidence_id);
  assert.deepEqual([receipt.outcome, receipt.exit_code, receipt.reason], ["verified", 0, undefined]);
});
