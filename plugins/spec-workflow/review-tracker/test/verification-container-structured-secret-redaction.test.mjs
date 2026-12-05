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
const definition = { service: "web", expected: "AC-1: holds", observation: "fixture" };

function mockDeployment(t, environment, execute) {
  const dir = path.join(state, "orbstack", run, id);
  const files = new Map([
    [path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" })],
    [path.join(dir, "compose.json"), JSON.stringify({ services: { web: { environment } } })],
  ]);
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : readFile(file, ...args));
  t.mock.method(fs, "mkdtempSync", () => path.join(state, "tmp"));
  t.mock.method(fs, "chmodSync", () => {});
  t.mock.method(fs, "rmSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, contents) => files.set(file, contents));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });

  const execFile = childProcess.execFile;
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (_file, args) => {
    if (args.includes("ps")) return { stdout: '[{"ID":"web-1","Service":"web","State":"running"}]', stderr: "" };
    if (args.includes("inspect")) return { stdout: "sha256:fixture", stderr: "" };
    assert.ok(args.includes("exec"));
    return execute(args.at(-1));
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = execFile;
    syncBuiltinESMExports();
  });
}

test("structured test output redacts a whole configured value after JSON decoding", async (t) => {
  const value = 'fixture"sensitive-7849';
  const report = { testResults: [{ assertionResults: [{
    status: "failed", fullName: "retry limit", failureMessages: [`Error: retry ${value} seconds`],
  }] }] };
  mockDeployment(t, { API_TOKEN: value }, () => {
    throw Object.assign(new Error("command failed"), { code: 1, stdout: JSON.stringify(report), stderr: "" });
  });

  const { deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const result = await store.check(run, {
    ...definition, deployment_id: id, claim: "AC-1", argv: ["jest", "--json"], lifecycle: true,
  }, 600);
  const receipt = store.evidence(run, result.evidence_id);
  assert.equal(receipt.observation_class, "recognized-failure");
  assert.deepEqual(receipt.failure_signatures, ["test:retry limit:Error: retry [redacted] seconds"]);
});
