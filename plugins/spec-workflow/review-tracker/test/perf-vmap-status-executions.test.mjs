// `verify-map status` scans the execution records once for all features and reports the last_execution the per-feature scan did.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { verifyMap } from "../bin/verify-map.mjs";
import { makeMapRepo } from "./helpers/verification-map-fixture.mjs";
import { executionPath, mapStateDir, readCleanup, readExecution } from "../server/verification-map.mjs";
import { tmpRoot } from "./helpers/realign.mjs";

const root = tmpRoot("vmap-status-exec-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const id = (n) => `i-${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

// the per-feature scan this replaces
function oldLast(stateDir, repo, featureId) {
  const dir = path.join(mapStateDir(stateDir, repo), "executions");
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  let last = null;
  for (const name of names) {
    const m = /^(i-[0-9a-f-]{36})\.json$/.exec(name);
    if (!m) continue;
    const record = readExecution(stateDir, repo, m[1]);
    if (!record || record.feature_id !== featureId || record.control_of !== null) continue;
    if (!last || String(record.started_at) > String(last.started_at)) last = record;
  }
  if (!last) return null;
  const cleanup = readCleanup(stateDir, repo, last.execution_id);
  return {
    execution_id: last.execution_id,
    status: last.status === "running" && cleanup ? "interrupted" : last.status,
    classification: last.classification,
    revision: last.revision,
    started_at: last.started_at,
    finished_at: last.finished_at,
    control_execution_id: last.control_execution_id,
    cleanup: cleanup ? { ok: cleanup.ok, residual: cleanup.residual.length } : null,
  };
}

test("status reads every execution record once and keeps each feature's latest, tie-break, control and cleanup rules", async (t) => {
  const h = makeMapRepo(root, "r", {
    manifest: (m) => {
      const base = m.features[0];
      m.features = ["f-a", "f-b", "f-c", "f-d"].map((fid) => ({ ...structuredClone(base), id: fid, procedure_doc: base.procedure_doc }));
      return m;
    },
  });
  const rec = (n, feature, started_at, extra = {}) => ({ execution_id: id(n), feature_id: feature, control_of: null, status: "finished", classification: "pass", revision: "abc", started_at, finished_at: started_at, control_execution_id: null, ...extra });
  const records = [
    rec(1, "f-a", "2026-01-01T00:00:00Z"),
    rec(2, "f-a", "2026-01-03T00:00:00Z", { status: "running", finished_at: null, classification: null }),
    rec(3, "f-a", "2026-01-05T00:00:00Z", { control_of: id(2) }), // a control run is never the last
    rec(4, "f-b", "2026-01-02T00:00:00Z"),
    rec(5, "f-b", "2026-01-02T00:00:00Z", { classification: "product_defect" }), // a tie: the first one read stays
    rec(6, "f-c", "2026-01-02T00:00:00Z", { control_of: id(1) }), // only a control: no last execution
    rec(7, "other", "2026-01-09T00:00:00Z"),
  ];
  const dir = path.join(mapStateDir(h.stateDir, h.repo), "executions");
  fs.mkdirSync(dir, { recursive: true });
  for (const r of records) fs.writeFileSync(path.join(dir, `${r.execution_id}.json`), JSON.stringify(r));
  fs.writeFileSync(path.join(dir, `${id(8)}.json`), "not json");
  fs.writeFileSync(path.join(dir, "notes.txt"), "x");
  // f-a's winner (2) is `running` and cleaned up: reported interrupted
  fs.writeFileSync(path.join(dir, `${id(2)}.cleanup.json`), JSON.stringify({ ok: true, residual: ["x", "y"] }));

  const reads = [];
  const real = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...rest) => {
    if (typeof file === "string" && file.startsWith(dir)) reads.push(path.basename(file));
    return real.call(fs, file, ...rest);
  });
  let stdout = "";
  const code = await verifyMap({ argv: ["status", h.repo], stdout: { write: (s) => { stdout += s; } }, stderr: { write() {} }, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: h.stateDir } });
  t.mock.restoreAll();
  assert.ok(code === 0 || code === 1);
  const features = JSON.parse(stdout).features;
  assert.deepEqual(features.map((f) => f.id), ["f-a", "f-b", "f-c", "f-d"]);
  for (const f of features) assert.deepEqual(f.last_execution, oldLast(h.stateDir, h.repo, f.id), f.id);
  assert.equal(features[0].last_execution.status, "interrupted");
  assert.deepEqual(features[0].last_execution.cleanup, { ok: true, residual: 2 });
  assert.equal(features[1].last_execution.classification, readExecution(h.stateDir, h.repo, id(4)).classification);
  assert.equal(features[2].last_execution, null);
  assert.equal(features[3].last_execution, null);

  const perRecord = reads.filter((n) => /^i-[0-9a-f-]{36}\.json$/.test(n));
  assert.equal(perRecord.length, 8, perRecord.join(","));
  assert.equal(reads.filter((n) => n.endsWith(".cleanup.json")).length, 2, reads.join(","));
});
