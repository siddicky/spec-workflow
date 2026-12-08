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

// The module binds the execFile it sees at first import, so every test's fake dispatches through `current`.
let current;
function mockDeployment(t, environment, execute) {
  current = execute;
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
    return current(args, options);
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  });
}

const failing = (stdout) => { throw Object.assign(new Error("command failed"), { code: 2, stdout, stderr: "" }); };
const known = "src/a.ts(1,1): error TS2590: Expression produces a union type that is too complex to represent.";

async function deltaCheck(t, recheck) {
  let hashes = 0;
  mockDeployment(t, {}, (args) => {
    if (!args.includes("sha256sum")) return failing(known + "\n");
    hashes++;
    return recheck(hashes);
  });
  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const definition = { service: "web", expected: "AC-1: holds", observation: "typecheck" };
  const probe = await store.probe(run, id, { ...definition, argv: ["tsc", "-p", "."] }, 600);
  assert.equal(probe.disposition, "baseline-captured");
  hashes = 0;
  const fields = { claim: "AC-1", base_commit: "b".repeat(40), sigs: probe.sigs, capped: probe.capped,
    truncated: probe.truncated, environment: probe.environment, comparator: 1 };
  const result = await store.check(run, { ...definition, deployment_id: id, claim: "AC-1", argv: ["tsc", "-p", "."],
    artifact_path: "report.txt", lifecycle: true, strategy: "baseline-delta",
    baseline: { ...fields, digest: baselineDigest(fields) } }, 600);
  return { receipt: store.evidence(run, result.evidence_id), hashes };
}

const hash = `${"a".repeat(64)}  report.txt\n`;

test("a pre-existing-only delta failure is blocked when the final artifact hash fails", async (t) => {
  const { receipt, hashes } = await deltaCheck(t, (n) => n === 1 ? { stdout: hash, stderr: "" } : failing(""));
  assert.equal(hashes, 2);
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.reason, "artifact hash recheck failed");
  assert.equal(receipt.artifact_sha256, undefined);
});

test("a pre-existing-only delta failure with an unchanged artifact stays verified", async (t) => {
  const { receipt, hashes } = await deltaCheck(t, () => ({ stdout: hash, stderr: "" }));
  assert.equal(hashes, 2);
  assert.equal(receipt.outcome, "verified");
  assert.equal(receipt.reason, "pre-existing failures only");
});
