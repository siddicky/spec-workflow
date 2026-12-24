// Historical (schema 1) studies and standalone episodes stay readable (AC-11, PD-13).
// The committed archive bundle and the base revision's outputs on it (base_outputs) were produced once, by the base revision's code
// (test/corpus/study-v1/make-bundle.mjs). This test only materializes the bundle into a temp directory, runs the CURRENT code on it
// and compares with those committed base outputs. It needs no git history, never calls the generator and never writes into the source checkout.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const BASE = "510b1c9d1192236dc29383ac121e2623e989f67b";
const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.resolve(here, "..");
const corpus = path.join(here, "corpus", "study-v1");
const standaloneManifest = path.join(corpus, "standalone-manifest.json");
const current = { study: path.join(tracker, "bin/study.mjs"), experiment: path.join(tracker, "bin/experiment.mjs") };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

// Real path: the base CLI's "run as a script" check compares an unresolved argv path with the resolved module URL (macOS tmp is a symlink).
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-study-compat-")));
process.on("exit", () => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {} });
let counter = 0;
const fresh = (name) => { const dir = path.join(tmpRoot, `${name}-${++counter}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

// The committed bundle, read lazily so a missing file fails the pins that need it.
let bundleCache;
const bundle = () => bundleCache ??= JSON.parse(fs.readFileSync(path.join(corpus, "archive.bundle.json"), "utf8"));

// A copy of the historical study directory, state directory and evaluator inputs.
function materialize(name) {
  const dir = fresh(name);
  for (const [rel, b64] of Object.entries(bundle().files)) {
    const out = path.join(dir, rel);
    assert.ok(!path.isAbsolute(rel) && !path.relative(dir, out).startsWith(".."), `bundle path escapes the target: ${rel}`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(b64, "base64"));
  }
  return { dir, studyFile: path.join(dir, "study/study.json"), state: path.join(dir, "state"), experiments: path.join(dir, "state/experiments"),
    packet: path.join(dir, "inputs/packet.json"), evaluation: path.join(dir, "inputs/evaluation.json") };
}

// The base revision's outputs on the committed archive; "<ROOT>" stands for the directory the archive was materialized into.
const baseOutputs = () => bundle().base_outputs;
const atRoot = (value, dir) => JSON.parse(JSON.stringify(value).split("<ROOT>").join(JSON.stringify(dir).slice(1, -1)));

function run(script, args, { state, home }) {
  const env = { ...process.env, HOME: home ?? tmpRoot, REVIEW_TRACKER_NO_FSYNC: "1" };
  delete env.NODE_TEST_CONTEXT; delete env.XDG_STATE_HOME;
  if (state) env.REVIEW_TRACKER_STATE_DIR = state; else delete env.REVIEW_TRACKER_STATE_DIR;
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env, cwd: tmpRoot });
}
const ok = (r) => { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };

// Every key the base value has (through objects; element by element through arrays of the same length) is in the current value, deep-equal.
function covers(base, now, where = "$") {
  if (Array.isArray(base)) {
    assert.ok(Array.isArray(now), `${where}: not an array`);
    assert.equal(now.length, base.length, `${where}: array length changed`);
    base.forEach((item, i) => covers(item, now[i], `${where}[${i}]`));
  } else if (base !== null && typeof base === "object") {
    assert.ok(now !== null && typeof now === "object" && !Array.isArray(now), `${where}: not an object`);
    for (const key of Object.keys(base)) {
      assert.ok(Object.hasOwn(now, key), `${where}.${key}: missing from the current output`);
      covers(base[key], now[key], `${where}.${key}`);
    }
  } else assert.deepEqual(now, base, `${where}: value changed`);
}

const without = (value, ...keys) => { const copy = structuredClone(value); for (const k of keys) delete copy[k]; return copy; };
// Every file under a directory: relative path to bytes.
function snapshot(dir) {
  const files = new Map();
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const full = path.join(d, e.name); if (e.isDirectory()) walk(full); else files.set(path.relative(dir, full), fs.readFileSync(full)); } };
  walk(dir);
  return files;
}
const episodeRoots = (m) => read(m.studyFile).episodes.map((e) => path.join(m.experiments, read(m.studyFile).protocol.study_id, e.episode_id));

test("P-11.1 analyze on the historical archive keeps every value the base revision reports", () => {
  const m = materialize("analyze");
  const base = atRoot(baseOutputs().analyze, m.dir);
  const now = ok(run(current.study, ["analyze", m.studyFile, m.experiments], { state: m.state }));
  // The fixture is not trivial: both arms, an evaluated delivery, a missing build and a departure.
  assert.deepEqual(Object.keys(base.arms).sort(), ["reduced", "standard"]);
  assert.equal(base.episodes.length, 4);
  assert.ok(base.episodes.some((e) => e.important_defects !== null && e.delivered));
  assert.ok(base.episodes.some((e) => e.missing.includes("build")));
  assert.ok(base.episodes.some((e) => e.departures.length));
  covers(base, now);
});

test("P-11.2 blind on each historical episode archive keeps every value the base revision reports", () => {
  const m = materialize("blind");
  const roots = episodeRoots(m);
  assert.equal(roots.length, 4);
  assert.equal(baseOutputs().blind.length, 4);
  const packets = roots.map((root, i) => {
    const base = atRoot(baseOutputs().blind[i], m.dir);
    covers(base, ok(run(current.study, ["blind", root], { state: m.state })));
    return base;
  });
  assert.ok(packets.some((p) => p.delivered && p.patches.some((x) => typeof x.patch === "string" && x.patch.includes("delivered work"))));
  assert.ok(packets.some((p) => p.missing.includes("final artifact missing")));
});

test("P-11.3 evaluate with the historical packet and evaluation behaves as the base revision does", () => {
  const expected = baseOutputs().evaluate;
  const m = materialize("evaluate");
  const target = episodeRoots(m)[0];
  const before = snapshot(m.dir);
  const output = ok(run(current.study, ["evaluate", m.packet, m.evaluation, target], { state: m.state }));
  const volatile = ["id", "recorded_at"];
  // The evaluation file is shared evidence: compare by content, not by the path it was copied to.
  const stripped = (o) => ({ ...without(o, ...volatile), artifacts: o.artifacts.map((a) => without(a, "path")) });
  assert.deepEqual(stripped(output), atRoot(expected.output, m.dir));
  assert.equal(output.artifacts.length, 1);
  const evidenceBytes = fs.readFileSync(m.evaluation);
  assert.equal(output.artifacts[0].sha256, expected.evidence_sha256);
  assert.equal(sha(evidenceBytes), expected.evidence_sha256);
  const after = snapshot(m.dir);
  // Every file that existed before is byte-identical afterwards.
  for (const [file, bytes] of before) assert.ok(after.get(file)?.equals(bytes), `${file} changed or disappeared`);
  const added = [...after.keys()].filter((f) => !before.has(f));
  const rows = added.filter((f) => f.startsWith(path.relative(m.dir, path.join(target, "observations")) + path.sep));
  assert.equal(rows.length, 1, "exactly one observation file is added");
  const observation = read(path.join(m.dir, rows[0]));
  assert.deepEqual(stripped(observation), atRoot(expected.observation, m.dir));
  // The evidence file is captured with the same checksum and blob bytes.
  const [artifact] = observation.artifacts;
  assert.equal(artifact.sha256, expected.evidence_sha256);
  assert.ok(fs.readFileSync(path.join(target, artifact.blob)).equals(evidenceBytes));
  assert.deepEqual(added.map((f) => f.split(path.sep).slice(-2).join("/")).filter((f) => f.startsWith("blobs/")), expected.blob_names);

  // The same evaluation with different final_revisions is stale (as it is for the base revision), and nothing is written.
  assert.deepEqual(expected.stale, { failed: true, stderr_matches: "evaluation revision is stale", writes: 0 });
  const staleCopy = materialize("stale");
  const stale = read(staleCopy.evaluation);
  stale.final_revisions = stale.final_revisions.map((r) => ({ ...r, head_sha: "f".repeat(40) }));
  const staleFile = path.join(staleCopy.dir, "inputs/stale-evaluation.json");
  fs.writeFileSync(staleFile, JSON.stringify(stale));
  const untouched = snapshot(staleCopy.state);
  const r = run(current.study, ["evaluate", staleCopy.packet, staleFile, episodeRoots(staleCopy)[0]], { state: staleCopy.state });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(expected.stale.stderr_matches));
  assert.deepEqual([...snapshot(staleCopy.state).keys()].sort(), [...untouched.keys()].sort());
});

test("P-11.4 export of the historical standalone episode equals the base revision's export", () => {
  const nowCopy = materialize("export-now");
  const base = atRoot(baseOutputs().export, nowCopy.dir);
  const now = ok(run(current.experiment, ["export", standaloneManifest, "--histories"], { state: nowCopy.state }));
  // The fixture holds a captured review run with measurements and an observation.
  assert.equal(base.manifest.assignment_method, "operator choice, not randomized");
  assert.ok(base.calls.length >= 1);
  assert.ok(base.observations.length >= 1);
  assert.deepEqual(without(now, "exported_at"), without(base, "exported_at"));
});

test("P-11.5 the historical schema-1 manifest enrolls to the same manifest_sha256 as the base revision's", async () => {
  const manifest = read(standaloneManifest);
  assert.equal(manifest.schema_version, 1);
  const currentModule = await import(pathToFileURL(path.join(tracker, "server/experiment.mjs")));
  const nowResult = currentModule.enrollExperiment(standaloneManifest, fresh("enroll-now"));
  assert.match(baseOutputs().manifest_sha256, /^[0-9a-f]{64}$/);
  assert.equal(nowResult.manifest_sha256, baseOutputs().manifest_sha256);
  // It is also the digest of the manifest the committed archive froze.
  const frozen = fs.readFileSync(path.join(materialize("enroll-frozen").experiments, manifest.study_id, manifest.episode_id, "manifest.json"));
  assert.equal(nowResult.manifest_sha256, sha(frozen));
});

test("P-11.6 the committed archive bundle is the base revision's output with a v1 study, an evaluation and a patch", () => {
  const file = path.join(corpus, "archive.bundle.json");
  assert.ok(fs.existsSync(file), "test/corpus/study-v1/archive.bundle.json is missing");
  const { generated_by, files, base_outputs } = bundle();
  assert.equal(generated_by, BASE);
  assert.deepEqual(Object.keys(base_outputs).sort(), ["analyze", "blind", "evaluate", "export", "manifest_sha256"]);
  const m = materialize("bundle");
  const study = read(m.studyFile);
  assert.equal(study.schema_version, 1);
  assert.ok(Object.keys(study.protocol.workflow).length > 0);
  assert.deepEqual([...new Set(study.episodes.map((e) => e.arm))].sort(), ["reduced", "standard"]);
  const evaluations = Object.entries(files).filter(([rel, b64]) => /\/observations\/[^/]+\.json$/.test(rel) && JSON.parse(Buffer.from(b64, "base64")).kind === "evaluation");
  assert.ok(evaluations.length >= 1, "no archived evaluation observation");
  const patches = Object.entries(files).filter(([rel, b64]) => /\/blobs\/[0-9a-f]{64}$/.test(rel) && Buffer.from(b64, "base64").toString().startsWith("diff --git"));
  assert.ok(patches.length >= 1, "no captured patch blob");
});
