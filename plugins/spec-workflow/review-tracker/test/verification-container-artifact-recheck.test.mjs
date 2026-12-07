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
  t.mock.method(fs, "writeFileSync", (file, contents) => files.set(file, contents));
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

test("baseline delta cannot verify a check when the final artifact hash fails", async (t) => {
  let hashes = 0;
  mockDeployment(t, {}, (args) => {
    if (!args.includes("sha256sum")) return { stdout: "AC-1: holds\n", stderr: "" };
    hashes++;
    if (hashes === 1) return { stdout: `${"a".repeat(64)}  report.txt\n`, stderr: "" };
    throw Object.assign(new Error("artifact missing"), { code: 1, stdout: "", stderr: "report.txt: No such file\n" });
  });
  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const fields = { claim: "AC-1", base_commit: "b".repeat(40), sigs: [], capped: false,
    truncated: false, environment: null, comparator: 1 };
  const result = await store.check(run, {
    deployment_id: id, claim: "AC-1", service: "web", argv: ["node", "check.mjs"],
    expected: "AC-1: holds", observation: "assertion reached", artifact_path: "report.txt",
    lifecycle: true, strategy: "baseline-delta", baseline: { ...fields, digest: baselineDigest(fields) },
  }, 600);
  const receipt = store.evidence(run, result.evidence_id);
  assert.equal(hashes, 2);
  assert.equal(receipt.outcome, "blocked");
});
