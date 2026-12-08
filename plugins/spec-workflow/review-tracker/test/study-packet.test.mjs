// Pins P-4.1 to P-4.7, P-5.1, P-9.2: the blinded packet and the evaluation bound to it (bin/study-packet.mjs).
// Each pin is one top-level test(); loops over cases live inside the single body.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-packet-"));
const stateDir = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const { assignStudyV2 } = await import("../bin/study-roster.mjs");
const { blindEpisodeV2, latestImplementRun, validateEvaluationV2 } = await import("../bin/study-packet.mjs");
const { exportExperiment } = await import("../server/experiment.mjs");

const ARMS = ["seeded-baseline", "property-based", "agent-generators"];
const LEAK = "study metadata string";
let counter = 0;
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
// The test's own canonical JSON: sorted keys, no whitespace.
const canon = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canon).join(",")}]`
  : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`);

const protocolDoc = path.join(tmpRoot, "protocol.md");
fs.writeFileSync(protocolDoc, "evaluation protocol document\n");
const makeArm = (arm_id, description = `${arm_id} description`) => ({ arm_id, description, workflow: { models: { executor_model: `m-${arm_id}` }, budgets: { wave_cap: 8 }, test_generation: arm_id } });

// A three-arm, one-block study whose enrolled archives live under the test's state directory.
function makeStudy(studyId = "pilot-study-1", taskPrefix = "t", describe) {
  const dir = path.join(tmpRoot, `study-${++counter}`);
  const tasks = [1, 2, 3].map((i) => {
    const f = path.join(tmpRoot, `${taskPrefix}-${counter}-${i}.md`); fs.writeFileSync(f, `task ${i}\n`);
    return { task_id: `${taskPrefix}${i}`, block_id: "b1", base_sha: `sha-${i}`, task_file: f };
  });
  const protocol = { study_id: studyId, hypothesis: "arms differ", primary_metric: "verified delivery", evaluation_protocol: "eval-v1", evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14, missing_measurement_policy: "count as failure", harness_version: "h-1", arms: ARMS.map((a) => makeArm(a, describe?.(a))), seed: "00".repeat(32) };
  const study = assignStudyV2(protocol, tasks, dir, { stateDir });
  const roots = study.episodes.map((e) => path.join(stateDir, "experiments", ".episodes-v2", e.episode_id));
  return { study, roots, episode: study.episodes[0], root: roots[0] };
}

// Writes one captured snapshot of a run into an archive. code rows: {repo, base_sha, head_sha, patch (string) | status}.
function addRun(root, { run_id, created_at, closed_at = null, outcome = null, status = "closed", revision = 1, code = [], kind = "implement" }) {
  const rows = code.map((c) => {
    if (c.patch === undefined) return { repo: c.repo, base_sha: c.base_sha ?? "base", head_sha: null, status: c.status ?? "unavailable", reason: "git_failed" };
    const bytes = Buffer.from(c.patch, "utf8"), digest = sha(bytes);
    fs.mkdirSync(path.join(root, "blobs"), { recursive: true });
    fs.writeFileSync(path.join(root, "blobs", digest), bytes);
    return { repo: c.repo, base_sha: c.base_sha ?? "base", head_sha: c.head_sha ?? "head", sha256: digest, blob: `blobs/${digest}`, status: "captured" };
  });
  const dir = path.join(root, "runs", run_id); fs.mkdirSync(dir, { recursive: true });
  const state = { run_id, kind, status, outcome, created_at, closed_at, revision };
  const snapshot = { schema_version: 1, captured_at: closed_at ?? created_at, runtime: {}, state, artifacts: [], code: rows };
  fs.writeFileSync(path.join(dir, `${revision}-${crypto.randomUUID()}.json`), JSON.stringify(snapshot));
  return rows;
}

const cleanPatch = (file = "src/a.mjs") => `diff --git a/${file} b/${file}\nindex 111..222 100644\n--- a/${file}\n+++ b/${file}\n@@ -1,2 +1,3 @@\n const a = 1;\n const b = 2;\n+const c = 3;\n`;
const closedBuild = (root, patch = cleanPatch(), over = {}) => addRun(root, { run_id: "i-1", created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T01:00:00.000Z", outcome: "complete", code: [{ repo: "repo", patch }], ...over });
const buildEvaluation = (packet, over = {}) => ({
  schema_version: 2, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol, protocol_sha256: packet.protocol_sha256, packet_sha256: packet.packet_sha256,
  final_revisions: packet.final_revisions, patch_sha256: packet.patches.map((p) => p.sha256), verified_delivery: true,
  findings: [{ id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "judgment", judge: { kind: "human", id: "h1" } }], evidence: "ran the tests", ...over,
});

test("P-4.1 a three-arm episode's packet has exactly the packet keys and none of the study's metadata", () => {
  const { study, root } = makeStudy();
  closedBuild(root);
  const packet = blindEpisodeV2(root, study);
  assert.deepEqual(Object.keys(packet).sort(), ["schema_version", "evaluator_id", "task_id", "task_revision", "evaluation_protocol", "protocol_sha256", "delivered", "final_revisions", "patches", "leak_flags", "missing", "packet_sha256"].sort());
  assert.equal(packet.schema_version, 2);
  assert.equal(packet.evaluator_id, study.episodes[0].evaluator_id);
  assert.equal(packet.delivered, true);
  assert.deepEqual(packet.leak_flags, []);
  const text = JSON.stringify(packet);
  const forbidden = ["pilot-study-1", ...ARMS, ...ARMS.map((a) => `${a} description`), ...ARMS.map((a) => `m-${a}`), "review_policy", "workflow", "roster", "models"];
  for (const s of forbidden) assert.ok(!text.includes(s), `packet contains ${s}`);
});

test("P-4.2 an added line naming an arm gives one flag with repo, file and line and no matched string", () => {
  const { study, root, episode } = makeStudy();
  const patch = `diff --git a/src/a.mjs b/src/a.mjs\nindex 111..222 100644\n--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -1,2 +1,3 @@\n const a = 1;\n const b = 2;\n+// tuned for agent-generators\n`;
  closedBuild(root, patch);
  const packet = blindEpisodeV2(root, study);
  assert.deepEqual(packet.leak_flags, [{ repo: "repo", file: "src/a.mjs", line: 3, reason: LEAK }]);
  assert.equal(packet.patches[0].patch, patch);
  assert.ok(!JSON.stringify(packet.leak_flags).includes("agent-generators"));
  // The same episode without that line: no flag, and its own evaluator id at the top level flags nothing.
  const other = makeStudy();
  closedBuild(other.root);
  const clean = blindEpisodeV2(other.root, other.study);
  assert.deepEqual(clean.leak_flags, []);
  assert.equal(clean.evaluator_id, other.episode.evaluator_id);
  assert.notEqual(episode.evaluator_id, other.episode.evaluator_id);
});

test("P-4.3 packet_sha256 and patch hashes are independently reproducible and rebuilds are identical", () => {
  const { study, root } = makeStudy();
  const patchA = cleanPatch("src/a.mjs"), patchB = cleanPatch("src/b.mjs");
  const rows = closedBuild(root, undefined, { code: [{ repo: "one", patch: patchA }, { repo: "two", patch: patchB }] });
  const packet = blindEpisodeV2(root, study);
  const { packet_sha256, ...rest } = packet;
  assert.equal(packet_sha256, sha(canon(rest)));
  assert.equal(packet.patches.length, 2);
  packet.patches.forEach((p, i) => assert.equal(p.sha256, sha(fs.readFileSync(path.join(root, rows[i].blob)))));
  assert.notEqual(packet.patches[0].sha256, packet.patches[1].sha256);
  assert.deepEqual(blindEpisodeV2(root, study), packet);
});

test("P-4.4 a build that never closed gives delivered false, final artifact missing and no patches", () => {
  const { study, root } = makeStudy();
  addRun(root, { run_id: "i-1", created_at: "2026-01-01T00:00:00.000Z", status: "running", code: [] });
  const packet = blindEpisodeV2(root, study);
  assert.equal(packet.delivered, false);
  assert.ok(packet.missing.includes("final artifact missing"));
  assert.deepEqual(packet.patches, []);
  assert.match(packet.packet_sha256, /^[0-9a-f]{64}$/);
  const { packet_sha256, ...rest } = packet;
  assert.equal(packet_sha256, sha(canon(rest)));
});

test("P-4.5 every patch line kind and every copied field is scanned and flags never carry the matched string", () => {
  const { study, root, episode } = makeStudy();
  const own = episode.evaluator_id, foreign = study.episodes[1].evaluator_id;
  const patch = [
    "diff --git a/src/a.mjs b/src/a.mjs", "index 111..222 100644", "--- a/src/a.mjs", "+++ b/src/a.mjs", "@@ -10,4 +10,4 @@",
    " context", " keeps property-based here", "-removed seeded-baseline line", "+added agent-generators description line",
    "+mentions " + foreign, "+mentions " + own, " tail", "",
  ].join("\n");
  closedBuild(root, patch);
  const packet = blindEpisodeV2(root, study);
  // Line numbers: context 10, 11 (new side), removed 12 (old side), added 12, 13, 14.
  assert.deepEqual(packet.leak_flags, [
    { repo: "repo", file: "src/a.mjs", line: 11, reason: LEAK },
    { repo: "repo", file: "src/a.mjs", line: 12, reason: LEAK },
    { repo: "repo", file: "src/a.mjs", line: 12, reason: LEAK },
    { repo: "repo", file: "src/a.mjs", line: 13, reason: LEAK },
    { repo: "repo", file: "src/a.mjs", line: 14, reason: LEAK },
  ]);
  // An arm id in a header line is flagged (header lines have no file or line).
  const header = makeStudy();
  closedBuild(header.root, `diff --git a/${ARMS[1]}/x.mjs b/${ARMS[1]}/x.mjs\n--- a/${ARMS[1]}/x.mjs\n+++ b/${ARMS[1]}/x.mjs\n@@ -1 +1 @@\n-a\n+b\n`);
  const headerPacket = blindEpisodeV2(header.root, header.study);
  assert.equal(headerPacket.leak_flags.length, 3);
  assert.ok(headerPacket.leak_flags.every((f) => f.file === undefined));
  // An arm description alone (no arm id, study id or evaluator id on the line) is flagged, in an added line and in a copied field.
  const phrases = { [ARMS[0]]: "frozen reference corpus", [ARMS[1]]: "invariant driven sampling", [ARMS[2]]: "synthesised input producers" };
  const described = makeStudy("described-study", "d", (a) => phrases[a]);
  closedBuild(described.root, `diff --git a/src/d.mjs b/src/d.mjs\n--- a/src/d.mjs\n+++ b/src/d.mjs\n@@ -1,2 +1,3 @@\n const a = 1;\n const b = 2;\n+// ${phrases[ARMS[1]]}\n`);
  const describedPacket = blindEpisodeV2(described.root, described.study);
  assert.deepEqual(describedPacket.leak_flags, [{ repo: "repo", file: "src/d.mjs", line: 3, reason: LEAK }]);
  // A task_id holding the study id, and a repo name holding an arm id.
  const named = makeStudy("distinct-study-id", "distinct-study-id-");
  closedBuild(named.root, cleanPatch(), { code: [{ repo: "x-property-based", patch: cleanPatch() }] });
  const namedPacket = blindEpisodeV2(named.root, named.study);
  const fields = namedPacket.leak_flags.map((f) => f.field).filter(Boolean);
  assert.ok(fields.includes("task_id"));
  assert.ok(fields.includes("patches[0].repo"));
  assert.ok(fields.includes("final_revisions[0].repo"));
  for (const p of [packet, headerPacket, describedPacket, namedPacket]) {
    const text = JSON.stringify(p.leak_flags);
    for (const s of [...ARMS, ...Object.values(phrases), "distinct-study-id", own, foreign, "description"]) assert.ok(!text.includes(s), `a flag contains ${s}`);
    assert.ok(p.leak_flags.every((f) => f.reason === LEAK));
  }
});

test("P-4.6 the build that counts is the latest created, even when its run id sorts first", () => {
  const { study, root } = makeStudy();
  const patchA = cleanPatch("src/older.mjs"), patchB = cleanPatch("src/newer.mjs");
  const a = "i-ffffffff-ffff-ffff-ffff-ffffffffffff", b = "i-00000000-0000-0000-0000-000000000000";
  addRun(root, { run_id: a, created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T05:00:00.000Z", outcome: "aborted", code: [{ repo: "repo", head_sha: "head-a", patch: patchA }] });
  addRun(root, { run_id: b, created_at: "2026-01-02T00:00:00.000Z", closed_at: "2026-01-02T01:00:00.000Z", outcome: "complete", code: [{ repo: "repo", head_sha: "head-b", patch: patchB }] });
  assert.equal(latestImplementRun(exportExperiment(root)).run_id, b);
  const packet = blindEpisodeV2(root, study);
  assert.equal(packet.delivered, true);
  assert.equal(packet.patches[0].patch, patchB);
  assert.equal(packet.final_revisions[0].head_sha, "head-b");
  // Ties: equal created_at falls to the later closed_at, then to the later run id; plan reviews never count.
  const t = (runs) => latestImplementRun({ runs }).run_id;
  const base = { kind: "implement", created_at: "2026-03-01T00:00:00.000Z" };
  assert.equal(t([{ ...base, run_id: "z", closed_at: "2026-03-01T01:00:00.000Z" }, { ...base, run_id: "a", closed_at: "2026-03-01T02:00:00.000Z" }]), "a");
  assert.equal(t([{ ...base, run_id: "b", closed_at: "2026-03-01T01:00:00.000Z" }, { ...base, run_id: "a", closed_at: "2026-03-01T01:00:00.000Z" }]), "b");
  assert.equal(t([{ ...base, run_id: "a" }, { kind: "plan", run_id: "z", created_at: "2027-01-01T00:00:00.000Z" }]), "a");
  assert.equal(latestImplementRun({ runs: [{ kind: "plan", run_id: "p", created_at: "2026-01-01T00:00:00.000Z" }] }), undefined);
});

test("P-4.7 a study record that does not belong to the archive is refused", () => {
  const { study, root, episode } = makeStudy();
  closedBuild(root);
  const message = /study record does not belong to this archive/;
  assert.equal(blindEpisodeV2(root, study).evaluator_id, episode.evaluator_id);
  const foreign = makeStudy("another-study-9");
  assert.throws(() => blindEpisodeV2(root, foreign.study), message);
  const without = { ...study, episodes: study.episodes.filter((e) => e.episode_id !== episode.episode_id) };
  assert.throws(() => blindEpisodeV2(root, without), message);
  assert.throws(() => blindEpisodeV2(root, { ...study, protocol: { ...study.protocol, study_id: "pilot-study-2" } }), message);
  assert.throws(() => blindEpisodeV2(root, { ...study, roster_sha256: "0".repeat(64) }), message);
  const missingDigest = { ...study, episodes: study.episodes.map(({ manifest_sha256, ...e }) => e) };
  assert.throws(() => blindEpisodeV2(root, missingDigest), message);
  const editedRoster = { ...study, episodes: study.episodes.map((e) => ({ ...e, arm_id: "edited" })) };
  assert.throws(() => blindEpisodeV2(root, editedRoster), message);
  const manifestFile = path.join(root, "manifest.json");
  const bytes = fs.readFileSync(manifestFile, "utf8");
  fs.writeFileSync(manifestFile, bytes + " ");
  assert.throws(() => blindEpisodeV2(root, study), message);
  fs.writeFileSync(manifestFile, bytes);
  assert.equal(blindEpisodeV2(root, study).evaluator_id, episode.evaluator_id);
});

test("P-5.1 an evaluation bound to another packet, patch list or revision is refused and a matching one is returned", () => {
  const { study, root } = makeStudy();
  closedBuild(root);
  const packet = blindEpisodeV2(root, study);
  const ok = buildEvaluation(packet);
  assert.equal(validateEvaluationV2(packet, ok), ok);
  const flip = (hex) => (hex[0] === "0" ? "1" : "0") + hex.slice(1);
  const bound = /evaluation bound to a different artifact/;
  const cases = [
    { packet_sha256: flip(packet.packet_sha256) },
    { patch_sha256: [flip(packet.patches[0].sha256)] },
    { patch_sha256: [] },
    { final_revisions: packet.final_revisions.map((r) => ({ ...r, head_sha: "other" })) },
    { evaluator_id: crypto.randomUUID() },
    { protocol: "eval-v2" },
    { protocol_sha256: flip(packet.protocol_sha256) },
  ];
  for (const over of cases) assert.throws(() => validateEvaluationV2(packet, buildEvaluation(packet, over)), bound, JSON.stringify(Object.keys(over)));
  // The other PD-8 refusals.
  assert.throws(() => validateEvaluationV2(packet, buildEvaluation(packet, { verified_delivery: "yes" })), /verified_delivery/);
  assert.throws(() => validateEvaluationV2(packet, buildEvaluation(packet, { evidence: "  " })), /evidence/);
  assert.throws(() => validateEvaluationV2(packet, buildEvaluation(packet, { findings: [{ id: "F9", disposition: "maybe", severity: "MAJOR", basis: "judgment", judge: { kind: "human", id: "h" } }] })), /F9/);
  const undelivered = makeStudy();
  addRun(undelivered.root, { run_id: "i-1", created_at: "2026-01-01T00:00:00.000Z", status: "running" });
  const open = blindEpisodeV2(undelivered.root, undelivered.study);
  assert.throws(() => validateEvaluationV2(open, buildEvaluation(open, { verified_delivery: true })), /cannot be verified/);
  assert.equal(validateEvaluationV2(open, buildEvaluation(open, { verified_delivery: false })).verified_delivery, false);
});

test("P-9.2 findings whose basis is not backed are refused with the finding id", () => {
  const { study, root } = makeStudy();
  closedBuild(root);
  const packet = blindEpisodeV2(root, study);
  const finding = (over) => ({ id: "F1", disposition: "confirmed", severity: "MAJOR", ...over });
  assert.throws(() => validateEvaluationV2(packet, buildEvaluation(packet, { findings: [finding({ basis: "observed" })] })), /F1/);
  assert.throws(() => validateEvaluationV2(packet, buildEvaluation(packet, { findings: [finding({ id: "F2", basis: "judgment" })] })), /F2/);
  assert.throws(() => validateEvaluationV2(packet, buildEvaluation(packet, { findings: [finding({ id: "F3", basis: "guess" })] })), /F3/);
  const backed = [finding({ basis: "observed", evidence: { command: "npm test", exit_code: 1 } }), finding({ id: "F2", basis: "judgment", judge: { kind: "model", id: "m1" } })];
  assert.equal(validateEvaluationV2(packet, buildEvaluation(packet, { findings: backed })).findings.length, 2);
});
