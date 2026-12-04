// Gate finding F-023: an evaluation bound to an older build must not be accepted when the newest build's snapshot cannot be read.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { blindEpisodeV2 } from "../bin/study-packet.mjs";
import { analyzeStudyV2 } from "../bin/study-analyze.mjs";

const study = {
  assigned_at: "2026-01-02T00:00:00Z", roster_sha256: "roster",
  protocol: { study_id: "pilot", evaluation_protocol: "protocol", evaluation_window_days: 2, arms: [{ arm_id: "arm-a" }] },
  episodes: [{ episode_id: "episode", arm_id: "arm-a", evaluator_id: "judge-1" }],
};

function build(t) {
  const archive = fs.mkdtempSync(path.join(os.tmpdir(), "stale-build-"));
  t.after(() => fs.rmSync(archive, { recursive: true, force: true }));
  const root = path.join(archive, "pilot", "episode");
  const write = (rel, value) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof value === "string" ? value : JSON.stringify(value)); return f; };
  write("manifest.json", { study_id: "pilot", episode_id: "episode", roster_sha256: "roster", evaluation_protocol: "protocol" });
  const run = (id, created_at, closed_at) => ({ artifacts: [], code: [], state: { run_id: id, kind: "implement", status: "closed", outcome: "complete", created_at, closed_at, revision: 1 } });
  write("runs/old/1.json", run("old", "2026-01-01T00:00:00.000Z", "2026-01-01T01:00:00.000Z"));
  const newest = run("new", "2026-01-02T00:00:00.000Z", "2026-01-02T01:00:00.000Z");
  const evaluate = (id, over = {}) => {
    const packet = blindEpisodeV2(root, study);
    write(`observations/${id}.json`, { id, kind: "evaluation", source: "external", recorded_at: "2026-01-02T00:01:00Z", data: {
      schema_version: 2, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol, protocol_sha256: packet.protocol_sha256,
      packet_sha256: packet.packet_sha256, patch_sha256: [], final_revisions: packet.final_revisions, verified_delivery: true,
      findings: [{ id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "judgment", judge: { kind: "human", id: "h1" } }], evidence: "checks passed", ...over } });
  };
  return { archive, root, write, newest, evaluate };
}

test("an unreadable newest build snapshot leaves the evaluation of the older build unaccepted", (t) => {
  const { archive, write, newest, evaluate } = build(t);
  evaluate("older"); // bound to the packet of the only readable build, "old"
  const [control] = analyzeStudyV2(study, archive).episodes;
  assert.equal(control.verified_delivery, true); // sanity: before the newer build appears, the old build's evaluation is accepted

  const file = write("runs/new/1.json", newest);
  fs.writeFileSync(file, "{ not json"); // the newer closed build's snapshot is corrupted
  const [row] = analyzeStudyV2(study, archive).episodes;
  assert.equal(row.verified_delivery, null);
  assert.equal(row.evaluation_id, null);
  assert.equal(row.confirmed_defects, null);
  assert.equal(row.confirmed_important_defects, null);
  assert.ok(row.missing.includes("independent evaluation"));
  assert.ok(row.diagnostics.some((d) => /runs[\\/]new[\\/]1\.json/.test(d) && /evaluation/i.test(d)), JSON.stringify(row.diagnostics));
});

test("with both build snapshots readable an evaluation bound to the newer build is accepted", (t) => {
  const { archive, write, newest, evaluate } = build(t);
  write("runs/new/1.json", newest);
  evaluate("newer");
  const [row] = analyzeStudyV2(study, archive).episodes;
  assert.equal(row.verified_delivery, true);
  assert.equal(row.evaluation_id, "newer");
  assert.equal(row.confirmed_defects, 1);
});
