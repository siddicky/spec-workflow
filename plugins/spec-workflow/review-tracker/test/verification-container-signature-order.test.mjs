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
    const stdout = execute(args, options) + "\n";
    throw Object.assign(new Error("command failed"), { code: 2, stdout, stderr: "" });
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  });
}

test("the receipt names the new failure when masking reverses signature order", async (t) => {
  const value = "zulu-fixture-value";
  const known = "Error: middle diagnostic";
  mockDeployment(t, { API_TOKEN: value },
    (args) => args.at(-1) === "base" ? known : `${known}\nError: ${value} new diagnostic`);
  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const definition = { service: "web", expected: "AC-1: holds", observation: "typecheck" };
  const probe = await store.probe(run, id, { ...definition, argv: ["tsc", "base"] }, 600);
  assert.equal(probe.disposition, "baseline-captured");
  const fields = { claim: "AC-1", base_commit: "b".repeat(40), sigs: probe.sigs, capped: probe.capped,
    truncated: probe.truncated, environment: probe.environment, comparator: 1 };
  const result = await store.check(run, { ...definition, claim: fields.claim, deployment_id: id,
    argv: ["tsc", "candidate"], lifecycle: true, strategy: "baseline-delta",
    baseline: { ...fields, digest: baselineDigest(fields) },
  }, 600);
  const receipt = store.evidence(run, result.evidence_id);
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.reason, "new failures: 1");
  assert.deepEqual([...receipt.failure_signatures].sort(), ["Error: [redacted] new diagnostic", known]);
  assert.deepEqual(receipt.new_signatures, ["Error: [redacted] new diagnostic"]);
});
