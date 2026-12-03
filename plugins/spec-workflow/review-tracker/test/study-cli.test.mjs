// Pins P-3.4, P-5.3 to P-5.6, P-9.5, P-9.6, P-13.1 to P-13.3: the study.mjs command line (dispatch, evaluate, check-candidate, one lifecycle).
// Each pin is one top-level test(); loops over cases live inside the single body. Every command runs as a child process
// with HOME, XDG_STATE_HOME, TMPDIR and REVIEW_TRACKER_STATE_DIR inside the pin's own temp root.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(here, "..", "bin");
const { captureExperiment } = await import("../server/experiment.mjs");
const { blindEpisode } = await import("../bin/study.mjs");

const ARMS = ["seeded-baseline", "property-based", "agent-generators"];
const DESCRIPTIONS = { "seeded-baseline": "Hand written fixed sequences", "property-based": "Generated cases with shrinking", "agent-generators": "Generators tuned by the agent itself" };
const BOUND = "evaluation bound to a different artifact";
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

// ---- sandbox: one temp root per pin, HOME and every state location inside it ----
function sandbox(label) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `study-cli-${label}-`)));
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = { home: path.join(root, "home"), xdg: path.join(root, "xdg"), tmp: path.join(root, "tmp"), state: path.join(root, "state") };
  for (const d of Object.values(dirs)) fs.mkdirSync(d);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_") || key.startsWith("REVIEW_TRACKER_")) delete env[key];
  Object.assign(env, { HOME: dirs.home, XDG_STATE_HOME: dirs.xdg, TMPDIR: dirs.tmp, REVIEW_TRACKER_STATE_DIR: dirs.state, REVIEW_TRACKER_NO_FSYNC: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  return { root, ...dirs, env };
}
function cli(sb, script, args) {
  const run = spawnSync(process.execPath, [path.join(BIN, script), ...args], { cwd: sb.root, env: sb.env, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, json: () => JSON.parse(run.stdout) };
}
const ok = (run) => { assert.equal(run.status, 0, `exit ${run.status}: ${run.stderr}`); return run; };

// Every file (and with dirs, every directory) under root, keyed by its relative path, valued by its sha256. The .git directory is skipped.
function snapshot(root, { dirs = false } = {}) {
  const out = new Map();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (dirs) out.set(`${path.relative(root, p)}/`, "dir"); walk(p); }
      else if (e.isFile()) out.set(path.relative(root, p), sha(fs.readFileSync(p)));
    }
  };
  walk(root);
  return out;
}
const added = (before, after) => [...after.keys()].filter((k) => !before.has(k));
function assertOnlyAdded(before, after) {
  for (const [file, digest] of before) assert.equal(after.get(file), digest, `${file} changed or vanished`);
}
// A refusal: non-zero exit, the message on stderr, nothing printed to stdout and not one byte or file changed under `watch`.
function refuses(sb, watch, script, args, message) {
  const before = snapshot(watch, { dirs: true });
  const run = cli(sb, script, args);
  const after = snapshot(watch, { dirs: true });
  assert.notEqual(run.status, 0, `expected a refusal of ${args.join(" ")}`);
  assert.ok(run.stderr.includes(message), `stderr should contain "${message}", got: ${run.stderr}`);
  assert.deepEqual([...after], [...before], "a refused command wrote or changed something");
  return run;
}

// ---- fixture repo: C0 clean, C1 adds a file naming an arm, branches for two closed builds ----
function makeRepo(sb) {
  const repo = path.join(sb.root, "repo");
  const env = { ...sb.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { env, encoding: "utf8" }).trim();
  fs.mkdirSync(repo);
  git("init", "-q");
  const commit = (parent, files) => {
    if (parent) git("checkout", "-q", "--detach", parent);
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), text); }
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
    return git("rev-parse", "HEAD");
  };
  const C0 = commit(null, { "README.md": "clean candidate\n", "src/a.mjs": "export const a = 1;\n" });
  const C1 = commit(C0, { "src/leak.mjs": "export const x = 1;\n// tuned for agent-generators\n" });
  git("branch", "leak", C1);
  const first = commit(C0, { "src/b.mjs": "export const b = 2;\n" });
  git("branch", "integration-1", first);
  const second = commit(C0, { "src/c.mjs": "export const c = 3;\n" });
  git("branch", "integration-2", second);
  git("checkout", "-q", "--detach", C0);
  return { repo, C0, C1, git };
}

// ---- v2 study assigned through the CLI ----
function assignV2(sb, name, { studyId, base, taskTexts = ["task one text\n", "task two text\n", "task three text\n"] }) {
  const inputs = path.join(sb.root, "inputs", name);
  fs.mkdirSync(inputs, { recursive: true });
  const protocolDoc = path.join(inputs, "protocol.md");
  fs.writeFileSync(protocolDoc, "evaluation protocol document\n");
  const protocol = { study_id: studyId, hypothesis: "arms differ", primary_metric: "verified delivery", evaluation_protocol: "eval-v1", evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14, missing_measurement_policy: "count as failure", harness_version: "h-1", seed: "00".repeat(32),
    arms: ARMS.map((arm_id) => ({ arm_id, description: DESCRIPTIONS[arm_id], workflow: { models: { executor_model: `m-${arm_id}` }, budgets: { wave_cap: 8 } } })) };
  const tasks = taskTexts.map((text, i) => {
    const task_file = path.join(inputs, `t${i + 1}.md`);
    fs.writeFileSync(task_file, text);
    return { task_id: `t${i + 1}`, block_id: "b1", base_sha: base, task_file };
  });
  fs.writeFileSync(path.join(inputs, "protocol.json"), JSON.stringify(protocol));
  fs.writeFileSync(path.join(inputs, "tasks.json"), JSON.stringify(tasks));
  const studyDir = path.join(sb.root, `study-${name}`);
  const study = ok(cli(sb, "study.mjs", ["assign", path.join(inputs, "protocol.json"), path.join(inputs, "tasks.json"), studyDir])).json();
  return { study, studyDir, studyFile: path.join(studyDir, "study.json"), studyId, inputs,
    archive: (i) => path.join(sb.state, "experiments", studyId, study.episodes[i].episode_id),
    manifestFile: (i) => path.join(studyDir, `${study.episodes[i].episode_id}.experiment.json`) };
}

// A captured closed build: the real captureExperiment over a state shaped like a closed implement run.
function captureBuild(repo, root, { run_id = "i-1", created_at = "2026-01-01T00:00:00.000Z", closed_at = "2026-01-01T01:00:00.000Z", branch = "integration-1", outcome = "complete" } = {}) {
  captureExperiment({ experiment: { root }, run_id, kind: "implement", status: "closed", outcome, created_at, closed_at, revision: 1, repo: repo.repo, base_sha: repo.C0, integration_branch: branch, server_version: "h-1" });
}

const blind = (sb, scenario, i) => ok(cli(sb, "study.mjs", ["blind", scenario.archive(i), scenario.studyFile])).json();
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n"); return file; };
const evaluationFor = (packet, over = {}) => ({
  schema_version: 2, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol, protocol_sha256: packet.protocol_sha256, packet_sha256: packet.packet_sha256,
  final_revisions: packet.final_revisions, patch_sha256: packet.patches.map((p) => p.sha256), verified_delivery: true,
  findings: [
    { id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "judgment", judge: { kind: "human", id: "evaluator-1" } },
    { id: "F2", disposition: "confirmed", severity: "MINOR", basis: "observed", evidence: { command: "npm test", exit_code: 1 } },
  ], evidence: "ran the suite", ...over,
});
const evalArgs = (packetFile, evaluationFile, scenario, i) => ["evaluate", packetFile, evaluationFile, scenario.archive(i), scenario.studyFile];
const observationFiles = (archive) => (fs.existsSync(path.join(archive, "observations")) ? fs.readdirSync(path.join(archive, "observations")) : []);

// A scenario with a fixture repo, a v2 study at C0 and a captured closed build in episode 0.
function built(label, studyId) {
  const sb = sandbox(label);
  const repo = makeRepo(sb);
  const scenario = assignV2(sb, "a", { studyId, base: repo.C0 });
  captureBuild(repo, scenario.archive(0));
  return { sb, repo, scenario, files: path.join(sb.root, "files") };
}

test("P-3.4 a fresh check-candidate process reports the study id in the task text, keeps task_file out of manifests and sees a changed task file", () => {
  const sb = sandbox("p34");
  const repo = makeRepo(sb);
  const studyId = "cli-study-p34";
  const s = assignV2(sb, "a", { studyId, base: repo.C0, taskTexts: [`this task names ${studyId}\n`, "plain task two\n", "plain task three\n"] });
  const episodeOf = (task_id) => s.study.episodes.find((e) => e.task_id === task_id).episode_id;
  const check = (task_id) => cli(sb, "study.mjs", ["check-candidate", s.studyFile, episodeOf(task_id), repo.repo]);

  const leaking = check("t1");
  assert.equal(leaking.status, 1);
  const leak = leaking.json();
  assert.equal(leak.ok, false);
  assert.ok(leak.problems.some((p) => p.kind === "study_metadata" && p.source === "task_text"), JSON.stringify(leak));
  assert.ok(!leaking.stdout.includes(studyId), "the output must not carry the matched string");

  for (const e of s.study.episodes) {
    assert.ok(!fs.readFileSync(path.join(s.studyDir, `${e.episode_id}.experiment.json`), "utf8").includes("task_file"));
    assert.ok(!fs.readFileSync(path.join(sb.state, "experiments", studyId, e.episode_id, "manifest.json"), "utf8").includes("task_file"));
  }

  const clean = check("t2");
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.json().ok, true);
  assert.deepEqual(clean.json().problems, []);
  const taskFile = s.study.episodes.find((e) => e.task_id === "t2").task_file;
  fs.writeFileSync(taskFile, "plain task twO\n"); // one byte changed
  const changed = check("t2");
  assert.equal(changed.status, 1);
  assert.equal(changed.json().ok, false);
  assert.equal(changed.json().problems.length, 1);
  assert.equal(changed.json().problems[0].kind, "task_text_changed");
});

test("P-5.3 evaluate refuses a foreign, tampered or stale packet and records nothing; a packet rebuilt from the archive is recorded once", () => {
  const { sb, repo, scenario, files } = built("p53", "cli-study-p53");
  captureBuild(repo, scenario.archive(1)); // a second episode with its own build and packet
  const own = path.join(sb.root, "state", "experiments"); // the whole archive tree is watched
  const packet0 = blind(sb, scenario, 0), packet1 = blind(sb, scenario, 1);

  // Another episode's packet and its matching evaluation.
  const foreignPacket = writeJson(path.join(files, "foreign-packet.json"), packet1);
  const foreignEval = writeJson(path.join(files, "foreign-eval.json"), evaluationFor(packet1));
  refuses(sb, own, "study.mjs", evalArgs(foreignPacket, foreignEval, scenario, 0), "packet does not match the archive");

  // A body changed under its original packet_sha256, the evaluation copying the changed values.
  const tampered = { ...packet0, final_revisions: packet0.final_revisions.map((r) => ({ ...r, head_sha: "f".repeat(40) })) };
  const tamperedPacket = writeJson(path.join(files, "tampered-packet.json"), tampered);
  const tamperedEval = writeJson(path.join(files, "tampered-eval.json"), evaluationFor(tampered));
  assert.equal(tampered.packet_sha256, packet0.packet_sha256);
  refuses(sb, own, "study.mjs", evalArgs(tamperedPacket, tamperedEval, scenario, 0), "packet does not match the archive");

  // A stale packet: a newer implement run of the same episode closed after the packet was built.
  const stalePacket = writeJson(path.join(files, "stale-packet.json"), packet0);
  const staleEval = writeJson(path.join(files, "stale-eval.json"), evaluationFor(packet0));
  captureBuild(repo, scenario.archive(0), { run_id: "i-0", created_at: "2026-01-02T00:00:00.000Z", closed_at: "2026-01-02T01:00:00.000Z", branch: "integration-2" });
  refuses(sb, own, "study.mjs", evalArgs(stalePacket, staleEval, scenario, 0), "packet does not match the archive");
  assert.equal(observationFiles(scenario.archive(0)).length, 0);

  // A packet rebuilt from the current archive is recorded exactly once.
  const current = blind(sb, scenario, 0);
  assert.notEqual(current.packet_sha256, packet0.packet_sha256);
  const currentPacket = writeJson(path.join(files, "current-packet.json"), current);
  const currentEval = writeJson(path.join(files, "current-eval.json"), evaluationFor(current));
  const before = snapshot(own);
  const run = ok(cli(sb, "study.mjs", evalArgs(currentPacket, currentEval, scenario, 0)));
  const after = snapshot(own);
  assertOnlyAdded(before, after);
  // The observation, plus the evaluation file captured as an evidence blob.
  assert.deepEqual(added(before, after).map((f) => f.replace(/[0-9a-f-]{36}\.json$/, "<uuid>.json").replace(/[0-9a-f]{64}$/, "<blob>")).sort(),
    [path.join(path.relative(own, scenario.archive(0)), "blobs", "<blob>"), path.join(path.relative(own, scenario.archive(0)), "observations", "<uuid>.json")].sort());
  const names = observationFiles(scenario.archive(0));
  assert.equal(names.length, 1);
  const recorded = JSON.parse(fs.readFileSync(path.join(scenario.archive(0), "observations", names[0]), "utf8"));
  assert.equal(recorded.kind, "evaluation");
  assert.equal(recorded.data.packet_sha256, current.packet_sha256);
  assert.equal(run.json().id, recorded.id);
});

test("P-5.4 a schema-1 packet and evaluation against a v2 archive are refused with no observation", () => {
  const { sb, scenario, files } = built("p54", "cli-study-p54");
  const packet1 = blindEpisode(scenario.archive(0)); // the v1 shape
  assert.equal(packet1.schema_version, 1);
  const v1Eval = { schema_version: 1, evaluator_id: packet1.evaluator_id, protocol: packet1.evaluation_protocol, important_defects: 1, verified_delivery: true, final_revisions: packet1.final_revisions, evidence: "ran the suite" };
  const v1PacketFile = writeJson(path.join(files, "v1-packet.json"), packet1), v1EvalFile = writeJson(path.join(files, "v1-eval.json"), v1Eval);
  refuses(sb, sb.state, "study.mjs", evalArgs(v1PacketFile, v1EvalFile, scenario, 0), "a v2 archive needs a schema 2 evaluation");
  // A schema 2 packet with a schema 1 evaluation is refused the same way.
  const packet2 = blind(sb, scenario, 0);
  const packet2File = writeJson(path.join(files, "v2-packet.json"), packet2);
  refuses(sb, sb.state, "study.mjs", evalArgs(packet2File, v1EvalFile, scenario, 0), "a v2 archive needs a schema 2 evaluation");
  assert.equal(observationFiles(scenario.archive(0)).length, 0);
});

test("P-5.5 the current packet with a wrong packet_sha256 or one wrong patch_sha256 is refused as bound to a different artifact", () => {
  const { sb, scenario, files } = built("p55", "cli-study-p55");
  const packet = blind(sb, scenario, 0);
  assert.ok(packet.patches.length >= 1);
  const packetFile = writeJson(path.join(files, "packet.json"), packet);
  const flip = (hex) => (hex[0] === "0" ? "1" : "0") + hex.slice(1);
  const wrongPacketHash = writeJson(path.join(files, "wrong-packet-hash.json"), evaluationFor(packet, { packet_sha256: flip(packet.packet_sha256) }));
  const wrongPatchHash = writeJson(path.join(files, "wrong-patch-hash.json"), evaluationFor(packet, { patch_sha256: packet.patches.map((p, i) => (i === 0 ? flip(p.sha256) : p.sha256)) }));
  for (const evaluationFile of [wrongPacketHash, wrongPatchHash]) refuses(sb, sb.state, "study.mjs", evalArgs(packetFile, evaluationFile, scenario, 0), BOUND);
  assert.equal(observationFiles(scenario.archive(0)).length, 0);
});

test("P-5.6 evaluate against a missing, invalid or incomplete archive manifest says the manifest is unreadable and writes nothing", () => {
  const sb = sandbox("p56");
  const files = path.join(sb.root, "files");
  const packet = { schema_version: 1, evaluator_id: "ev-1", task_id: "t1", base_sha: "abc", evaluation_protocol: "eval-v1", delivered: false, final_revisions: [], patches: [], missing: ["final artifact missing"] };
  const evaluation = { schema_version: 1, evaluator_id: "ev-1", protocol: "eval-v1", important_defects: 0, verified_delivery: false, final_revisions: [], evidence: "checked" };
  const packetFile = writeJson(path.join(files, "packet.json"), packet), evaluationFile = writeJson(path.join(files, "evaluation.json"), evaluation);
  const archives = {
    missing: null,
    "invalid-json": "{ not json",
    "missing-fields": JSON.stringify({ schema_version: 1, episode_id: "ep-1", task_id: "t1", hypothesis: "h", primary_metric: "m", evaluation_protocol: "eval-v1", assignment_method: "x", workflow: {} }),
  };
  for (const [name, manifest] of Object.entries(archives)) {
    const archive = path.join(sb.root, `archive-${name}`);
    fs.mkdirSync(archive);
    if (manifest !== null) fs.writeFileSync(path.join(archive, "manifest.json"), manifest);
    refuses(sb, archive, "study.mjs", ["evaluate", packetFile, evaluationFile, archive], "archive manifest unreadable");
  }
});

test("P-9.5 v1 analyze gives an evaluated row confirmed_by_basis unknown and an unevaluated row null", () => {
  const sb = sandbox("p95");
  const inputs = path.join(sb.root, "inputs");
  const protocol = { study_id: "cli-study-p95", hypothesis: "reduced review keeps delivery", primary_metric: "verified delivery", evaluation_protocol: "eval-v1", evaluation_window_days: 14,
    missing_measurement_policy: "count as failure", harness_version: "h-1", workflow: { executor: "x" } };
  const tasks = [{ task_id: "t1", pair_id: "p1", base_sha: "abc" }, { task_id: "t2", pair_id: "p1", base_sha: "abc" }];
  const protocolFile = writeJson(path.join(inputs, "protocol.json"), protocol), tasksFile = writeJson(path.join(inputs, "tasks.json"), tasks);
  const studyDir = path.join(sb.root, "study");
  const study = ok(cli(sb, "study.mjs", ["assign", protocolFile, tasksFile, studyDir])).json();
  assert.equal(study.schema_version, 1);
  const archive = (i) => path.join(sb.state, "experiments", "cli-study-p95", study.episodes[i].episode_id);
  const packet = ok(cli(sb, "study.mjs", ["blind", archive(0)])).json();
  assert.equal(packet.schema_version, 1);
  const evaluation = { schema_version: 1, evaluator_id: packet.evaluator_id, protocol: "eval-v1", important_defects: 2, verified_delivery: false, final_revisions: packet.final_revisions, evidence: "reviewed the delivery" };
  ok(cli(sb, "study.mjs", ["evaluate", writeJson(path.join(inputs, "packet.json"), packet), writeJson(path.join(inputs, "evaluation.json"), evaluation), archive(0)]));
  const analysis = ok(cli(sb, "study.mjs", ["analyze", path.join(studyDir, "study.json")])).json();
  const row = (i) => analysis.episodes.find((e) => e.episode_id === study.episodes[i].episode_id);
  assert.deepEqual(row(0).confirmed_by_basis, { observed: 0, judgment: 0, unknown: 2 });
  assert.equal(row(1).confirmed_by_basis, null);
  assert.equal(row(1).important_defects, null);
});

test("P-9.6 evaluate on a v2 archive names the finding whose basis is incomplete and accepts a model judge without a model", () => {
  const { sb, scenario, files } = built("p96", "cli-study-p96");
  const packet = blind(sb, scenario, 0);
  const packetFile = writeJson(path.join(files, "packet.json"), packet);
  const bad = (finding) => writeJson(path.join(files, `${finding.id}.json`), evaluationFor(packet, { findings: [finding] }));
  const f1 = bad({ id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "observed" });
  const f2 = bad({ id: "F2", disposition: "confirmed", severity: "MAJOR", basis: "judgment" });
  refuses(sb, sb.state, "study.mjs", evalArgs(packetFile, f1, scenario, 0), "F1");
  refuses(sb, sb.state, "study.mjs", evalArgs(packetFile, f2, scenario, 0), "F2");
  assert.equal(observationFiles(scenario.archive(0)).length, 0);
  const judge = { kind: "model", id: "judge-1" };
  const good = writeJson(path.join(files, "good.json"), evaluationFor(packet, { findings: [
    { id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "judgment", judge },
    { id: "F2", disposition: "false_positive", severity: "MINOR", basis: "judgment", judge },
  ] }));
  ok(cli(sb, "study.mjs", evalArgs(packetFile, good, scenario, 0)));
  assert.equal(observationFiles(scenario.archive(0)).length, 1);
});

// ---- the lifecycle (P-13.1 and P-13.2 share one run) ----
let lifecycleRun;
function lifecycle() {
  if (!lifecycleRun) {
    try { const sb = sandbox("life"); lifecycleRun = { value: runLifecycle(sb, makeRepo(sb)) }; }
    catch (error) { lifecycleRun = { error }; }
  }
  if (lifecycleRun.error) throw lifecycleRun.error;
  return lifecycleRun.value;
}

const sourceRoot = (() => { try { return execFileSync("git", ["-C", here, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } })();
const gitStatus = (dir, ...extra) => { try { return execFileSync("git", ["-C", dir, "--no-optional-locks", "status", "--porcelain", ...extra], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; } };
// The source checkout is shared with test files running in parallel, which create and remove untracked paths of their own
// (the guard-record tests' .guard-* directories). So the source check compares tracked files only, and looks in the untracked
// listing for exactly the paths this lifecycle could have written: its study, archive, packet, evaluation and state names.
const sourceTracked = () => (sourceRoot ? gitStatus(sourceRoot, "--untracked-files=no") : null);
const lifecycleNames = ["study.json", "packet.json", "evaluation.json", "manifest.json", "cli-life-alpha", "cli-life-beta", "study-alpha", "study-beta", "study-cli-life-", ".experiment.json", "experiments"];
const sourceStrays = (names) => {
  const out = sourceRoot ? gitStatus(sourceRoot, "--untracked-files=all") : null;
  if (out === null) return null;
  return out.split("\n").filter((line) => line.startsWith("?? ") && names.some((n) => line.includes(n)));
};

function runLifecycle(sb, repo) {
  // Setup: inputs, both study inputs and the decision observation are written before the first listing.
  const inputsA = assignInputs(sb, "alpha", "cli-life-alpha", repo.C0);
  const inputsB = assignInputs(sb, "beta", "cli-life-beta", repo.C1);
  const decision = writeJson(path.join(sb.root, "inputs", "decision.json"), { kind: "decision", source: "operator", data: { type: "finding_rejected", rationale: "duplicate of F-2", evidence_ids: ["E-1"], alternatives_rejected: ["adopt"], decided_by: { kind: "operator", id: "operator" }, basis: "judgment", judge: { kind: "human", id: "operator" } } });
  const dirA = path.join(sb.root, "study-alpha"), dirB = path.join(sb.root, "study-beta");
  const setup = snapshot(sb.root);
  const repoFiles = [...snapshot(repo.repo).keys()].sort();
  const repoStatus = gitStatus(repo.repo);
  const sourceStatus = sourceTracked();

  let current = setup;
  const step = (fn) => { const result = fn(); const next = snapshot(sb.root); assertOnlyAdded(current, next); current = next; return result; };
  const run = (script, args) => step(() => cli(sb, script, args));

  const assignA = run("study.mjs", ["assign", inputsA.protocol, inputsA.tasks, dirA]);
  const assignB = run("study.mjs", ["assign", inputsB.protocol, inputsB.tasks, dirB]);
  ok(assignA); ok(assignB);
  const studyA = assignA.json(), studyB = assignB.json();
  const archive = (study, studyId, i) => path.join(sb.state, "experiments", studyId, study.episodes[i].episode_id);
  const fileA = path.join(dirA, "study.json"), fileB = path.join(dirB, "study.json");

  const checkClean = run("study.mjs", ["check-candidate", fileA, studyA.episodes[0].episode_id, repo.repo]);
  const checkLeak = run("study.mjs", ["check-candidate", fileB, studyB.episodes[0].episode_id, repo.repo]);

  step(() => captureBuild(repo, archive(studyA, "cli-life-alpha", 0)));
  const observe = run("experiment.mjs", ["observe", path.join(dirA, `${studyA.episodes[0].episode_id}.experiment.json`), decision]);
  const blindRun = run("study.mjs", ["blind", archive(studyA, "cli-life-alpha", 0), fileA]);
  const packet = JSON.parse(blindRun.stdout);
  const packetFile = path.join(dirA, "packet.json"), evaluationFile = path.join(dirA, "evaluation.json");
  const evaluation = evaluationFor(packet);
  step(() => { fs.writeFileSync(packetFile, JSON.stringify(packet, null, 2) + "\n"); fs.writeFileSync(evaluationFile, JSON.stringify(evaluation, null, 2) + "\n"); });
  const evaluate = run("study.mjs", ["evaluate", packetFile, evaluationFile, archive(studyA, "cli-life-alpha", 0), fileA]);
  const analyze = run("study.mjs", ["analyze", fileA]);

  return { setup, final: current, studyA, studyB, dirA, dirB, checkClean, checkLeak, observe, blindRun, evaluate, analyze, evaluation, packet, repo, repoFiles, repoStatus, sourceStatus,
    repoFilesAfter: [...snapshot(repo.repo).keys()].sort(), repoStatusAfter: gitStatus(repo.repo), sourceStatusAfter: sourceTracked(),
    sourceStrays: sourceStrays([...lifecycleNames, path.basename(sb.root), sb.home, sb.state, studyA.episodes[0].episode_id, studyB.episodes[0].episode_id]) };
}

function assignInputs(sb, name, studyId, base) {
  const inputs = path.join(sb.root, "inputs", name);
  fs.mkdirSync(inputs, { recursive: true });
  const protocolDoc = path.join(inputs, "protocol.md");
  fs.writeFileSync(protocolDoc, "evaluation protocol document\n");
  const protocol = { study_id: studyId, hypothesis: "arms differ", primary_metric: "verified delivery", evaluation_protocol: "eval-v1", evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14, missing_measurement_policy: "count as failure", harness_version: "h-1", seed: "00".repeat(32),
    arms: ARMS.map((arm_id) => ({ arm_id, description: DESCRIPTIONS[arm_id], workflow: { models: { executor_model: `m-${arm_id}` }, budgets: { wave_cap: 8 } } })) };
  const tasks = [1, 2, 3].map((i) => {
    const task_file = path.join(inputs, `t${i}.md`);
    fs.writeFileSync(task_file, `task ${i} text\n`);
    return { task_id: `t${i}`, block_id: "b1", base_sha: base, task_file };
  });
  return { protocol: writeJson(path.join(inputs, "protocol.json"), protocol), tasks: writeJson(path.join(inputs, "tasks.json"), tasks) };
}

test("P-13.1 one lifecycle runs end to end and writes only inside the study directories and the studies' archives", () => {
  const r = lifecycle();
  ok(r.checkClean); assert.equal(r.checkClean.json().ok, true);
  assert.equal(r.checkLeak.status, 1);
  const leak = r.checkLeak.json();
  assert.equal(leak.ok, false);
  assert.ok(leak.problems.some((p) => p.kind === "study_metadata" && p.path === "src/leak.mjs" && p.line === 2), r.checkLeak.stdout);
  assert.ok(!r.checkLeak.stdout.includes("agent-generators"), "the output must not carry the arm id");
  ok(r.observe); ok(r.blindRun); ok(r.evaluate); ok(r.analyze);

  // Every new file is one of the permitted records; the sandbox holds nothing else new.
  const sb = { root: path.dirname(r.dirA) };
  const archiveDirs = (study, studyId) => study.episodes.map((e) => path.join("state", "experiments", studyId, e.episode_id));
  const permitted = [];
  const exact = (rel) => permitted.push((p) => p === rel);
  for (const [dir, study, studyId, own] of [[r.dirA, r.studyA, "cli-life-alpha", ["packet.json", "evaluation.json"]], [r.dirB, r.studyB, "cli-life-beta", []]]) {
    const rel = path.relative(sb.root, dir);
    exact(path.join(rel, "study.json"));
    for (const e of study.episodes) exact(path.join(rel, `${e.episode_id}.experiment.json`));
    for (const name of own) exact(path.join(rel, name));
    for (const a of archiveDirs(study, studyId)) {
      exact(path.join(a, "manifest.json"));
      permitted.push((p) => p.startsWith(a + path.sep) && /^runs\/[^/]+\/\d+-[^/]+\.json$/.test(p.slice(a.length + 1)));
      permitted.push((p) => p.startsWith(a + path.sep) && /^blobs\/[0-9a-f]{64}$/.test(p.slice(a.length + 1)));
      permitted.push((p) => p.startsWith(a + path.sep) && /^observations\/[0-9a-f-]{36}\.json$/.test(p.slice(a.length + 1)));
    }
  }
  const fresh = added(r.setup, r.final);
  const stray = fresh.filter((p) => !permitted.some((ok) => ok(p)));
  assert.deepEqual(stray, [], "files outside the permitted records");
  // Expected content of the run: both rosters and manifests, the captured build, the decision and the evaluation.
  assert.equal(fresh.filter((p) => p.endsWith("manifest.json")).length, 6);
  assert.equal(fresh.filter((p) => p.endsWith(".experiment.json")).length, 6);
  assert.equal(fresh.filter((p) => /\/runs\//.test(p)).length, 1);
  assert.equal(fresh.filter((p) => /\/blobs\//.test(p)).length, 2); // the captured patch and the evaluation file kept as evidence
  assert.equal(fresh.filter((p) => /\/observations\//.test(p)).length, 2);
  assert.ok(!fresh.some((p) => path.dirname(p) === path.join("state", "experiments", "cli-life-alpha")), "nothing directly under the study's archive directory");

  // The fixture repo and the source checkout are untouched.
  assert.deepEqual(r.repoFilesAfter, r.repoFiles);
  assert.equal(r.repoStatusAfter, r.repoStatus);
  assert.equal(r.repoStatus, "");
  assert.equal(r.sourceStatusAfter, r.sourceStatus);
  assert.deepEqual(r.sourceStrays ?? [], [], "the lifecycle left an untracked path in the source checkout");
});

test("P-13.2 the lifecycle's analysis has one row per roster episode and the evaluated episode's defect count equals the evaluation's", () => {
  const r = lifecycle();
  const analysis = r.analyze.json();
  assert.equal(analysis.schema_version, 2);
  assert.deepEqual(analysis.episodes.map((e) => e.episode_id), r.studyA.episodes.map((e) => e.episode_id));
  assert.deepEqual(Object.keys(analysis.arms).sort(), [...ARMS].sort());
  const expected = r.evaluation.findings.filter((f) => f.disposition === "confirmed" && ["CRITICAL", "MAJOR"].includes(f.severity)).length;
  assert.equal(expected, 1);
  const row = analysis.episodes.find((e) => e.episode_id === r.studyA.episodes[0].episode_id);
  assert.equal(row.confirmed_important_defects, expected);
  assert.equal(row.decisions.length, 1);
  for (const other of analysis.episodes.filter((e) => e !== row)) assert.equal(other.confirmed_important_defects, null);
});

test("P-13.3 blind of a v2 archive without the study record is refused and prints no packet", () => {
  const { sb, scenario } = built("p133", "cli-study-p133");
  const run = cli(sb, "study.mjs", ["blind", scenario.archive(0)]);
  assert.notEqual(run.status, 0);
  assert.ok(run.stderr.includes("a v2 archive needs its study.json"), run.stderr);
  assert.equal(run.stdout, "");
});
