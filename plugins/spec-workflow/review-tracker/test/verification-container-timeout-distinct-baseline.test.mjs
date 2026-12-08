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

test("timeout-distinct captures of the same command give each claim its own baseline credit", async (t) => {
  const alpha = "fixture-alpha";
  const bravo = "fixture-bravo";
  let firstResult = alpha;
  mockDeployment(t, { API_TOKEN: alpha, SERVICE_TOKEN: bravo }, (_args, { timeout }) => {
    assert.ok(timeout === 30_000 || timeout === 60_000);
    return `Error: invalid field ${timeout === 30_000 ? firstResult : bravo}`;
  });
  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const definition = { service: "web", argv: ["tsc", "--noEmit"], expected: "AC-1: holds", observation: "typecheck" };
  const store = deploymentStore(state);
  const capture = async (claim, timeout_sec) => {
    const probe = await store.probe(run, id, { ...definition, timeout_sec }, 600);
    assert.equal(probe.disposition, "baseline-captured");
    assert.deepEqual(probe.sigs, ["Error: invalid field [redacted]"]);
    const fields = { claim, base_commit: "b".repeat(40), sigs: probe.sigs, capped: probe.capped,
      truncated: probe.truncated, environment: probe.environment, comparator: 1 };
    return { ...fields, digest: baselineDigest(fields) };
  };
  const a = await capture("AC-1", 30);
  const b = await capture("AC-2", 60);
  const reloaded = deploymentStore(state);
  const replay = (baseline, timeout_sec) => reloaded.check(run, {
    ...definition, deployment_id: id, claim: baseline.claim, timeout_sec,
    lifecycle: true, strategy: "baseline-delta", baseline,
  }, 600);

  const unchangedA = await replay(a, 30);
  const unchangedB = await replay(b, 60);
  firstResult = bravo;
  const changedA = await replay(a, 30);
  assert.deepEqual(
    [unchangedA.outcome, unchangedB.outcome, changedA.outcome],
    ["verified", "verified", "blocked"],
  );
});
