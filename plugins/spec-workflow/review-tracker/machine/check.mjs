#!/usr/bin/env node
// Explicit-state checker of machine/model.mjs: explores every reachable state of a configuration and decides
//   P1   progress      from every open state some path completes the build (a used-up wave budget is labelled, not stuck)
//   P1w  same, but without outside help: nobody puts a branch, a container or the spec back, and no check fails by chance
//        (a chance failure can hide a state that is stuck otherwise)
//   P1h  same, following only impl_status.next and the workers' outcomes
//   P1b  hint truth    every open state names a call that is accepted as written, or a worker to wait for
//   P2   evidence      the properties of model.mjs `props`
//   P3   closed is final
// and prints the shortest path to a violation of each. explore() and analyse() are pure and run in a browser.
//
//   node machine/check.mjs [--config tiny|small|faults|capped|medium|large|all] [--fix a,b|none] [--drop a,b] [--no-symmetry] [--json file]
//   exit 0: every property holds; 1: a violation; 2: usage or the state limit
import { config, configs, initial, step, calls, events, hints, canon, encode, checkProps, atCap, describe, props } from "./model.mjs";

const helps = (a) => ["branch_restored", "docker_starts", "spec_edited"].includes(a.do) || (a.checks === "flake" && a.bad !== 1);

// -> { cfg, keys, parent, via, edges, open... }: states are numbered in breadth-first order, so a parent chain is a shortest path
export function explore(cfg, { symmetry = true, limit = 5e6, onProgress = null } = {}) {
  const key = symmetry ? (s) => canon(s, cfg) : encode;
  const index = new Map(), parent = [], via = [], states = [];
  const from = [], to = [], flag = []; // edges; flag bits: 1 outside help or chance, 2 named by a hint or done by a worker, 4 accepted
  const viol = new Map(), hintless = [], cap = [], complete = [], closed = [];
  const covered = new Map(); // action name -> [accepted, refused]
  const add = (s, p, a) => {
    const k = key(s);
    let i = index.get(k);
    if (i !== undefined) return i;
    i = parent.length;
    if (i >= limit) throw new Error(`more than ${limit} states`);
    index.set(k, i); parent.push(p); via.push(a); states.push(s);
    for (const v of checkProps(s)) if (!viol.has(v.prop)) viol.set(v.prop, i);
    if (s.run === "complete") complete.push(i);
    if (s.run !== "open") closed.push(i); else if (atCap(s)) cap.push(i);
    return i;
  };
  add(initial(cfg), -1, null);
  for (let i = 0; i < parent.length; i++) {
    const s = states[i];
    states[i] = null; // only the parent chain is needed later: a path is replayed from the start
    if (onProgress && i % 100000 === 0) onProgress(i, parent.length);
    if (s.run !== "open") { if (!viol.has("P3") && calls(s, cfg).some((a) => step(s, a, cfg).ok)) viol.set("P3", i); continue; }
    const named = hints(s, cfg);
    let truth = named.some((h) => h.wait);
    const hinted = new Set();
    for (const h of named) if (h.do) {
      const r = step(s, h, cfg);
      if (!r.ok) continue;
      truth = true;
      const j = add(r.state, i, h);
      hinted.add(j);
      from.push(i); to.push(j); flag.push(6);
    }
    if (!truth) hintless.push(i);
    for (const a of calls(s, cfg)) {
      const r = step(s, a, cfg);
      const c = covered.get(a.do) ?? covered.set(a.do, [0, 0]).get(a.do); c[r.ok ? 0 : 1]++;
      if (!r.ok && r.state === s) continue;
      const j = add(r.state, i, a);
      if (j !== i && !hinted.has(j)) { from.push(i); to.push(j); flag.push(r.ok ? 4 : 0); }
    }
    for (const a of events(s, cfg)) {
      const r = step(s, a, cfg);
      if (!r.ok) throw new Error(`the model offers an event it refuses: ${JSON.stringify(a)}: ${r.why}`);
      const c = covered.get(a.do) ?? covered.set(a.do, [0, 0]).get(a.do); c[0]++;
      const j = add(r.state, i, a);
      if (j !== i) { from.push(i); to.push(j); flag.push(4 | (a.who === "work" ? 2 : 0) | (helps(a) ? 1 : 0)); }
    }
  }
  return { cfg, count: parent.length, transitions: from.length, parent, via, from, to, flag, viol, hintless, cap, complete, closed, covered };
}

// the states that cannot reach a goal over the edges `keep` accepts
function unreachable(g, goals, keep) {
  const n = g.count, head = new Int32Array(n).fill(-1), next = new Int32Array(g.from.length), can = new Uint8Array(n);
  for (let e = 0; e < g.from.length; e++) if (keep(g.flag[e])) { next[e] = head[g.to[e]]; head[g.to[e]] = e; }
  const queue = [...goals];
  for (const i of queue) can[i] = 1;
  for (let q = 0; q < queue.length; q++) for (let e = head[queue[q]]; e >= 0; e = next[e]) if (!can[g.from[e]]) { can[g.from[e]] = 1; queue.push(g.from[e]); }
  const shut = new Uint8Array(n);
  for (const i of g.closed) shut[i] = 1;
  const out = [];
  for (let i = 0; i < n; i++) if (!can[i] && !shut[i]) out.push(i);
  return out;
}

export function pathTo(g, i) {
  const acts = [];
  for (let k = i; g.parent[k] >= 0; k = g.parent[k]) acts.push(g.via[k]);
  acts.reverse();
  let s = initial(g.cfg);
  const steps = [];
  for (const a of acts) { const r = step(s, a, g.cfg); steps.push({ action: a, text: describe(s, a), ok: r.ok }); s = r.state; }
  return { steps, state: s };
}

export function analyse(g) {
  const goals = [...g.complete, ...g.cap];
  const verdicts = [];
  const put = (id, says, bad) => verdicts.push({ id, says, holds: !bad.length, violations: bad.length, ...(bad.length ? { example: pathTo(g, bad[0]) } : {}) });
  put("P1", "from every open state the build can still complete", unreachable(g, goals, () => true));
  put("P1w", "... without outside help or a check that fails by chance", unreachable(g, goals, (f) => !(f & 1)));
  put("P1h", "... following only impl_status.next", unreachable(g, goals, (f) => f & 2));
  put("P1b", "every open state names a call that is accepted, or a worker to wait for", g.hintless);
  for (const p of props) put(p.id, p.says, g.viol.has(p.id) ? [g.viol.get(p.id)] : []);
  put("P3", "a closed build accepts nothing", g.viol.has("P3") ? [g.viol.get("P3")] : []);
  return verdicts;
}

export function check(name, over = {}, opts = {}) {
  const cfg = { ...config(name), ...over };
  const g = explore(cfg, opts);
  return { config: typeof name === "string" ? name : "custom", states: g.count, transitions: g.transitions, complete: g.complete.length, at_cap: g.cap.length, covered: Object.fromEntries(g.covered), verdicts: analyse(g), graph: g };
}

async function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1]; };
  const list = (n) => (argv.includes(n) ? { [n.slice(2)]: arg(n).split(",").filter((x) => x && x !== "none") } : {});
  const which = arg("--config") ?? "small", all = which === "all" ? Object.keys(configs) : [which];
  const reports = [];
  let bad = false;
  for (const name of all) {
    const t0 = Date.now();
    const r = check(name, { ...list("--fix"), ...list("--drop") }, { symmetry: !argv.includes("--no-symmetry"), limit: Number(arg("--limit") ?? 5e6) });
    delete r.graph;
    r.seconds = (Date.now() - t0) / 1000;
    reports.push(r);
    console.log(`${name}: ${r.states} states, ${r.transitions} transitions, ${r.seconds.toFixed(1)} s`);
    for (const v of r.verdicts) {
      bad ||= !v.holds;
      console.log(`  ${v.holds ? "holds   " : "VIOLATED"} ${v.id}: ${v.says}${v.holds ? "" : ` (${v.violations} state(s)); shortest:`}`);
      if (!v.holds) v.example.steps.forEach((x, i) => console.log(`      ${i + 1}. ${x.text}${x.ok ? "" : "  [refused]"}`));
    }
  }
  if (arg("--json")) (await import("node:fs")).writeFileSync(arg("--json"), JSON.stringify(reports, null, 1) + "\n");
  return bad ? 1 : 0;
}
if (typeof process !== "undefined" && process.argv?.[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href)
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.message); process.exitCode = 2; });
