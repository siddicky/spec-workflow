import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { promisify } from "node:util";

test("P-2.1 identical preflight reruns preserve credit for a fully redacted failure", async (t) => {
  const stateDir = path.join(os.tmpdir(), "review-repeated-preflight-fixture");
  const files = new Map();
  const base = "a".repeat(40);
  const deployment = "c".repeat(32);
  const preflight1 = "i-11111111-1111-4111-8111-111111111111";
  const preflight2 = "i-22222222-2222-4222-8222-222222222222";
  const build = "i-33333333-3333-4333-8333-333333333333";
  const control = "i-44444444-4444-4444-8444-444444444444";
  const output = "Error: credential rejected for fixture-coral-42\n";
  const def = { claim: "AC-1", service: "web", argv: ["sh", "-c", "check-login"], expected: "Login passed", observation: "login check" };

  for (const run of [preflight1, preflight2, build, control]) {
    const dir = path.join(stateDir, "orbstack", run, deployment);
    const info = { status: "ready", project: "fixture", target: [build, control].includes(run) ? "merge:1" : "preflight",
      source: { heads: { ".": base } }, environment_sha256: "b".repeat(64) };
    files.set(path.join(dir, "deployment.json"), JSON.stringify(info));
    files.set(path.join(dir, "compose.json"), JSON.stringify({ services: { web: { environment: { API_TOKEN: "fixture-coral-42" } } } }));
  }

  const originalRead = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    if (files.has(name)) return files.get(name);
    if (typeof name === "string" && name.startsWith(stateDir)) throw Object.assign(new Error("fixture file missing"), { code: "ENOENT" });
    return originalRead(name, ...args);
  });
  t.mock.method(fs, "writeFileSync", (name, data) => { files.set(name, String(data)); });
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });
  t.mock.method(fs, "readdirSync", () => [preflight1, preflight2, build, control]);
  t.mock.method(fs, "mkdtempSync", () => path.join(stateDir, "observation"));
  t.mock.method(fs, "chmodSync", () => {});
  t.mock.method(fs, "rmSync", () => {});
  const originalExec = childProcess.execFile;
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (program, args) => {
    assert.equal(program, "docker");
    if (args.includes("ps")) return { stdout: JSON.stringify([{ ID: "fixture", Service: "web", State: "running" }]), stderr: "" };
    if (args.includes("inspect")) return { stdout: "fixture-image", stderr: "" };
    assert.ok(args.includes("exec") && args.includes("check-login"), JSON.stringify(args));
    throw Object.assign(new Error("verification failed"), { code: 2, stdout: output, stderr: "" });
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = originalExec;
    syncBuiltinESMExports();
  });

  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(stateDir);
  const capture = async (run) => {
    const result = await store.probe(run, deployment, def, 600);
    assert.equal(result.disposition, "baseline-captured");
    assert.deepEqual(result.sigs, ["[redacted line]"]);
    return result;
  };
  const check = (run, probe) => {
    const fields = { claim: def.claim, base_commit: base, sigs: probe.sigs, capped: probe.capped,
      truncated: probe.truncated, environment: probe.environment, comparator: probe.comparator };
    return store.check(run, { ...def, deployment_id: deployment, lifecycle: true, strategy: "baseline-delta",
      baseline: { ...fields, digest: baselineDigest(fields) } }, 600);
  };

  const first = await capture(preflight1);
  const before = await check(control, first);
  assert.equal(before.outcome, "verified", before.reason);
  assert.deepEqual(before.new_signatures, []);

  const latest = await capture(preflight2);
  const receipt = await check(build, latest);
  assert.equal(receipt.outcome, "verified", receipt.reason);
  assert.deepEqual(receipt.new_signatures, []);
});
