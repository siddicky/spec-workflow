#!/usr/bin/env node
// The signoff study (SIGNOFF-PROTOCOL.md).
//   signoff.mjs lint|qualify|plan|digest <scenario-dir>...
//   signoff.mjs register <name> --corpus DIR [--scenarios a,b] [--arms N,P,H,S,G,SG,SGR] [--repeats 3] [--budget-usd X | --budget-tokens N] [--set key=value]...
//   signoff.mjs run <name> --max-usd N [--jobs 2]        paid unless SFB_FAKE_CLAUDE is set
//   signoff.mjs evaluate <name>
//   signoff.mjs report <name>
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sha256, digest, files } from "../lib/scenario.mjs";
import { lint, load, qualify } from "../lib/signoff/scenario.mjs";
import { ARMS } from "../lib/gates/index.mjs";
import { CONFIG } from "../lib/signoff/config.mjs";
import { ROOT, meterFor } from "../lib/signoff/episode.mjs";
import { summarize } from "../lib/signoff/stats.mjs";
import { counts, verdict, runEvaluator as evaluateTree } from "../lib/evaluate.mjs";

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
const frozenFiles = () => ["SIGNOFF-PROTOCOL.md", ...["lib", "kit"].flatMap((d) => files(path.join(HERE, d)).map((f) => `${d}/${f}`)), "bin/signoff.mjs", "bin/signoff-worker.mjs"].sort();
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
} else if (cmd === "register") {
  if (!name || !o.corpus) die("register <name> --corpus DIR");
  const out = path.join(STUDIES, `${name}.json`);
  if (fs.existsSync(out)) die(`${out} exists: a registration is never rewritten`);
  const corpus = path.resolve(o.corpus);
  const ids = o.scenarios ? o.scenarios.split(",") : fs.readdirSync(corpus).filter((d) => fs.existsSync(path.join(corpus, d, "late.json"))).sort();
  const scenarios = ids.map((id) => { const d = path.join(corpus, id), p = lint(d); if (p.length) die(`${id}: ${p.join("; ")}`); const s = load(d); return { id, sha256: s.digest, late_kind: s.late.kind }; });
  const arms = (o.arms ?? "N,P,H,S,G,SG,SGR").split(",");
  for (const a of arms) if (!ARMS[a]) die(`unknown arm ${a}`);
  const config = { ...CONFIG };
  for (const kv of o.set) { const [k, v] = kv.split("="); if (!(k in config) && k !== "episode_usd_ceiling") die(`unknown setting ${k}`); config[k] = Number.isFinite(Number(v)) ? Number(v) : v; }
  if (o["budget-usd"] && o["budget-tokens"]) die("one budget: dollars or tokens");
  const budget = o["budget-tokens"] ? { unit: "tokens", amount: Number(o["budget-tokens"]) } : { unit: "usd", amount: Number(o["budget-usd"] ?? config.budget_usd) };
  const reg = { study_id: name, corpus_root: corpus, scenarios, arms, repeats: Number(o.repeats ?? 3), budget, config, frozen_files: hashes() };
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
  const dir = resultsDir(name), results = path.join(dir, "results"), ceiling = meterFor(reg.config, reg.budget).ceilingUsd;
  fs.mkdirSync(results, { recursive: true });
  // What is already committed: the measured spend of finished episodes; the full ceiling for any that cannot be measured.
  const file = (e) => path.join(results, `${e.episode_id}.json`);
  const all = episodes(reg);
  let committed = 0;
  for (const e of all) if (fs.existsSync(path.join(dir, "ep", e.episode_id))) committed += (fs.existsSync(file(e)) ? readJson(file(e)).budget.spent_usd : null) ?? ceiling;
  const queue = all.filter((e) => !fs.existsSync(path.join(dir, "ep", e.episode_id)));
  const jobs = Math.min(2, Math.max(1, Number(o.jobs ?? 2)));
  let stop = false, infra = 0, started = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (;;) {
      const e = queue.shift();
      if (!e || stop) return;
      if (committed + ceiling > max + 1e-9) { stop = true; console.log(`limit reached: $${committed.toFixed(2)} committed of $${max}; an episode may cost $${ceiling.toFixed(2)}`); return; }
      committed += ceiling; started++;
      const job = { corpus: reg.corpus_root, scenario_id: e.scenario_id, arm: e.arm, repeat: e.repeat, cfg: reg.config, budget: reg.budget, episode_id: e.episode_id, root: dir };
      await new Promise((done) => {
        const child = spawn(process.execPath, [path.join(HERE, "bin/signoff-worker.mjs"), file(e)], { stdio: ["pipe", "ignore", fs.openSync(path.join(results, `${e.episode_id}.err`), "w")], env: { ...process.env, SFB_ROOT: dir } });
        child.stdin.end(JSON.stringify(job)); child.on("close", done);
      });
      const r = fs.existsSync(file(e)) ? readJson(file(e)) : null;
      committed += (r?.budget.spent_usd ?? ceiling) - ceiling;
      infra = !r || r.infrastructure_failure ? infra + 1 : 0;
      if (infra >= 5) { stop = true; console.log("five failures in a row: no more episodes are started"); }
      console.log(`${new Date().toISOString()} ${e.block} ${e.arm} ${r ? `${r.outcome}${r.infrastructure_failure ? " INFRA" : ""} $${r.budget.spent_usd?.toFixed(4) ?? "unmeasured"} ${r.wall_sec.toFixed(0)}s` : "no result"}`);
    }
  }));
  console.log(`${started} started; $${committed.toFixed(4)} committed of $${max}`);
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
      // Only the trees are read here: no arm, no transcript, no gate decision.
      const r = readJson(rf), score = (tree) => (tree ? evaluateTree(s, path.join(dir, "ep", e.episode_id, tree)) : null);
      const merged = score(r.merged_dir), candidate = r.candidate_dir === r.merged_dir ? merged : score(r.candidate_dir);
      fs.writeFileSync(out, JSON.stringify({ episode_id: e.episode_id, merged_pass: merged && verdict(merged) === "pass", candidate_pass: candidate && verdict(candidate) === "pass",
        merged_counts: merged && counts(merged), merged_witnesses: merged, candidate_witnesses: candidate }));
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
  for (const c of out.contrasts.filter((x) => x.primary)) console.log(`${c.measure} ${c.from}->${c.to}: ${c.mean_difference_per_100.toFixed(1)} [${c.ci95.map((v) => v.toFixed(1)).join(", ")}] p=${c.p.toFixed(4)} holm=${c.p_holm.toFixed(4)}`);
} else die("signoff.mjs lint|qualify|plan|digest|register|run|evaluate|report");
