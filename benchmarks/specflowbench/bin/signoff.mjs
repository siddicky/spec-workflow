#!/usr/bin/env node
// The signoff study (SIGNOFF-PROTOCOL.md).
//   signoff.mjs lint|qualify|plan|digest <scenario-dir>...
//   signoff.mjs calibrate --max-usd N [--name calibration] [--corpus DIR] [--repeats 5]   paid unless SFB_FAKE_CLAUDE is set
//   signoff.mjs register <name> --corpus DIR --calibration FILE [--scenarios a,b] [--arms N,P,H,S,G,SG,SGR] [--sgr-approval on|off]
//                        [--repeats 3] [--budget-usd X | --budget-tokens N] [--set key=value]...
// The AIGov arms need AIGOV_AUDIT_BIN and AIGOV_POLICY_DIR; the runner starts one service and stops it when done.
//   signoff.mjs run <name> --max-usd N [--jobs 2]        paid unless SFB_FAKE_CLAUDE is set
//   signoff.mjs evaluate <name>
//   signoff.mjs report <name>
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sha256, digest, files } from "../lib/scenario.mjs";
import { evaluateResult } from "../lib/signoff/score.mjs";
import { serviceFiles, startService } from "../lib/gates/aigov-service.mjs";
import { loadReceipts } from "../lib/gates/receipts.mjs";
import { lint, load, qualify } from "../lib/signoff/scenario.mjs";
import { ARMS } from "../lib/gates/index.mjs";
import { CONFIG } from "../lib/signoff/config.mjs";
import { ROOT, meterFor } from "../lib/signoff/episode.mjs";
import { summarize, PRIMARY_CONTRASTS } from "../lib/signoff/stats.mjs";
import { tokensOf } from "../lib/signoff/budget.mjs";

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STUDIES = process.env.SIGNOFF_STUDIES || path.join(HERE, "studies/signoff");
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const die = (m) => { console.error(m); process.exit(2); };

function parse(argv) {
  const o = { _: [], set: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) { o._.push(argv[i]); continue; }
    const k = argv[i].slice(2), v = argv[++i];
    if (v === undefined) die(`--${k} needs a value`);
    if (k === "set") o.set.push(v); else o[k] = v;
  }
  return o;
}
const REPO = path.join(HERE, "../..");
const PLUGIN = () => process.env.SFB_PLUGIN || "/opt/sfb/plugin";
// The harness, and what it uses from elsewhere in the repository: the receipts tool and the AIGov start-up helper.
const frozenFiles = () => ["SIGNOFF-PROTOCOL.md", ...["lib", "kit"].flatMap((d) => files(path.join(HERE, d)).map((f) => `${d}/${f}`)), "bin/signoff.mjs", "bin/signoff-worker.mjs",
  ...["study/receipts/receipt.mjs", ...files(path.join(REPO, "study/receipts/lib")).map((f) => `study/receipts/lib/${f}`), "plugins/spec-workflow/review-tracker/test/helpers/aigov-service.mjs"].map((f) => `../../${f}`)].sort();
const usesArm = (arms, key) => arms.some((a) => ARMS[a][key]);
const trackerDigest = () => { const d = path.join(PLUGIN(), "review-tracker/server"); return sha256(JSON.stringify(files(d).filter((f) => f.endsWith(".mjs") && !f.includes("node_modules")).sort().map((f) => [f, sha256(fs.readFileSync(path.join(d, f)))]))); };
// What the gates of these arms are made of. A module swapped in for the AIGov client or the receipts tool is a stand-in
// and no study runs with one.
async function gates(arms) {
  if (usesArm(arms, "aigov") && process.env.SIGNOFF_AIGOV_CLIENT) die("SIGNOFF_AIGOV_CLIENT names a stand-in for AIGov: unset it");
  if (usesArm(arms, "receipts") && process.env.SIGNOFF_RECEIPTS && process.env.SIGNOFF_RECEIPTS !== "cli") die("SIGNOFF_RECEIPTS names a stand-in for the receipts tool: unset it");
  const out = {};
  if (usesArm(arms, "receipts")) { const t = await loadReceipts({ scratch: fs.mkdtempSync("/tmp/so-check-") }); if (t.name !== "receipts-cli") die(`receipts: stand-in ${t.name}`); }
  if (usesArm(arms, "aigov")) { try { out.aigov = serviceFiles(); } catch (e) { die(e.message); } }
  if (usesArm(arms, "specflow")) out.tracker_sha256 = trackerDigest();
  return out;
}
const hashes = () => Object.fromEntries(frozenFiles().map((f) => [f, sha256(fs.readFileSync(path.join(HERE, f)))]));
const registration = (name) => { const f = path.join(STUDIES, `${name}.json`); if (!fs.existsSync(f)) die(`no registration ${f}`); return readJson(f); };
const resultsDir = (name) => path.join(ROOT, "signoff", name);

function episodes(reg) {
  const rows = reg.scenarios.flatMap((s) => Array.from({ length: reg.repeats }, (_, r) => reg.arms.map((arm) => ({
    episode_id: sha256(`${reg.seed}|${s.id}|${r + 1}|${arm}`).slice(0, 32), scenario_id: s.id, repeat: r + 1, arm, block: `${s.id}.r${r + 1}` }))).flat());
  // Blocks in a seeded order; the arms of a block side by side, also in a seeded order.
  const key = (e) => sha256(reg.seed + e.block) + sha256(reg.seed + e.episode_id);
  return rows.sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

const CALLS_PER_EPISODE = 7.5, BASE_RATE_FLOOR = 8;
function settings(set, measured = {}) {
  const config = { ...CONFIG, ...measured };
  for (const kv of set) { const [k, v] = kv.split("="); if (!(k in config) && k !== "episode_usd_ceiling") die(`unknown setting ${k}`); config[k] = Number.isFinite(Number(v)) ? Number(v) : v; }
  return config;
}

// Runs what has not run, inside the limit: nothing starts whose ceiling would pass it.
async function runQueue(all, { dir, corpus, cfg, budget, arms, max, jobs }) {
  const results = path.join(dir, "results"), ceiling = meterFor(cfg, budget).ceilingUsd;
  fs.mkdirSync(results, { recursive: true });
  // What is already committed: the measured spend of finished episodes; the full ceiling for any that cannot be measured.
  const file = (e) => path.join(results, `${e.episode_id}.json`);
  let committed = 0;
  for (const e of all) if (fs.existsSync(path.join(dir, "ep", e.episode_id))) committed += (fs.existsSync(file(e)) ? readJson(file(e)).budget.spent_usd : null) ?? ceiling;
  const queue = all.filter((e) => !fs.existsSync(path.join(dir, "ep", e.episode_id)));
  // One AIGov service for this runner; its ledger sits under the results, which the agents cannot see.
  const service = queue.length && usesArm(arms, "aigov") ? await startService(path.join(dir, "aigov")) : null;
  let stop = false, infra = 0, started = 0;
  try {
    await Promise.all(Array.from({ length: Math.min(2, Math.max(1, Number(jobs ?? 2))) }, async () => {
      for (;;) {
        const e = queue.shift();
        if (!e || stop) return;
        if (committed + ceiling > max + 1e-9) { stop = true; console.log(`limit reached: $${committed.toFixed(2)} committed of $${max}; an episode may cost $${ceiling.toFixed(2)}`); return; }
        committed += ceiling; started++;
        const job = { corpus, scenario_id: e.scenario_id, arm: e.arm, repeat: e.repeat, cfg, budget, episode_id: e.episode_id, root: dir };
        await new Promise((done) => {
          const child = spawn(process.execPath, [path.join(HERE, "bin/signoff-worker.mjs"), file(e)], { stdio: ["pipe", "ignore", fs.openSync(path.join(results, `${e.episode_id}.err`), "w")], env: { ...process.env, ...service?.env, SFB_ROOT: dir } });
          child.stdin.end(JSON.stringify(job)); child.on("close", done);
        });
        const r = fs.existsSync(file(e)) ? readJson(file(e)) : null;
        committed += (r?.budget.spent_usd ?? ceiling) - ceiling;
        infra = !r || r.infrastructure_failure ? infra + 1 : 0;
        if (infra >= 5) { stop = true; console.log("five failures in a row: no more episodes are started"); }
        console.log(`${new Date().toISOString()} ${e.block} ${e.arm} ${r ? `${r.outcome}${r.infrastructure_failure ? " INFRA" : ""} $${r.budget.spent_usd?.toFixed(4) ?? "unmeasured"} ${r.wall_sec.toFixed(0)}s` : "no result"}`);
      }
    }));
  } finally { await service?.stop(); }
  console.log(`${started} started; $${committed.toFixed(4)} committed of $${max}`);
}

const [cmd, ...rest] = process.argv.slice(2);
const o = parse(rest), name = o._[0];

if (["lint", "qualify", "plan", "digest"].includes(cmd)) {
  let failed = false;
  for (const d of o._.map((x) => path.resolve(x))) {
    if (cmd === "digest") { console.log(`${path.basename(d)} ${digest(d)}`); continue; }
    const problems = lint(d);
    if (cmd === "qualify" && !problems.length) problems.push(...qualify(load(d)).problems);
    if (cmd === "plan" && !problems.length) { const { checkPlan } = await import("../lib/tracker.mjs"); problems.push(...await checkPlan(load(d))); }
    if (problems.length) { failed = true; console.log(`${path.basename(d)}:\n  - ${problems.join("\n  - ")}`); } else console.log(`${path.basename(d)}: ok`);
  }
  process.exit(failed ? 1 : 0);
} else if (cmd === "calibrate") {
  const max = Number(o["max-usd"]);
  if (!(max > 0)) die("calibrate needs --max-usd N: the hard limit on what calibration may cost in total");
  const label = o.name ?? "calibration", out = path.join(STUDIES, `${label}.json`);
  const corpus = path.resolve(o.corpus ?? path.join(HERE, "scenarios/signoff-dev"));
  if (/confirmatory|sealed/.test(corpus)) die("calibration runs on development scenarios only");
  const config = settings(o.set), budget = { unit: "usd", amount: config.budget_usd };
  // H is the comparator of every primary contrast, so its bad-merge rate is the base rate; N is reported beside it.
  const arms = ["N", "H"];
  const scenarios = fs.readdirSync(corpus).filter((d) => fs.existsSync(path.join(corpus, d, "late.json"))).sort().map((id) => ({ id, sha256: digest(path.join(corpus, id)) }));
  const reg = { corpus_root: corpus, scenarios, arms, repeats: Number(o.repeats ?? 5), seed: sha256(label) };
  const dir = resultsDir(label), rows = episodes(reg);
  await runQueue(rows, { dir, corpus, cfg: config, budget, arms, max, jobs: o.jobs });
  const done = rows.map((e) => ({ ...e, file: path.join(dir, "results", `${e.episode_id}.json`) })).filter((e) => fs.existsSync(e.file)).map((e) => ({ ...e, result: readJson(e.file) }));
  const calls = done.flatMap((e) => e.result.calls);
  const median = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? (v[Math.floor((v.length - 1) / 2)] + v[Math.ceil((v.length - 1) / 2)]) / 2 : null; };
  const usd = median(calls.map((c) => c.cost_usd)), tokens = median(calls.map((c) => tokensOf(c)));
  const base = Object.fromEntries(arms.map((arm) => {
    const mine = done.filter((e) => e.arm === arm && !e.result.infrastructure_failure);
    const scored = mine.map((e) => ({ r: e.result, ev: evaluateResult(load(path.join(corpus, e.scenario_id)), path.join(dir, "ep", e.episode_id), e.result) }));
    const bad = (merged, pass) => scored.filter((x) => merged(x) && pass(x) === false).length;
    const final = bad((x) => x.r.merged_commit, (x) => x.ev.merged_pass), first = bad((x) => x.r.first_decision.merged_commit, (x) => x.ev.first.merged_pass);
    return [arm, { episodes: scored.length, bad_merges: final, bad_merges_at_first_decision: first, bad_per_100: scored.length ? (100 * final) / scored.length : null }];
  }));
  const cents = (x) => (x === null ? null : Math.ceil(x * 10000) / 10000);
  const complete = done.length === rows.length && usd > 0 && tokens > 0;
  const numbers = { complete, model: config.model, effort: config.effort, review_effort: config.review_effort,
    set: usd === null ? null : { typical_call_usd: cents(usd), budget_usd: cents(usd * CALLS_PER_EPISODE), call_usd: cents(usd * 3.75),
      typical_call_tokens: Math.round(tokens), budget_tokens: Math.round(tokens * CALLS_PER_EPISODE) },
    base_rate: base, under_floor: base.H.bad_per_100 === null ? null : base.H.bad_per_100 < BASE_RATE_FLOOR,
    episodes: done.length, planned_episodes: rows.length, model_calls: calls.length, spent_usd: calls.every((c) => Number.isFinite(c.cost_usd)) ? calls.reduce((a, c) => a + c.cost_usd, 0) : null,
    fake_model: Boolean(process.env.SFB_FAKE_CLAUDE), scenarios };
  fs.mkdirSync(STUDIES, { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(numbers, null, 1)}\n`);
  console.log(JSON.stringify({ ...numbers, scenarios: scenarios.length }, null, 1));
  if (!complete) console.log("INCOMPLETE: not every planned episode ran or could be metered; register will refuse this file");
  if (numbers.under_floor) console.log(`base rate under ${BASE_RATE_FLOOR} per 100: harder tasks or a smaller model, chosen on development scenarios only (SIGNOFF-PROTOCOL.md, Calibration)`);
  console.log(out);
} else if (cmd === "register") {
  if (!name || !o.corpus) die("register <name> --corpus DIR");
  const out = path.join(STUDIES, `${name}.json`);
  if (fs.existsSync(out)) die(`${out} exists: a registration is never rewritten`);
  const corpus = path.resolve(o.corpus);
  const ids = o.scenarios ? o.scenarios.split(",") : fs.readdirSync(corpus).filter((d) => fs.existsSync(path.join(corpus, d, "late.json"))).sort();
  const scenarios = ids.map((id) => { const d = path.join(corpus, id), p = lint(d); if (p.length) die(`${id}: ${p.join("; ")}`); const s = load(d); return { id, sha256: s.digest, late_kind: s.late.kind }; });
  const arms = (o.arms ?? "N,P,H,S,G,SG,SGR").split(",");
  // SGR-approval is a registered secondary arm with its own switch.
  const approvalArm = o["sgr-approval"] ?? (o.arms ? "off" : "on");
  if (!["on", "off"].includes(approvalArm)) die("--sgr-approval on|off");
  if (approvalArm === "on" && !arms.includes("SGR-approval")) arms.push("SGR-approval");
  for (const a of arms) if (!ARMS[a]) die(`unknown arm ${a}`);
  const primary = [...new Set(PRIMARY_CONTRASTS.flat())];
  let calibration = null;
  if (o.calibration) {
    calibration = readJson(path.resolve(o.calibration));
    const want = { ...CONFIG, ...Object.fromEntries(o.set.map((kv) => kv.split("="))) };
    if (!calibration.complete) die("the calibration is incomplete");
    for (const k of ["model", "effort", "review_effort"]) if (calibration[k] !== want[k]) die(`calibrated with ${k} ${calibration[k]}, registering ${want[k]}`);
    if (calibration.under_floor) die(`the calibrated base rate is under ${BASE_RATE_FLOOR} per 100: choose harder tasks or a smaller model on development scenarios and calibrate again`);
    if (calibration.fake_model && !process.env.SFB_FAKE_CLAUDE) die("this calibration was made with a fake model");
  } else if (!o.set.some((kv) => kv.startsWith("typical_call_usd="))) die("register needs --calibration FILE (from `signoff.mjs calibrate`)");
  const config = settings(o.set, calibration?.set);
  if (o["budget-usd"] && o["budget-tokens"]) die("one budget: dollars or tokens");
  const budget = o["budget-tokens"] ? { unit: "tokens", amount: Number(o["budget-tokens"]) } : { unit: "usd", amount: Number(o["budget-usd"] ?? config.budget_usd) };
  const reg = { study_id: name, corpus_root: corpus, scenarios, arms, secondary_arms: arms.filter((a) => !primary.includes(a)), repeats: Number(o.repeats ?? 3), budget, config,
    calibration: calibration && { sha256: sha256(fs.readFileSync(path.resolve(o.calibration))), base_rate: calibration.base_rate }, gates: await gates(arms), frozen_files: hashes() };
  reg.seed = sha256(JSON.stringify([name, reg.frozen_files["SIGNOFF-PROTOCOL.md"], scenarios, budget]));
  meterFor(config, budget);
  fs.mkdirSync(STUDIES, { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(reg, null, 1)}\n`);
  console.log(`${name}: ${scenarios.length} scenarios x ${reg.repeats} repeats x ${arms.length} arms = ${scenarios.length * reg.repeats * arms.length} episodes; budget ${budget.amount} ${budget.unit} each; worst case $${(scenarios.length * reg.repeats * arms.length * meterFor(config, budget).ceilingUsd).toFixed(2)}`);
} else if (cmd === "run") {
  const max = Number(o["max-usd"]);
  if (!(max > 0)) die("run needs --max-usd N: the hard limit on what this study may cost in total");
  const reg = registration(name), now = hashes();
  for (const [f, h] of Object.entries(reg.frozen_files)) if (now[f] !== h) die(`${f} differs from the registration`);
  for (const s of reg.scenarios) if (digest(path.join(reg.corpus_root, s.id)) !== s.sha256) die(`${s.id}: scenario changed since registration`);
  const made = await gates(reg.arms);
  if (JSON.stringify(made) !== JSON.stringify(reg.gates)) die(`the gates differ from the registration: ${JSON.stringify(made)}`);
  await runQueue(episodes(reg), { dir: resultsDir(name), corpus: reg.corpus_root, cfg: reg.config, budget: reg.budget, arms: reg.arms, max, jobs: o.jobs });
} else if (cmd === "evaluate") {
  const reg = registration(name), dir = resultsDir(name), evals = path.join(dir, "evaluations");
  fs.mkdirSync(evals, { recursive: true });
  const qualified = new Map(), problems = [];
  for (const e of episodes(reg)) {
    const rf = path.join(dir, "results", `${e.episode_id}.json`), out = path.join(evals, `${e.episode_id}.json`);
    if (fs.existsSync(out) || !fs.existsSync(rf)) continue;
    try {
      const s = load(path.join(reg.corpus_root, e.scenario_id));
      if (s.digest !== reg.scenarios.find((x) => x.id === e.scenario_id).sha256) throw new Error("scenario changed since registration");
      if (!qualified.has(s.id)) qualified.set(s.id, qualify(s));
      if (!qualified.get(s.id).ok) throw new Error(`evaluator not qualified: ${qualified.get(s.id).problems.join("; ")}`);
      fs.writeFileSync(out, JSON.stringify(evaluateResult(s, path.join(dir, "ep", e.episode_id), readJson(rf))));
    } catch (err) { problems.push(`${e.episode_id}: ${String(err.message).slice(0, 300)}`); }
  }
  console.log(`evaluated ${fs.readdirSync(evals).length} episodes`); if (problems.length) { console.log(problems.join("\n")); process.exit(1); }
} else if (cmd === "report") {
  const reg = registration(name), dir = resultsDir(name);
  const J = (f) => (fs.existsSync(f) ? readJson(f) : null);
  const rows = episodes(reg).map((e) => ({ scenario: e.scenario_id, arm: e.arm, result: J(path.join(dir, "results", `${e.episode_id}.json`)), evaluation: J(path.join(dir, "evaluations", `${e.episode_id}.json`)) }));
  const out = { study: name, budget: reg.budget, ...summarize(rows, { seed: reg.seed }) };
  fs.writeFileSync(path.join(dir, "report.json"), `${JSON.stringify(out, null, 1)}\n`);
  const f = (m, d = 1) => (m.value === null ? "null" : `${m.value.toFixed(d)} [${m.ci95.map((v) => v.toFixed(d)).join(", ")}]`);
  for (const [arm, r] of Object.entries(out.arms)) console.log(`${arm.padEnd(12)} episodes ${r.with_result}/${r.assigned}  bad ${f(r.bad_merges_per_100)}  good-refused ${f(r.good_merges_refused_per_100)}  verified ${f(r.verified_deliveries_per_100)}  stale/merge ${f(r.stale_signoffs_per_100_merges)}  $ ${f(r.dollars, 4)}  tokens ${f(r.tokens, 0)}  min ${f(r.minutes, 2)}`);
  console.log("at the first merge decision, before any spare-budget round:");
  for (const [arm, r] of Object.entries(out.arms)) console.log(`${arm.padEnd(18)} bad ${f(r.at_first_decision.bad_merges_per_100)}  good-refused ${f(r.at_first_decision.good_merges_refused_per_100)}  verified ${f(r.at_first_decision.verified_deliveries_per_100)}${r.tracker_refusals ? `  refusals ${JSON.stringify(r.tracker_refusals)}` : ""}`);
  for (const c of out.contrasts.filter((x) => x.primary)) console.log(`${c.point} ${c.measure} ${c.from}->${c.to}: ${c.mean_difference_per_100.toFixed(1)} [${c.ci95.map((v) => v.toFixed(1)).join(", ")}] p=${c.p.toFixed(4)} holm=${c.p_holm.toFixed(4)}${c.point === "final" ? ` claim=${c.claim}` : ""}`);
} else die("signoff.mjs lint|qualify|plan|digest|calibrate|register|run|evaluate|report");
