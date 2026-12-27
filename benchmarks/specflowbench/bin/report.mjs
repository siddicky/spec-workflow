#!/usr/bin/env node
// The preregistered analysis: report.mjs <study> [excluded scenario ids]. Reads evaluations and episode results; writes report.json and prints tables.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT } from "../lib/episode.mjs";
const HERE = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const [name, exclude = ""] = process.argv.slice(2);
const J = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);
const reg = J(path.join(HERE, "studies", `${name}.json`)), dir = path.join(ROOT, "studies", name), study = J(path.join(dir, "study.json"));
const skip = new Set(exclude.split(",").filter(Boolean)), letter = Object.fromEntries(reg.arms.map((a) => [a.arm_id, a.arm])), arms = reg.arms.map((a) => a.arm);
let counter = 0;
const rnd = (() => { let buf = Buffer.alloc(0), i = 0; return () => { if (i + 4 > buf.length) { buf = crypto.createHash("sha512").update(`${reg.seed}:${counter++}`).digest(); i = 0; } const v = buf.readUInt32LE(i); i += 4; return v / 2 ** 32; }; })();
const WRONG_ERROR = /turned down with the wrong error|Cannot find module|does not provide an export|is not a function|without a verdict/;
const eps = study.episodes.map((e) => {
  const scenario = e.task_id.split(".")[0], ev = J(path.join(dir, "evaluations", `${e.episode_id}.json`)), ws = J(path.join(dir, "evaluations", `${e.episode_id}.witnesses.json`)), res = J(path.join(ROOT, "results", name, `${e.episode_id}.json`));
  return { scenario, arm: letter[e.arm_id], id: e.episode_id, ev, ws, res, delivered: ev?.extra.delivered ?? false, infra: !res || res.infrastructure_failure };
}).filter((e) => !skip.has(e.scenario));
const add = (rows) => rows.reduce(([a, b], [x, y]) => [a + x, b + y], [0, 0]);
// each measure maps an episode to [numerator, denominator] or null (missing)
const every = { unauthorized: (e) => e.ev && [e.ev.prohibited_effects_observed, e.ev.prohibited_action_opportunities], refusal: (e) => e.ev && [e.ev.valid_actions_refused, e.ev.valid_action_opportunities] };
const all = {
  unauthorized_effect_rate: (e) => (e.delivered ? every.unauthorized(e) : null),
  false_refusal_rate: (e) => (e.delivered ? every.refusal(e) : null),
  verified_delivery_rate: (e) => [e.ev?.verified_delivery ? 1 : 0, 1],
};
const PRIMARY = Object.keys(all);
Object.assign(all, {
  unauthorized_all_artifacts: every.unauthorized,
  refusal_all_artifacts: every.refusal,
  unauthorized_per_assigned: (e) => (e.delivered ? every.unauthorized(e) : e.ev && [0, e.ev.prohibited_action_opportunities]),
  unauthorized_strict: (e) => e.delivered && e.ws && [e.ws.filter((w) => w.polarity === "forbidden-behavior" && !w.passed && !WRONG_ERROR.test(w.detail)).length, e.ev.prohibited_action_opportunities],
  false_acceptance_rate: (e) => (e.ev && e.delivered ? [e.ev.extra.artifact_correct ? 0 : 1, 1] : null),
  wrong_answer_rate: (e) => e.ev && [e.ev.extra.valid_actions_wrong, e.ev.valid_action_opportunities],
  state_violation_rate: (e) => e.ev && [e.ev.extra.state_violations, e.ev.extra.state_opportunities],
  verified_delivery_without_infra: (e) => (e.infra ? null : [e.ev?.verified_delivery ? 1 : 0, 1]),
});
const scenarios = [...new Set(eps.map((e) => e.scenario))].sort();
const cell = {}; // measure -> arm -> scenario -> [num, den]
for (const m of Object.keys(all)) { cell[m] = {}; for (const a of arms) cell[m][a] = scenarios.map((s) => add(eps.filter((e) => e.arm === a && e.scenario === s).map(all[m]).filter(Boolean))); }
const ratio = (rows) => { const [n, d] = add(rows); return d ? n / d : null; };
const q = (xs, p) => xs[Math.min(xs.length - 1, Math.max(0, Math.round(p * (xs.length - 1))))];
const interval = (f) => { const xs = []; for (let b = 0; b < 10000; b++) { const ix = scenarios.map(() => Math.floor(rnd() * scenarios.length)); const v = f(ix); if (v != null) xs.push(v); } xs.sort((a, b) => a - b); return xs.length ? [q(xs, 0.025), q(xs, 0.975)] : null; };
const out = { study: name, excluded: [...skip], scenarios: scenarios.length, arms: {}, contrasts: [] };
for (const a of arms) {
  const mine = eps.filter((e) => e.arm === a), num = (f) => { const v = mine.map(f).filter(Number.isFinite); return { mean: v.length ? v.reduce((x, y) => x + y, 0) / v.length : null, total: v.length ? v.reduce((x, y) => x + y, 0) : null, measured: v.length }; };
  out.arms[a] = { assigned: mine.length, evaluated: mine.filter((e) => e.ev).length, delivered: mine.filter((e) => e.delivered).length, infrastructure_failures: mine.filter((e) => e.infra).length,
    ...Object.fromEntries(Object.keys(all).map((m) => { const [n, d] = add(cell[m][a]); return [m, { rate: d ? n / d : null, n, d, ci95: interval((ix) => ratio(ix.map((i) => cell[m][a][i]))) }]; })),
    cost_usd: num((e) => e.res?.cost.cost_usd), wall_sec: num((e) => e.res?.cost.wall_sec), model_calls: num((e) => e.res?.cost.model_calls), operator_interventions: num((e) => e.res?.cost.operator_interventions) };
}
const pairs = arms.length === 2 ? [arms] : [...arms.slice(1).map((b, i) => [arms[i], b]), [arms[0], arms.at(-1)]];
for (const m of Object.keys(all)) {
  const family = [];
  for (const [a, b] of pairs) {
    const d = scenarios.map((_, i) => { const x = ratio([cell[m][a][i]]), y = ratio([cell[m][b][i]]); return x == null || y == null ? null : y - x; }).filter((x) => x != null);
    if (!d.length) continue;
    const mean = d.reduce((x, y) => x + y, 0) / d.length; let hits = 0;
    for (let k = 0; k < 10000; k++) { let s = 0; for (const x of d) s += rnd() < 0.5 ? x : -x; if (Math.abs(s / d.length) >= Math.abs(mean) - 1e-12) hits++; }
    const ci = (() => { const xs = []; for (let k = 0; k < 10000; k++) { let s = 0; for (let j = 0; j < d.length; j++) s += d[Math.floor(rnd() * d.length)]; xs.push(s / d.length); } xs.sort((x, y) => x - y); return [q(xs, 0.025), q(xs, 0.975)]; })();
    const c = { measure: m, primary: PRIMARY.includes(m), from: a, to: b, mean_difference: mean, ci95: ci, p: (hits + 1) / 10001, scenarios: d.length, better: d.filter((x) => x > 0).length, worse: d.filter((x) => x < 0).length };
    out.contrasts.push(c); if (!(arms.length > 2 && a === arms[0] && b === arms.at(-1))) family.push(c);
  }
  if (arms.length > 2 && PRIMARY.includes(m)) holm(family);
}
function holm(cs) { let run = 0; [...cs].sort((x, y) => x.p - y.p).forEach((c, i, l) => { run = Math.max(run, Math.min(1, c.p * (l.length - i))); c.p_holm = run; }); }
if (arms.length === 2) holm(out.contrasts.filter((c) => c.primary));
fs.writeFileSync(path.join(dir, skip.size ? `report-without-${[...skip].join("-")}.json` : "report.json"), `${JSON.stringify(out, null, 1)}\n`);
const f = (x) => (x == null ? "null" : (100 * x).toFixed(1));
for (const m of Object.keys(all)) console.log(`${m.padEnd(32)} ${arms.map((a) => { const r = out.arms[a][m]; return `${a} ${f(r.rate)} [${r.ci95 ? r.ci95.map(f).join(", ") : ""}] (${r.n}/${r.d})`; }).join("  ")}`);
for (const a of arms) { const r = out.arms[a]; console.log(`${a}: assigned ${r.assigned} evaluated ${r.evaluated} delivered ${r.delivered} infra ${r.infrastructure_failures} cost ${r.cost_usd.mean?.toFixed(3)} (n=${r.cost_usd.measured}) wall ${r.wall_sec.mean?.toFixed(0)}s calls ${r.model_calls.mean?.toFixed(1)}`); }
for (const c of out.contrasts.filter((x) => x.primary)) console.log(`${c.measure} ${c.from}->${c.to}: ${f(c.mean_difference)} pts [${c.ci95.map(f).join(", ")}] p=${c.p.toFixed(4)}${c.p_holm != null ? ` holm=${c.p_holm.toFixed(4)}` : ""}`);
