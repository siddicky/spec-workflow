import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const state = "/review-memory";
const run = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
const definition = {
  service: "web", argv: ["tsc", "--noEmit"], expected: "AC-1: holds", observation: "typecheck",
};

function fixture(t, deployments, env, output) {
  const files = new Map();
  for (const [id, sha] of deployments) {
    const dir = path.join(state, "orbstack", run, id);
    files.set(path.join(dir, "deployment.json"), JSON.stringify({
      status: "ready", project: id, source: { heads: { ".": sha } },
    }));
    files.set(path.join(dir, "compose.json"), JSON.stringify({ services: { web: { environment: env } } }));
  }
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

  const original = childProcess.execFile;
  const exec = () => {};
  exec[promisify.custom] = async (_file, args) => {
    if (args.includes("ps")) return { stdout: '[{"ID":"web-1","Service":"web","State":"running"}]', stderr: "" };
    if (args.includes("inspect")) return { stdout: "sha256:fixture", stderr: "" };
    assert.ok(args.includes("exec"));
    throw Object.assign(new Error("command failed"), {
      code: 2, stdout: output(args[args.indexOf("-p") + 1]), stderr: "",
    });
  };
  childProcess.execFile = exec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  });
}

test("masking another failure does not erase a URL diagnostic from the delta receipt", async (t) => {
  const baseId = "1".repeat(32);
  const candidateId = "2".repeat(32);
  const baseSha = "a".repeat(40);
  const url = "postgres://u:pw@db:5432/app";
  const value = "fixture-error-key";
  const known = "Error: typecheck failed";
  fixture(t, [[baseId, baseSha], [candidateId, "b".repeat(40)]],
    { DATABASE_URL: url, API_TOKEN: value },
    (project) => project === baseId ? known + "\n" :
      known + "\nError: connect failed " + url + "\n" + value + " is unavailable\n");

  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const store = deploymentStore(state);
  const base = await store.probe(run, baseId, definition, 600);
  assert.equal(base.disposition, "baseline-captured");
  const fields = { claim: "AC-1", base_commit: baseSha, sigs: base.sigs, capped: base.capped,
    truncated: base.truncated, environment: base.environment, comparator: 1 };
  const checked = await store.check(run, {
    ...definition, deployment_id: candidateId, claim: "AC-1", lifecycle: true, strategy: "baseline-delta",
    baseline: { ...fields, digest: baselineDigest(fields) },
  }, 600);
  const receipt = store.evidence(run, checked.evidence_id);
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.reason, "new failures: 2");
  const shown = ["Error: connect failed [redacted]", "[redacted] is unavailable"];
  assert.deepEqual([...receipt.new_signatures].sort(), shown);
  assert.deepEqual([...receipt.failure_signatures].sort(), [shown[0], known, shown[1]]);
});
