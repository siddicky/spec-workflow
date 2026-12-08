import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("an execution error on a delta check names its capped baseline", async (t) => {
  const run = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
  const id = "a".repeat(32);
  const state = "/review-memory";
  const runDir = path.join(state, "orbstack", run);
  const dir = path.join(runDir, id);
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

  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (_file, args) => {
    if (args.includes("ps")) return { stdout: JSON.stringify([{ ID: "web-1", Service: "web", State: "running" }]), stderr: "" };
    if (args.includes("inspect")) return { stdout: "sha256:fixture", stderr: "" };
    const command = args.at(-1);
    assert.ok(command === "base" || command === "candidate");
    if (command === "candidate") {
      throw Object.assign(new Error("command failed"), { code: 127, stdout: "", stderr: "tool: command not found\n" });
    }
    const stdout = "src/base.ts(3,7): error TS2304: Cannot find name 'missing'.\n".repeat(200);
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
  const base = await store.probe(run, id, { ...definition, argv: ["tsc", "base"] }, 600);
  assert.equal(base.disposition, "baseline-captured");
  assert.equal(base.capped, true);
  const fields = { claim: "AC-1", base_commit: "b".repeat(40), sigs: base.sigs, capped: base.capped,
    truncated: base.truncated, environment: base.environment, comparator: 1 };
  const baseline = { ...fields, digest: baselineDigest(fields) };
  const check = (candidate) => store.check(run, { ...definition, deployment_id: id, claim: "AC-1",
    argv: ["tsc", candidate], lifecycle: true, strategy: "baseline-delta", baseline }, 600);

  assert.equal((await check("base")).reason, "signature list capped");
  const candidate = await check("candidate");
  const receipt = store.evidence(run, candidate.evidence_id);
  assert.equal(receipt.outcome, "blocked", receipt.reason);
  assert.equal(receipt.exit_code, 127);
  assert.match(receipt.reason, /signature list capped/);
});
