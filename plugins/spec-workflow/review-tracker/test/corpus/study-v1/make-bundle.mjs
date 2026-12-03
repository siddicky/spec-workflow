#!/usr/bin/env node
// Generates archive.bundle.json, the historical (study schema 1) fixture of PD-13. Run it once, with the base revision's code:
//   node test/corpus/study-v1/make-bundle.mjs
// It loads bin/study.mjs, bin/experiment.mjs and server/experiment.mjs of the base revision with `git show` into a temporary directory,
// and with that code assigns protocol.json and tasks.json, captures synthetic closed builds, records v1 evaluations and enrolls
// standalone-manifest.json. The committed output is what test/study-compat.test.mjs reads; the test never runs this file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

const BASE = "510b1c9d1192236dc29383ac121e2623e989f67b";
const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.resolve(here, "../../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt-study-v1-bundle-"));
process.env.REVIEW_TRACKER_NO_FSYNC = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(tmp, "state");

// The base revision's code, outside the checkout.
for (const file of ["bin/study.mjs", "bin/experiment.mjs", "server/experiment.mjs"]) {
  const out = path.join(tmp, "base", file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, execFileSync("git", ["-C", tracker, "show", `${BASE}:./${file}`], { maxBuffer: 1 << 26 }));
}
const study = await import(pathToFileURL(path.join(tmp, "base/bin/study.mjs")));
const experiment = await import(pathToFileURL(path.join(tmp, "base/server/experiment.mjs")));

const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const put = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n"); };
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const stateDir = process.env.REVIEW_TRACKER_STATE_DIR;
const root = (s, e) => path.join(stateDir, "experiments", s, e);

// A repository whose integration branch holds one change over its base commit.
function makeRepo(name, { integrate }) {
  const repo = path.join(tmp, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  put(path.join(repo, "README.md"), "base\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const base_sha = git(repo, "rev-parse", "HEAD");
  if (integrate) {
    git(repo, "checkout", "-q", "-b", "integration");
    put(path.join(repo, "feature.txt"), "delivered work\n");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "feature");
  }
  return { repo, base_sha };
}

// ---- the v1 study: assign with the base code
const assigned = study.assignStudy(read(path.join(here, "protocol.json")), read(path.join(here, "tasks.json")), path.join(tmp, "study"));
const [delivered, aborted] = assigned.episodes;
const experimentOf = (episode) => ({ root: root(assigned.protocol.study_id, episode.episode_id) });
const settings = { executor: "codex", executor_model: "gpt-5", executor_effort: "low", attester: "claude", attester_effort: "xhigh", gate_lanes: ["codex:verify@low"], wave_cap: 4, lane_iter_cap: 3, max_lanes: 2, executor_timeout_sec: 1800 };

// One delivered build: a captured patch, an executor call with provider usage, and a human intervention.
{
  const { repo, base_sha } = makeRepo("delivered-repo", { integrate: true });
  const out = path.join(tmp, "work", "delivered", "lane-1");
  put(path.join(out, "prompt.md"), "implement the step\n");
  put(path.join(out, "result.json"), { phase: "green", iter: 1, executor_started_at: "2026-01-05T10:01:00.000Z", executor_finished_at: "2026-01-05T10:06:00.000Z", executor_exit: 0 });
  put(path.join(out, "executor.err"), `# codex model=gpt-5 effort=low\nSPEC_FLOW_TELEMETRY ${JSON.stringify({ usage: { input_tokens: 1200, output_tokens: 300 }, reported_cost_usd: 0.12 })}\n`);
  const state = { schema_version: 1, run_id: "build-delivered", kind: "implement", status: "running", revision: 0, experiment: experimentOf(delivered), base_dir: path.join(tmp, "work", "delivered"),
    created_at: "2026-01-05T10:00:00.000Z", server_version: "1.13.0", review_policy: delivered.arm, ...settings, repo, base_sha, integration_branch: "integration", waves: [], remote_incidents: [],
    lanes: [{ id: "L-1", out_dir: out, prompt_file: path.join(out, "prompt.md"), attempt_id: "attempt-1", assigned_at: "2026-01-05T10:00:30.000Z", current_iter: 1, phase: "green", status: "done" }] };
  experiment.captureExperiment(state);
  experiment.captureExperiment({ ...state, status: "closed", revision: 1, outcome: "complete", closed_at: "2026-01-05T10:30:00.000Z", waves: [{ verification_attempts: [{ ok: true }] }] });
  experiment.recordObservation(experimentOf(delivered), { kind: "intervention", source: "operator", data: { description: "unblocked a merge conflict", duration_sec: 120 } });
}

// One aborted build: no integration branch, so its patch is unavailable. Its wave cap departs from the protocol.
{
  const { repo, base_sha } = makeRepo("aborted-repo", { integrate: false });
  const state = { schema_version: 1, run_id: "build-aborted", kind: "implement", status: "closed", revision: 3, experiment: experimentOf(aborted), base_dir: path.join(tmp, "work", "aborted"),
    created_at: "2026-01-06T09:00:00.000Z", closed_at: "2026-01-06T09:20:00.000Z", outcome: "aborted", server_version: "1.13.0", review_policy: aborted.arm, ...settings, wave_cap: 2,
    repo, base_sha, integration_branch: "integration", waves: [{ verification_attempts: [{ ok: false }, { ok: false }] }], remote_incidents: [], lanes: [] };
  experiment.captureExperiment(state);
}
// The other two episodes stay enrolled with no run.

// The v1 packet and evaluation of the delivered episode: blind with the base code, evaluate by hand, record as an external observation.
const packet = study.blindEpisode(experimentOf(delivered).root);
const evaluation = { schema_version: 1, evaluator_id: delivered.evaluator_id, protocol: assigned.protocol.evaluation_protocol, important_defects: 1, verified_delivery: true,
  final_revisions: packet.final_revisions, evidence: "Ran the delivered patch against the task's acceptance script; one important defect, a missing null check in feature.txt handling." };
put(path.join(tmp, "inputs", "packet.json"), packet);
put(path.join(tmp, "inputs", "evaluation.json"), evaluation);
experiment.recordObservation(experimentOf(delivered), { kind: "evaluation", source: "external", data: study.validateEvaluation(packet, evaluation), evidence_files: [path.join(tmp, "inputs", "evaluation.json")] });

// ---- the standalone episode: committed manifest, one captured review run
{
  const manifestFile = path.join(here, "standalone-manifest.json");
  const enrolled = experiment.enrollExperiment(manifestFile, stateDir);
  const dir = path.join(tmp, "work", "standalone");
  const task = { attempt_id: "review-attempt-1", assigned_at: "2026-01-07T08:00:00.000Z", prompt_file: path.join(dir, "prompt.md"), err_file: path.join(dir, "lane-a.err") };
  put(task.prompt_file, "review the change\n");
  put(task.err_file, `# claude model=claude-opus-4-1 effort=high\nSPEC_FLOW_TELEMETRY ${JSON.stringify({ usage: { input_tokens: 900, output_tokens: 150 }, reported_cost_usd: 0.2 })}\n`);
  const state = { schema_version: 1, run_id: "review-standalone", kind: "review", status: "open", revision: 0, experiment: enrolled, base_dir: dir, cycle: 1, created_at: "2026-01-07T08:00:00.000Z", server_version: "1.13.0",
    lanes: { "lane-a": { role: "reviewer", task, results: [] } } };
  experiment.captureExperiment(state);
  experiment.captureExperiment({ ...state, revision: 1, lanes: { "lane-a": { role: "reviewer", task: null, results: [{ cycle: 1, task, returned_at: "2026-01-07T08:05:00.000Z", verdict: "approved" }] } } });
  experiment.recordObservation(enrolled, { kind: "checkpoint", source: "operator", data: { note: "review finished" } });
}

// ---- bundle: every file of the study directory, the state directory and the evaluator inputs, as base64
const files = {};
const walk = (dir, prefix) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name), rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) walk(full, rel); else files[rel] = fs.readFileSync(full).toString("base64");
  }
};
walk(path.join(tmp, "study"), "study");
walk(stateDir, "state");
walk(path.join(tmp, "inputs"), "inputs");
fs.writeFileSync(path.join(here, "archive.bundle.json"), JSON.stringify({ generated_by: BASE, files }, null, 2) + "\n");
fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`wrote archive.bundle.json (${Object.keys(files).length} files)\n`);
