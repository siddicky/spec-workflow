import { test } from "node:test";
import assert from "node:assert/strict";
import child from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

const file = "tests/repro.py";
const sha = "a".repeat(64);
const deployment = "b".repeat(32);
const run = "i-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const cases = [
  ["GNU cat reports the report absent", (report) => Object.assign(new Error("cat failed"),
    { code: 1, killed: false, stderr: `cat: ${report}: No such file or directory\n` }), "test_shape"],
  ["BusyBox cat reports the report absent", (report) => Object.assign(new Error("cat failed"),
    { code: 1, killed: false, stderr: `cat: can't open '${report}': No such file or directory\n` }), "test_shape"],
  ["the report read times out", () => Object.assign(new Error("cat timed out"),
    { code: null, killed: true, signal: "SIGKILL", stderr: "" }), "infra"],
  ["cat reports a different file absent", () => Object.assign(new Error("cat failed"),
    { code: 1, killed: false, stderr: "cat: /tmp/other/report.tap: No such file or directory\n" }), "infra"],
];

let readFailure;
const originalExec = child.execFile;
function execFile() {}
execFile[promisify.custom] = async (_bin, args) => {
  if (args.includes("ps")) return { stdout: '[{"Service":"web","State":"running"}]' };
  if (args.includes("sha256sum")) return { stdout: sha + "\n" };
  const cat = args.indexOf("cat");
  if (cat >= 0) throw readFailure(args[cat + 2]);
  if (args.includes("sh")) throw Object.assign(new Error("pytest exited 5"), { code: 5, stdout: "no tests ran\n" });
  return { stdout: "" };
};
child.execFile = execFile;
syncBuiltinESMExports();
const { deploymentStore } = await import("../server/orbstack.mjs");
child.execFile = originalExec;
syncBuiltinESMExports();

for (const [name, failure, kind] of cases) {
  test(`P-7.2 pytest exit 5 when ${name} persists ${kind}`, async (t) => {
    readFailure = failure;
    const receipts = new Map();
    t.mock.method(fs, "readFileSync", (target) => {
      if (target.endsWith("deployment.json")) return JSON.stringify({
        project: "fixture", status: "ready", deployment_id: deployment,
        environment_sha256: sha, overlay: { [file]: sha },
      });
      if (target.endsWith("compose.json")) return "{}";
      return Buffer.from(receipts.get(target));
    });
    t.mock.method(fs, "mkdirSync", () => {});
    t.mock.method(fs, "writeFileSync", (target, bytes) => receipts.set(target, bytes));
    t.mock.method(fs, "renameSync", (from, to) => { receipts.set(to, receipts.get(from)); receipts.delete(from); });
    const store = deploymentStore("/unused");
    const { receipt } = await store.runRepro(run, {
      deployment_id: deployment, monotonic_gate: true, cmd: "pytest tests/repro.py",
      oracle: { path: file, sha256: sha }, service: "web", phase: "validate", task: "T-3", id: "R-1",
    });
    const saved = JSON.parse(store.evidenceBytes(run, receipt.evidence_id));
    assert.equal(saved.repro.class, "unresolved");
    assert.equal(saved.repro.unresolved_kind, kind);
  });
}
