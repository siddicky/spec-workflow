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

test("a persisted baseline keeps the same delta verdict in a fresh deployment store", async (t) => {
  const value = "fixture-hidden-value";
  mockDeployment(t, { services: { web: { environment: { API_TOKEN: value } } } }, (args) => {
    const reportedValue = args.at(-1) === "different" ? "[redacted]" : value;
    const stdout = `Error: invalid field ${reportedValue}\n`;
    throw Object.assign(new Error("command failed"), { code: 2, stdout, stderr: "" });
  });
  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const captureStore = deploymentStore(state);
  const base = await captureStore.probe(run, id, definition, 600);
  assert.equal(base.disposition, "baseline-captured");
  assert.deepEqual(base.sigs, ["Error: invalid field [redacted]"]);
  const fields = {
    claim: "AC-1", base_commit: "b".repeat(40), sigs: base.sigs, capped: base.capped,
    truncated: base.truncated, environment: base.environment, comparator: 1,
  };
  const baseline = JSON.parse(JSON.stringify({ ...fields, digest: baselineDigest(fields) }));
  const check = async (store, variant) => {
    const result = await store.check(run, {
      ...definition, argv: ["tsc", variant], deployment_id: id,
      claim: "AC-1", lifecycle: true, strategy: "baseline-delta", baseline,
    }, 600);
    return store.evidence(run, result.evidence_id);
  };
  assert.equal((await check(captureStore, "same")).outcome, "verified");
  assert.equal((await check(captureStore, "different")).outcome, "blocked");

  const integrationStore = deploymentStore(state);
  await t.test("the same failure gets pre-existing credit", async () => {
    const receipt = await check(integrationStore, "same");
    assert.equal(receipt.outcome, "verified", receipt.reason);
    assert.equal(receipt.reason, "pre-existing failures only");
    assert.deepEqual(receipt.new_signatures, []);
  });
  await t.test("a literal redaction marker is a distinct new failure", async () => {
    const receipt = await check(integrationStore, "different");
    assert.equal(receipt.outcome, "blocked", receipt.reason);
    assert.equal(receipt.reason, "new failures: 1");
    assert.deepEqual(receipt.new_signatures, ["Error: invalid field [redacted]"]);
  });
});
