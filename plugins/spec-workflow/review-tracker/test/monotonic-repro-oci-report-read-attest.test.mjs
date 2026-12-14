import { test } from "node:test";
import assert from "node:assert/strict";
import child from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

test("P-7.2 refuses an OCI report-read failure even when it mentions ENOENT", async (t) => {
  const file = "tests/repro.py";
  const sha = "a".repeat(64);
  const deployment = "b".repeat(32);
  const failure = "OCI runtime exec failed: exec /usr/bin/cat: no such file or directory";
  const run = "i-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const receipts = new Map();
  const originalExec = child.execFile;

  t.after(() => {
    t.mock.restoreAll();
    child.execFile = originalExec;
    syncBuiltinESMExports();
  });

  function execFile() {}
  execFile[promisify.custom] = async (_bin, args) => {
    if (args.includes("ps")) return { stdout: '[{"Service":"web","State":"running"}]' };
    if (args.includes("sha256sum")) return { stdout: sha + "\n" };
    if (args.includes("cat")) {
      throw Object.assign(new Error(failure), { code: 127, stderr: failure, killed: false });
    }
    if (args.includes("sh")) {
      throw Object.assign(new Error("pytest exited 5"), { code: 5, stdout: "no tests ran\n" });
    }
    return { stdout: "" };
  };
  child.execFile = execFile;
  syncBuiltinESMExports();

  const { deploymentStore } = await import("../server/orbstack.mjs");
  t.mock.method(fs, "readFileSync", (name) => {
    if (name.endsWith("deployment.json")) return JSON.stringify({
      project: "fixture", status: "ready", deployment_id: deployment,
      environment_sha256: sha, overlay: { [file]: sha },
    });
    if (name.endsWith("compose.json")) return "{}";
    return Buffer.from(receipts.get(name));
  });
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", (name, bytes) => receipts.set(name, bytes));
  t.mock.method(fs, "renameSync", (from, to) => {
    receipts.set(to, receipts.get(from));
    receipts.delete(from);
  });

  const store = deploymentStore("/unused");
  const { receipt } = await store.runRepro(run, {
    deployment_id: deployment,
    monotonic_gate: true,
    cmd: "pytest tests/repro.py",
    oracle: { path: file, sha256: sha },
    service: "web",
    phase: "validate",
    task: "T-3",
    id: "R-1",
  });
  const saved = JSON.parse(store.evidenceBytes(run, receipt.evidence_id));
  assert.equal(saved.repro.class, "unresolved");
  assert.equal(saved.repro.unresolved_kind, "infra");
});
