import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

// A baseline's stored signatures are redacted; the raw ones behind them are remembered only for the run that probed
// them. A check in another run whose baseline redacts alike must not be judged against the first run's raw failures.
test("a redacted baseline from one run is not credited through another run's probe", async (t) => {
  const runA = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
  const runB = "i-3c0e7a2b-41de-4425-a399-075f93b6c751";
  const id = "a".repeat(32);
  const state = "/review-memory";
  const files = new Map();
  for (const run of [runA, runB]) {
    const dir = path.join(state, "orbstack", run, id);
    files.set(path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" }));
    files.set(path.join(dir, "compose.json"), "{}");
  }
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

  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (_file, args) => {
    if (args.includes("ps")) return { stdout: JSON.stringify([{ ID: "web-1", Service: "web", State: "running" }]), stderr: "" };
    if (args.includes("inspect")) return { stdout: "sha256:fixture", stderr: "" };
    assert.equal(args.at(-1), "base");
    const stdout = "src/base.ts(3,7): error TS2304: Cannot find name 'passwordField'.\n";
    throw Object.assign(new Error("command failed"), { code: 2, stdout, stderr: "" });
  };
  const realExec = childProcess.execFile;
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = realExec;
    syncBuiltinESMExports();
  });

  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const definition = { service: "web", expected: "AC-1: holds", observation: "typecheck" };
  const base = await store.probe(runA, id, { ...definition, argv: ["tsc", "base"] }, 600);
  assert.equal(base.disposition, "baseline-captured");
  assert.deepEqual(base.sigs, ["[redacted line]"]);
  const fields = { claim: "AC-1", base_commit: "b".repeat(40), sigs: base.sigs, capped: base.capped,
    truncated: base.truncated, environment: base.environment, comparator: 1 };
  const baseline = { ...fields, digest: baselineDigest(fields) };
  const check = (run) => store.check(run, { ...definition, deployment_id: id, claim: "AC-1",
    argv: ["tsc", "base"], lifecycle: true, strategy: "baseline-delta", baseline }, 600);

  assert.equal((await check(runA)).outcome, "verified");
  const other = await check(runB);
  assert.equal(other.outcome, "blocked", other.reason);
  assert.equal(other.reason, "new failures: 1");
  assert.deepEqual(other.new_signatures, ["[redacted line]"]);
});
