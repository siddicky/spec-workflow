import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("different configured secret values do not unify delta signatures", async (t) => {
  const run = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
  const id = "a".repeat(32);
  const state = "/review-memory";
  const dir = path.join(state, "orbstack", run, id);
  const files = new Map([
    [path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" })],
    [path.join(dir, "compose.json"), JSON.stringify({
      services: { web: { environment: { API_TOKEN: "fixture-alpha", SERVICE_TOKEN: "fixture-bravo" } } },
    })],
  ]);
  t.mock.method(fs, "mkdtempSync", () => "/review-memory/tmp");
  t.mock.method(fs, "chmodSync", () => {});
  t.mock.method(fs, "rmSync", () => {});
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : read(file, ...args));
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
    const value = { base: "fixture-alpha", candidate: "fixture-bravo" }[args.at(-1)];
    assert.ok(value);
    const stdout = `src/env.ts(3,7): error TS2322: Invalid value '${value}'.\n`;
    throw Object.assign(new Error("command failed"), { code: 2, stdout, stderr: "" });
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  });

  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const definition = { service: "web", expected: "AC-1: holds", observation: "typecheck" };
  const base = await store.probe(run, id, { ...definition, argv: ["tsc", "base"] }, 600);
  assert.equal(base.disposition, "baseline-captured");
  const fields = { claim: "AC-1", base_commit: "b".repeat(40), sigs: base.sigs, capped: base.capped,
    truncated: base.truncated, environment: base.environment, comparator: 1 };
  const baseline = { ...fields, digest: baselineDigest(fields) };
  const check = (name) => store.check(run, { ...definition, deployment_id: id, claim: "AC-1",
    argv: ["tsc", name], lifecycle: true, strategy: "baseline-delta", baseline }, 600);

  assert.equal((await check("base")).outcome, "verified");
  const candidate = await check("candidate");
  const receipt = store.evidence(run, candidate.evidence_id);
  assert.equal(receipt.outcome, "blocked", receipt.reason);
  assert.equal(receipt.reason, "new failures: 1");
  assert.equal(receipt.new_signatures.length, 1);
  assert.doesNotMatch(JSON.stringify(receipt), /fixture-alpha|fixture-bravo/);
});
