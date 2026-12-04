import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("stop_deployment refuses a deployment owned by an incompatible run", async (t) => {
  const stateDir = path.join(process.cwd(), `format-deployment-${process.pid}`);
  const run = "r-00000000-0000-0000-0000-000000000001";
  const deployment = "a".repeat(32);
  const dir = path.join(stateDir, "orbstack", run, deployment);
  const tracker = path.join(stateDir, "review-run", "tracker.json");
  const metadata = path.join(dir, "deployment.json");
  const source = path.join(dir, "source");
  const before = JSON.stringify({ status: "ready", deployment_id: deployment, run_id: run });
  const files = new Map([
    [path.join(stateDir, "runs-index.json"), JSON.stringify({ [run]: { state_path: tracker, status: "open" } })],
    [tracker, JSON.stringify({ run_id: run, status: "open", tracker_format: 2, server_version: "2.0.0" })],
    [metadata, before],
    [source, "source snapshot"],
  ]);
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const read = fs.readFileSync;
  const exists = fs.existsSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : read(file, ...args));
  t.mock.method(fs, "existsSync", (file) => files.has(file) || exists(file));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, bytes) => files.set(file, bytes));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });
  t.mock.method(fs, "rmSync", (file) => files.delete(file));

  const { tools } = await import("../server/review-tracker.mjs");
  const result = await tools.stop_deployment.run({ run_id: run, deployment_id: deployment })
    .then((value) => ({ value }), (error) => ({ error }));
  assert.equal(files.get(metadata), before, "refusal must leave the run's deployment state intact");
  assert.equal(files.get(source), "source snapshot");
  assert.match(result.error?.message ?? "", /go back to the plugin version that created this run/);
});
