#!/usr/bin/env node
// Does the model say what the tracker does? Walks traces of machine/model.mjs on the real tracker (machine/bench.mjs) and after
// every step compares: accepted or refused; the picture of the state (observe() of the model, abstractState() of the saved run);
// and the tools impl_status.next names. Refused calls are walked too: at each state some calls the model refuses are made, and must
// be refused and change nothing.
//
//   node machine/conform.mjs [--config small] [--traces 20] [--steps 60] [--seed 1] [--refused 1] [--no-hints] [--json file]
//   node machine/conform.mjs --replay file [--config tiny]     one trace, a line per action in the words of describe()
import fs from "node:fs";
import { config, initial, step, calls, events, hints, observe, describe } from "./model.mjs";
import { abstractState } from "./abstract.mjs";
import { bench, Unrealized } from "./bench.mjs";

// what an action is, for coverage: its name, its kind, and the situation it meets
const lane = (s, a) => (a.t === undefined ? "" : s.tasks[a.t].lane?.st ?? "none");
const waveOf = (s) => (!s.w ? "no wave" : s.w.gate ?? (s.w.sc ? `gate ${s.w.sc}` : s.w.mg ? "merged" : s.w.asg ? "assigned" : "routed"));
export const edgeOf = (s, a, ok) => [a.do, a.kind ?? a.answer ?? a.outcome ?? a.out ?? a.checks ?? (a.tasks ? (a.tasks.length ? "tasks" : "empty") : ""), a.confs?.length ? "conflict" : a.errs?.length ? "error" : "", a.t === undefined ? "" : s.tasks[a.t].src, lane(s, a), waveOf(s), ok ? "" : "refused"].filter(Boolean).join(" / ");

const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// A walk through the model that prefers edges no earlier walk took. Looks a few steps ahead for a new one before it settles for a
// known one. Closing the build ends a walk, so it comes only when nothing else is new.
export function plan(cfg, { steps, random, covered, refused = 1 }) {
  let s = initial(cfg);
  const out = [];
  const moves = (st) => [...calls(st, cfg).filter((a) => a.do !== "close_impl_run" || a.outcome === "complete").filter((a) => step(st, a, cfg).ok), ...events(st, cfg)];
  const fresh = (st, a) => !covered.has(edgeOf(st, a, true));
  const pick = (xs) => xs[Math.floor(random() * xs.length)];
  const ahead = (st) => { // breadth-first, small: the first move toward an edge not yet taken
    let level = [[st, null]];
    const seen = new Set();
    for (let d = 0; d < 9 && level.length; d++) {
      const next = [];
      for (const [x, first] of level) for (const a of moves(x).sort(() => random() - 0.5)) {
        const f = first ?? a;
        if (fresh(x, a) && !(d > 0 && a.who === "env")) return f;
        const n = step(x, a, cfg).state, k = JSON.stringify(observe(n)) + JSON.stringify([n.review, n.bad]);
        if (!seen.has(k) && next.length < 60) { seen.add(k); next.push([n, f]); }
      }
      level = next;
    }
    return null;
  };
  while (out.length < steps && s.run === "open") {
    const bad = calls(s, cfg).filter((a) => !step(s, a, cfg).ok);
    const news = bad.filter((a) => !covered.has(edgeOf(s, a, false)));
    for (let i = 0; i < refused && news.length; i++) { const a = news.splice(Math.floor(random() * news.length), 1)[0]; out.push(a); covered.add(edgeOf(s, a, false)); s = step(s, a, cfg).state; }
    const all = moves(s), open = all.filter((a) => fresh(s, a) && a.do !== "close_impl_run");
    const a = open.length ? pick(open) : ahead(s) ?? pick(all);
    if (!a) break;
    covered.add(edgeOf(s, a, true));
    out.push(a);
    s = step(s, a, cfg).state;
  }
  return out;
}

const diff = (a, b, at = "") => {
  if (a === b) return [];
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return [`${at}: model ${JSON.stringify(a)}, tracker ${JSON.stringify(b)}`];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diff(a[k], b[k], at ? `${at}.${k}` : k));
};

export async function walk(cfg, actions, { checkHints = true, log = null, params } = {}) {
  const b = await bench(cfg, { params });
  let s = initial(cfg);
  const mismatches = [], edges = [], path = [];
  let steps = 0, unrealized = null;
  try {
    for (let a of actions) {
      if (typeof a === "string") { const text = a; a = [...calls(s, cfg), ...events(s, cfg)].find((x) => describe(s, x) === text); if (!a) throw new Error(`the model has no action "${text}" here`); }
      const m = step(s, a, cfg), text = describe(s, a);
      let r;
      try { r = await b.act(s, a); } catch (e) { if (!(e instanceof Unrealized)) { e.message = `${text}: ${e.message}`; throw e; } unrealized = text; break; }
      path.push(text); steps++;
      edges.push(edgeOf(s, a, m.ok));
      const found = [];
      if (m.ok !== r.ok) found.push(m.ok ? `the model accepts, the tracker refuses: ${r.why}` : `the model refuses (${m.why}), the tracker accepts`);
      const real = abstractState(b.state(), { gateRun: b.gateState() });
      if (real.undecidable) found.push(...real.undecidable);
      found.push(...diff(observe(m.state), observe({ ...real, cap: cfg.cap ? real.cap : 0 })));
      if (checkHints && m.state.run === "open" && !found.length) {
        const next = (await b.call("impl_status")).next, theirs = next.map((x) => { const t = (x.replace(/"[^"]*"/g, "").match(/[a-z]+(?:_[a-z]+)+/g) ?? []).filter((w) => b.tools[w]); return t.length ? t : ["(words)"]; });
        // while a worker is awaited the tracker words the hint by what the disk shows (a bench worker leaves no process): only the other hints are compared
        const mine = hints(m.state, cfg), awaited = mine.some((h) => h.wait), told = new Set(mine.filter((h) => !h.wait).map((h) => (h.do === "propose_task" ? "route_wave" : h.do ?? "(words)")));
        if ([...told].some((x) => !theirs.flat().includes(x)) || (!awaited && theirs.some((t) => !t.some((x) => told.has(x))))) found.push(`next: model ${[...told].join(", ") || "(wait)"}, tracker ${next.join(" | ").slice(0, 400)}`);
      }
      log?.(`${found.length ? "DIFF" : "same"} ${m.ok ? "" : "[refused] "}${text}${r.ok ? "" : `\n       tracker: ${r.why.slice(0, 300)}`}${found.map((x) => `\n       ${x}`).join("")}`);
      s = m.state;
      if (found.length) { mismatches.push({ after: [...path], found }); break; }
    }
    if (log && s.run === "open") log(`impl_status.next: ${(await b.call("impl_status")).next.join(" | ").slice(0, 600)}`);
  } finally { b.dispose(); }
  return { steps, edges, mismatches, unrealized, end: s.run };
}

async function main(argv) {
  const arg = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
  const name = arg("--config", "small"), cfg = config(name), checkHints = !argv.includes("--no-hints");
  if (arg("--replay")) {
    const r = await walk(cfg, fs.readFileSync(arg("--replay"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")), { checkHints, log: console.log });
    return r.mismatches.length ? 1 : 0;
  }
  const random = rng(Number(arg("--seed", 1))), covered = new Set(), done = new Set(), bad = [];
  let steps = 0, refused = 0, builds = 0, skipped = 0;
  for (let i = 0; i < Number(arg("--traces", 20)); i++) {
    const actions = plan(cfg, { steps: Number(arg("--steps", 60)), random, covered, refused: Number(arg("--refused", 1)) });
    const r = await walk(cfg, actions, { checkHints });
    builds++; steps += r.steps; refused += r.edges.filter((e) => e.endsWith("refused")).length; if (r.unrealized) skipped++;
    for (const e of r.edges) done.add(e);
    console.log(`trace ${i + 1}: ${r.steps} of ${actions.length} steps, ${done.size} kinds of edge so far, end ${r.end}${r.unrealized ? `, stopped at ${r.unrealized}` : ""}${r.mismatches.length ? " MISMATCH" : ""}`);
    for (const m of r.mismatches) { bad.push(m); console.log(m.after.map((x) => `    ${x}`).join("\n")); console.log(m.found.map((x) => `  ! ${x}`).join("\n")); }
  }
  const sum = { config: name, builds, steps, refused_steps: refused, edge_kinds: done.size, stopped_early: skipped, mismatches: bad.length };
  console.log(JSON.stringify(sum));
  if (arg("--json")) fs.writeFileSync(arg("--json"), JSON.stringify({ ...sum, edges: [...done].sort(), bad }, null, 1) + "\n");
  return bad.length ? 1 : 0;
}
if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.stack); process.exitCode = 2; });
