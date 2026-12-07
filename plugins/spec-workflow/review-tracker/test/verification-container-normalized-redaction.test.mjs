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
const definition = { service: "web", argv: ["tsc", "--noEmit"], expected: "AC-1: holds", observation: "typecheck" };

function mockDeployment(t, model, execute) {
  const files = new Map([
    [path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" })],
    [path.join(dir, "compose.json"), JSON.stringify(model)],
  ]);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : read(file, ...args));
  t.mock.method(fs, "mkdtempSync", () => "/review-memory/tmp");
  t.mock.method(fs, "chmodSync", () => {});
  t.mock.method(fs, "rmSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, contents) => files.set(file, contents));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });

  const realExec = childProcess.execFile;
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (_file, args) => {
    if (args.includes("ps")) return { stdout: '[{"ID":"web-1","Service":"web","State":"running"}]', stderr: "" };
    if (args.includes("inspect")) return { stdout: "sha256:fixture", stderr: "" };
    return execute(args);
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  });
}

test("stored signatures redact a configured value that normalization only partly rewrites", async (t) => {
  const value = "fixture-sensitive-part-7849";
  const stdout = `Error: retry ${value} seconds\n`;
  mockDeployment(t, { services: { web: { environment: { API_TOKEN: value } } } }, (args) => {
    if (args.includes("logs")) return { stdout, stderr: "" };
    throw Object.assign(new Error("command failed"), { code: 2, stdout, stderr: "" });
  });
  const { deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const status = await store.status(run, id, "web");
  assert.equal(status.logs.trim(), "Error: retry [redacted] seconds");
  const result = await store.check(run, { ...definition, deployment_id: id, claim: "AC-1", lifecycle: true }, 600);
  const receipt = store.evidence(run, result.evidence_id);
  assert.equal(receipt.observation_class, "recognized-failure");
  assert.deepEqual(receipt.failure_signatures, [status.logs.trim()]);
});
