// Gate findings F-031 and F-032 (supplementary, no pin id): when a run state or snapshot of the episode archive cannot be read or is not
// a snapshot object, the delivered artifact is uncertain. `study.mjs evaluate` refuses and records nothing; analysis accepts no evaluation.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { blindEpisodeV2 } from "../bin/study-packet.mjs";
import { analyzeStudyV2 } from "../bin/study-analyze.mjs";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "study.mjs");

const study = {
  schema_version: 2, assigned_at: "2026-01-02T00:00:00Z", roster_sha256: "roster",
  protocol: { study_id: "pilot", evaluation_protocol: "protocol", evaluation_window_days: 2, arms: [{ arm_id: "arm-a" }] },
  episodes: [{ episode_id: "episode", arm_id: "arm-a", evaluator_id: "judge-1" }],
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "binding-guard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const archive = path.join(dir, "archive");
  const root = path.join(archive, "pilot", "episode");
  const write = (rel, value, base = root) => { const f = path.join(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof value === "string" ? value : JSON.stringify(value)); return f; };
  write("manifest.json", { schema_version: 1, study_id: "pilot", episode_id: "episode", task_id: "task-1", arm: "arm-a", roster_sha256: "roster",
    hypothesis: "h", primary_metric: "m", evaluation_protocol: "protocol", assignment_method: "fixed", workflow: {}, evaluator_id: "judge-1" });
  const run = (id, created_at, closed_at) => ({ artifacts: [], code: [], state: { run_id: id, kind: "implement", status: "closed", outcome: "complete", created_at, closed_at, revision: 1 } });
  write("runs/old/1.json", run("old", "2026-01-01T00:00:00.000Z", "2026-01-01T01:00:00.000Z"));
  const newest = run("new", "2026-01-02T00:00:00.000Z", "2026-01-02T01:00:00.000Z");
  const studyFile = write("study.json", study, dir);
  const evaluationOf = (packet) => ({ schema_version: 2, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol, protocol_sha256: packet.protocol_sha256,
    packet_sha256: packet.packet_sha256, patch_sha256: packet.patches.map((p) => p.sha256), final_revisions: packet.final_revisions, verified_delivery: true,
    findings: [{ id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "judgment", judge: { kind: "human", id: "h1" } }], evidence: "checks passed" });
  // Packet and evaluation files bound to whatever build the archive identifies right now.
  const bind = () => {
    const packet = blindEpisodeV2(root, study);
    return { packetFile: write("packet.json", packet, dir), evaluationFile: write("evaluation.json", evaluationOf(packet), dir) };
  };
  const evaluate = ({ packetFile, evaluationFile }) => spawnSync(process.execPath, [BIN, "evaluate", packetFile, evaluationFile, root, studyFile], { encoding: "utf8", env: { ...process.env, HOME: dir, REVIEW_TRACKER_STATE_DIR: path.join(dir, "state") } });
  const files = () => {
    const out = new Map();
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.set(path.relative(dir, p), crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")); } };
    walk(dir);
    return out;
  };
  return { archive, root, dir, write, newest, bind, evaluate, files };
}

const observations = (root) => { const d = path.join(root, "observations"); return fs.existsSync(d) ? fs.readdirSync(d) : []; };

for (const [label, content] of [["corrupted", "{ not json"], ["JSON null", "null"]]) {
  test(`evaluate with the newest build's snapshot ${label} refuses, names the path and writes nothing`, (t) => {
    const { root, write, newest, bind, evaluate, files } = fixture(t);
    const older = bind(); // bound to the only readable build, "old"
    write("runs/new/1.json", content);
    const before = files();
    const run = evaluate(older);
    assert.notEqual(run.status, 0, run.stdout);
    assert.match(run.stderr, /runs[\\/]new[\\/]1\.json/);
    assert.equal(run.stdout, "");
    assert.deepEqual(observations(root), []);
    assert.deepEqual([...files()], [...before]); // every file byte-identical, none added
  });
}

test("evaluate with both snapshots readable records the newest build's evaluation", (t) => {
  const { root, write, newest, bind, evaluate } = fixture(t);
  write("runs/new/1.json", newest);
  const newer = bind();
  const run = evaluate(newer);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(observations(root).length, 1);
});

test("a newest snapshot holding JSON null makes analysis refuse the evaluation and name the path", (t) => {
  const { archive, root, write, newest, bind } = fixture(t);
  const bound = bind();
  const evaluation = JSON.parse(fs.readFileSync(bound.evaluationFile, "utf8"));
  write("observations/older.json", { id: "older", kind: "evaluation", source: "external", recorded_at: "2026-01-02T00:01:00Z", data: evaluation });
  const [control] = analyzeStudyV2(study, archive).episodes;
  assert.equal(control.verified_delivery, true); // sanity: the older build's evaluation binds while nothing is unreadable
  write("runs/new/1.json", "null");
  const [row] = analyzeStudyV2(study, archive).episodes;
  assert.equal(row.verified_delivery, null);
  assert.equal(row.evaluation_id, null);
  assert.equal(row.confirmed_defects, null);
  assert.ok(row.diagnostics.some((d) => /runs[\\/]new[\\/]1\.json/.test(d) && /evaluation/i.test(d)), JSON.stringify(row.diagnostics));
});
