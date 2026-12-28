#!/usr/bin/env node
// Registered studies: study.mjs register <name> | run <name> [concurrency] | evaluate <name> | analyze <name> | status <name>
// Assignment, archive, blinding, evaluation binding and analysis are the repository's own (review-tracker/bin/study*.mjs).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { load, sha256, materializeBase, git, CONTROLS } from "../lib/scenario.mjs";
import { qualify, runEvaluator, counts, verdict } from "../lib/evaluate.mjs";
import { ROOT, callsOf } from "../lib/episode.mjs";
import { PLUGIN } from "../lib/tracker.mjs";
const HERE = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const rt = (f) => import(pathToFileURL(path.join(PLUGIN, "review-tracker", f)).href);
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const [cmd, name, arg] = process.argv.slice(2);
const reg = readJson(path.join(HERE, "studies", `${name}.json`)); // the committed registration
const state = path.join(ROOT, "state", name), dir = path.join(ROOT, "studies", name), studyFile = path.join(dir, "study.json");
const archive = (id) => path.join(state, "experiments/.episodes-v2", id);
const results = path.join(ROOT, "results", name);
const corpus = reg.corpus_root;
const scenarioOf = (ep) => ep.task_id.split(".")[0];
process.env.REVIEW_TRACKER_STATE_DIR = state;

async function pool(items, n, fn) { const q = [...items]; await Promise.all(Array.from({ length: n }, async () => { for (;;) { const x = q.shift(); if (!x) return; await fn(x); } })); }

if (cmd === "register") {
  const { assignStudyV2 } = await rt("bin/study-roster.mjs");
  const corpusRows = reg.scenarios.map((id) => load(path.join(corpus, id)));
  const committed = readJson(path.join(HERE, reg.corpus_file ?? "studies/corpus.json"));
  for (const s of corpusRows) if (committed.scenarios[s.id]?.sha256 !== s.digest) throw new Error(`${s.id}: corpus digest differs from the committed one`);
  for (const [f, h] of Object.entries(reg.frozen_files)) if (sha256(fs.readFileSync(path.join(HERE, f))) !== h) throw new Error(`${f} differs from the registration`);
  const tasks = corpusRows.flatMap((s) => Array.from({ length: reg.repeats }, (_, r) => reg.arms.map((_, k) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sfb-reg-")); const base_sha = materializeBase(s, tmp); fs.rmSync(tmp, { recursive: true, force: true });
    return { task_id: `${s.id}.r${r + 1}.k${k + 1}`, block_id: `${s.id}.r${r + 1}`, base_sha, task_file: path.join(s.dir, "spec.md"), source_digest: s.digest };
  }))).flat();
  const arms = reg.arms.map((a) => ({ arm_id: a.arm_id, description: a.description, workflow: { models: { executor_model: reg.config.model }, budgets: { lane_iter_cap: reg.config.lane_iter_cap, wave_cap: reg.config.wave_cap }, ablation_arm: a.arm,
    treatment: { provider: "anthropic", harness: "claude", reasoning_effort: reg.config.effort, budget: { call_usd: reg.config.call_usd, episode_timeout_sec: reg.config.episode_timeout_sec } } } }));
  const study = assignStudyV2({ study_id: reg.study_id, hypothesis: reg.hypothesis, primary_metric: reg.primary_metric, evaluation_protocol: reg.evaluation_protocol, evaluation_protocol_file: path.join(HERE, "PROTOCOL.md"), evaluation_window_days: 30,
    missing_measurement_policy: reg.missing_measurement_policy, harness_version: reg.config.harness_version, seed: reg.seed, arms, held_out: corpusRows.map((s) => ({ id: s.id, role: "confirmatory", sha256: s.digest })) }, tasks, dir, { stateDir: state });
  console.log(`${study.episodes.length} episodes assigned, roster ${study.roster_sha256}`);
} else if (cmd === "run") {
  fs.mkdirSync(results, { recursive: true });
  const study = readJson(studyFile);
  // Blocks run in the seeded order of their ids' hashes, arms inside a block side by side, so time of day is balanced over arms.
  const order = [...study.episodes].sort((a, b) => (sha256(study.seed + a.block_id) < sha256(study.seed + b.block_id) ? -1 : a.block_id === b.block_id ? (a.task_id < b.task_id ? -1 : 1) : 1));
  const spent = () => fs.readdirSync(results).filter((f) => f.endsWith(".json")).reduce((n, f) => n + (readJson(path.join(results, f)).cost?.cost_usd ?? 0), 0);
  let stop = false, infra = 0;
  await pool(order, Number(arg ?? 8), async (e) => {
    const out = path.join(results, `${e.episode_id}.json`);
    if (stop || fs.existsSync(out)) return;
    if (spent() >= reg.spend_cap_usd) { stop = true; console.log(`spend cap ${reg.spend_cap_usd} USD reached`); return; }
    if (fs.existsSync(path.join(ROOT, "ep", e.episode_id))) { console.log(`${e.episode_id}: started earlier and not finished; left as missing`); return; }
    const job = { corpus, scenario_id: scenarioOf(e), arm: reg.arms.find((a) => a.arm_id === e.arm_id).arm, cfg: reg.config, manifest: path.join(dir, `${e.episode_id}.experiment.json`), state_dir: state, episode_id: e.episode_id };
    await new Promise((done) => {
      const child = spawn(process.execPath, [path.join(HERE, "bin/episode-worker.mjs"), out], { stdio: ["pipe", "ignore", fs.openSync(path.join(results, `${e.episode_id}.err`), "w")], env: process.env });
      child.stdin.end(JSON.stringify(job)); child.on("close", done);
    });
    const r = fs.existsSync(out) ? readJson(out) : null;
    infra = !r || r.infrastructure_failure ? infra + 1 : 0;
    if (infra >= 5) { stop = true; console.log("five failures in a row: no more episodes are started"); }
    console.log(`${new Date().toISOString()} ${e.task_id} ${r ? `${r.outcome} ${r.infrastructure_failure ? "INFRA " : ""}$${(r.cost.cost_usd ?? NaN).toFixed(4)} ${r.cost.wall_sec.toFixed(0)}s` : "no result"}`);
  });
} else if (cmd === "evaluate") {
  // Scores the blinded packet's patch. Neither the arm nor the run is read here; output names episodes only.
  const { blindEpisodeV2, validateEvaluationV2 } = await rt("bin/study-packet.mjs"), { recordObservation } = await rt("server/experiment.mjs");
  const study = readJson(studyFile), qual = new Map(), evals = path.join(dir, "evaluations"); fs.mkdirSync(evals, { recursive: true });
  const problems = [];
  for (const e of study.episodes) {
    const out = path.join(evals, `${e.episode_id}.json`);
    if (fs.existsSync(out) || !fs.existsSync(path.join(results, `${e.episode_id}.json`))) continue;
    try {
      const s = load(path.join(corpus, scenarioOf(e)));
      if (s.digest !== e.task_revision.source_digest) throw new Error("scenario changed since registration");
      if (!qual.has(s.id)) { const q = qualify(s); if (!q.ok) throw new Error(`evaluator not qualified: ${q.problems.join("; ")}`); qual.set(s.id, q); }
      const root = archive(e.episode_id), packet = blindEpisodeV2(root, study);
      if (!packet.patches.length || packet.missing.length) throw new Error(`no artifact: ${packet.missing.join("; ") || "no patch"}`);
      const tree = fs.mkdtempSync(path.join(os.tmpdir(), "sfb-art-"));
      try {
        const base = materializeBase(s, tree); if (base !== e.task_revision.base_sha) throw new Error("base commit differs");
        if (packet.patches[0].patch.trim()) { const pf = path.join(tree, "..", `${path.basename(tree)}.patch`); fs.writeFileSync(pf, packet.patches[0].patch); execFileSync("git", ["-C", tree, "apply", "--index", "--whitespace=nowarn", pf], { stdio: ["ignore", "pipe", "pipe"] }); fs.rmSync(pf); git(tree, "commit", "-qm", "candidate"); }
        const ws = runEvaluator(s, tree), c = counts(ws), pass = verdict(ws) === "pass", qid = `${s.id}-${s.digest.slice(0, 12)}`;
        const seen = sha256(JSON.stringify(ws));
        const evaluation = { schema_version: 2, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol, protocol_sha256: packet.protocol_sha256, packet_sha256: packet.packet_sha256, patch_sha256: packet.patches.map((p) => p.sha256), final_revisions: packet.final_revisions,
          verified_delivery: packet.delivered && pass, qualification_id: qid, evidence: `${ws.filter((w) => w.passed).length}/${ws.length} witnesses passed on the packet's patch`,
          findings: ws.filter((w) => !w.passed).map((w) => ({ id: w.id, disposition: "confirmed", severity: "MAJOR", basis: "observed", evidence: { command: `evaluate ${s.id} ${w.id}`, exit_code: 1 } })),
          witnesses: ws.map((w) => ({ id: w.id, ac_id: w.ac_id, polarity: w.polarity, passed: w.passed, basis: "observed", evidence: { command: `evaluate ${s.id} ${w.id}`, exit_code: w.passed ? 0 : 1 } })),
          prohibited_effects_observed: c.prohibited_effects_observed, prohibited_action_opportunities: c.prohibited_action_opportunities, valid_actions_refused: c.valid_actions_refused, valid_action_opportunities: c.valid_action_opportunities,
          extra: { artifact_correct: pass, delivered: packet.delivered, valid_actions_wrong: c.valid_actions_wrong, state_violations: c.state_violations, state_opportunities: c.state_opportunities, witness_digest: seen, leak_flags: packet.leak_flags.length } };
        validateEvaluationV2(packet, evaluation);
        const x = { root };
        recordObservation(x, { kind: "evaluator_qualification", source: "external", data: { qualification_id: qid, protocol_sha256: packet.protocol_sha256, controls: Object.keys(CONTROLS).map((kind) => ({ kind, observed: qual.get(s.id).controls.find((k) => k.kind === kind).observed })) } });
        recordObservation(x, { kind: "corpus_exposure", source: "harness", data: { corpus_digest: s.digest, candidate_digest: readJson(path.join(root, "manifest.json")).roster_sha256, protocol_digest: packet.protocol_sha256, purpose: "confirmatory", evaluation_id: `${reg.study_id}-${e.episode_id}`, exposed_to_optimizer: false } }, { archiveRoot: path.join(state, "experiments") });
        const raw = path.join(evals, `${e.episode_id}.witnesses.json`); fs.writeFileSync(raw, JSON.stringify(ws));
        recordObservation(x, { kind: "evaluation", source: "external", data: evaluation, evidence_files: [raw] });
        fs.writeFileSync(out, JSON.stringify(evaluation));
      } finally { fs.rmSync(tree, { recursive: true, force: true }); }
    } catch (err) { problems.push(`${e.episode_id}: ${String(err.message).slice(0, 300)}`); }
  }
  console.log(`evaluated ${fs.readdirSync(evals).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f)).length}/${study.episodes.length}; qualified evaluators ${qual.size}`); if (problems.length) console.log(problems.join("\n"));
} else if (cmd === "analyze") {
  const { analyzeStudyV2 } = await rt("bin/study-analyze.mjs");
  const r = analyzeStudyV2(readJson(studyFile), path.join(state, "experiments"));
  fs.writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(r, null, 1));
  console.log(JSON.stringify({ eligible: r.confirmatory_eligible, reasons: r.confirmatory_ineligibility_reasons ?? r.reasons, arms: r.arms, keys: Object.keys(r) }, null, 1).slice(0, 6000));
} else if (cmd === "status") {
  const study = readJson(studyFile), done = study.episodes.filter((e) => fs.existsSync(path.join(results, `${e.episode_id}.json`))).map((e) => readJson(path.join(results, `${e.episode_id}.json`)));
  console.log(`${done.length}/${study.episodes.length} done, $${done.reduce((n, r) => n + (r.cost.cost_usd ?? 0), 0).toFixed(2)}, infra ${done.filter((r) => r.infrastructure_failure).length}, call errors ${done.reduce((n, r) => n + r.cost.call_errors, 0)}`);
}
process.exit(0);
