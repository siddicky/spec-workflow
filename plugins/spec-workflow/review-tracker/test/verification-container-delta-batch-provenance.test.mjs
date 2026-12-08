import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("a later check does not claim to reuse a failed execution", async (t) => {
  const run = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
  const id = "a".repeat(32);
  const state = "/review-memory";
  const dir = path.join(state, "orbstack", run, id);
  const files = new Map([
    [path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" })],
    [path.join(dir, "compose.json"), "{}"],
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
    assert.ok(["base", "candidate"].includes(args.at(-1)));
    const stdout = "src/env.ts(3,7): error TS2322: Invalid value 'example'.\n";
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
  const batch = new Map();
  const ordinary = { ...definition, deployment_id: id, claim: "AC-1", argv: ["tsc", "candidate"],
    reuse: "deterministic", level: "unit" };

  const verified = await store.check(run, {
    ...ordinary, lifecycle: true, strategy: "baseline-delta", baseline,
  }, 600, batch);
  assert.equal(verified.outcome, "verified");
  const plain = await store.check(run, ordinary, 600, batch);
  assert.equal(plain.outcome, "blocked");
  assert.equal(plain.exit_code, 2, plain.reason);
  assert.equal(plain.reason, "check failed (exit 2)");
  assert.equal(Object.hasOwn(plain, "reused_from"), false);
});
