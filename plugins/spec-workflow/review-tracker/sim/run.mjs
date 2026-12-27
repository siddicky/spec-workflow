#!/usr/bin/env node
// Simulated whole builds.
//   node sim/run.mjs --builds 40 --seed 1 --profile clean|faulty|adversarial [--jobs 1|2] [--json out.json] [--trace trace.txt] [--explore]
//   node sim/run.mjs --replay 17 --profile faulty          one build, every call printed (also: --scenario file.json)
//   node sim/run.mjs --shrink 17 --profile faulty          the smallest scenario that still ends the same way
//   node sim/run.mjs --directed [--only name]              the directed scenarios (sim/directed.mjs) first, then --builds random ones (0 for none)
// --explore spends half of the builds on variants of the seeds that reached something new.
import fs from "node:fs";
import path from "node:path";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { simulate, scenarioOf } from "./build.mjs";
import { rngOf } from "./rng.mjs";
import { DIRECTED } from "./directed.mjs";
import { shrink } from "./shrink.mjs";
import { machine, load, TRACKER_ROOT } from "./tracker.mjs";

const SELF = fileURLToPath(import.meta.url);
const RECYCLE = 25; // builds per worker process: every tracker restart leaves a module instance behind

export function parse(argv) {
  const o = { builds: 20, seed: 1, profile: "faulty", jobs: 1 };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)$/.exec(argv[i]);
    if (!m) throw new Error(`unknown argument ${argv[i]}`);
    if (["explore", "keep", "directed"].includes(m[1])) o[m[1]] = true;
    else o[m[1]] = argv[++i];
  }
  for (const k of ["builds", "seed", "jobs", "replay", "shrink"]) if (o[k] !== undefined) { o[k] = Number(o[k]); if (!Number.isInteger(o[k])) throw new Error(`--${k} needs a whole number`); }
  if (!["clean", "faulty", "adversarial"].includes(o.profile)) throw new Error("--profile is clean, faulty or adversarial");
  return o;
}
export const line = (e) => `${e.n} ${e.tool ?? `>> ${e.launch}${e.worker ? ` (${e.worker})` : ""}`}${e.deviant ? " (wrong call)" : ""} ${e.args ? JSON.stringify({ ...e.args, run_id: undefined }).slice(0, 200) : ""} => ${e.out}${e.fault ? ` [${e.fault}]` : ""}${e.message ? `: ${e.message}` : ""}${e.broken ? ` !!! ${e.broken}` : ""}`;

// a variant of a scenario that reached something new: other workers and faults on the same plan
export function mutate(sc, seed) {
  const other = scenarioOf(seed, sc.profile);
  const r = rngOf(seed, "mutate");
  return { ...sc, seed, from: sc.seed, executor: r.chance(0.5) ? other.executor : sc.executor, attester: r.chance(0.5) ? other.attester : sc.attester, gate: r.chance(0.5) ? other.gate : sc.gate, faults: r.chance(0.7) ? other.faults.filter((f) => sc.remote || !f.kind.startsWith("remote")).filter((f) => sc.verification.includes("suite") || !/merge_(missing|flaky|zero)/.test(f.kind)) : sc.faults };
}

// Runs scenarios in child processes, `jobs` at a time. next() -> a scenario or null
function sweep(next, jobs, onResult) {
  return Promise.all(Array.from({ length: jobs }, () => new Promise((resolve) => {
    const start = () => {
      let sc = next();
      if (!sc) return resolve();
      const child = fork(SELF, ["--worker", "1"], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
      let err = "", n = 0, finished = false;
      child.stderr.on("data", (d) => { err = (err + d).slice(-1500); });
      child.send(sc);
      child.on("message", (r) => {
        onResult(sc, r);
        sc = ++n < RECYCLE ? next() : null;
        if (sc) child.send(sc);
        else { finished = true; child.disconnect(); }
      });
      child.on("exit", (code) => {
        if (!finished && sc) onResult(sc, { seed: sc.seed, profile: sc.profile, outcome: "simulator_error", class: "simulator_error", why: `the worker died (${code}): ${err}`, calls: 0, refused: 0, ok: {}, tried: {}, coverage: [], transitions: [], refused_hints: [], crashes: [], broken: [], trace: [], faults: [], ms: 0 });
        start();
      });
    };
    start();
  })));
}

const total = (results, key) => { const m = {}; for (const r of results) for (const [k, v] of Object.entries(r[key] ?? {})) m[k] = (m[k] ?? 0) + v; return m; };
export function summarize(results, toolNames, table = null) {
  const n = results.length;
  const count = (f) => results.reduce((m, r) => { const k = f(r); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const sum = (f) => results.reduce((a, r) => a + f(r), 0);
  const ok = {}, tried = {};
  for (const r of results) for (const [from, to] of [[r.ok, ok], [r.tried, tried]]) for (const [k, v] of Object.entries(from)) to[k] = (to[k] ?? 0) + v;
  const edges = total(results, "edges"), guards = total(results, "guards");
  const lying = results.flatMap((r) => r.refused_hints.filter((h) => h.cause === "tracker").map((h) => ({ seed: r.seed, ...h })));
  const aborted = results.filter((r) => !["complete", "wave_cap"].includes(r.outcome));
  return {
    builds: n, outcomes: count((r) => r.outcome), classes: count((r) => r.class),
    not_finished: aborted.length, not_finished_rate: n ? +(aborted.length / n).toFixed(3) : null,
    calls_per_build: n ? +(sum((r) => r.calls) / n).toFixed(1) : null, refused_per_build: n ? +(sum((r) => r.refused) / n).toFixed(2) : null,
    builds_with_untrue_hint: new Set(lying.map((h) => h.seed)).size, untrue_hints: lying.length,
    gaps: results.flatMap((r) => (r.gaps ?? []).map((g) => g.what)).reduce((m, k) => { m[k] = (m[k] ?? 0) + 1; return m; }, {}),
    crashes: sum((r) => r.crashes.length), invariants_broken: sum((r) => r.broken.length), builds_that_shipped_a_flaw: results.filter((r) => r.flaws_shipped?.length).length,
    faults: results.flatMap((r) => r.faults).reduce((m, f) => { m[f.kind] = (m[f.kind] ?? 0) + 1; return m; }, {}),
    tools_succeeded: ok, tools_only_refused: Object.keys(tried).filter((t) => !ok[t]).sort(),
    tools_never_called: toolNames.filter((t) => !tried[t]).sort(),
    ...(table ? {
      edges: { hit: table.edges.filter((e) => edges[e]).length, of: table.edges.length, never: table.edges.filter((e) => !edges[e]) },
      guards: { hit: table.guards.filter((g) => guards[g]).length, of: table.guards.length, never: table.guards.filter((g) => !guards[g]) },
      edge_counts: edges, guard_counts: guards,
    } : {}),
    unexplained_faults: results.flatMap((r) => r.unexplained ?? []).reduce((m, k) => { m[k] = (m[k] ?? 0) + 1; return m; }, {}),
    coverage: new Set(results.flatMap((r) => r.coverage)).size, transitions: [...new Set(results.flatMap((r) => r.transitions))].sort(),
    seconds_per_build: n ? +(sum((r) => r.ms) / n / 1000).toFixed(1) : null,
  };
}

async function main() {
  if (process.argv[2] === "--worker") {
    process.on("message", async (sc) => { process.send(await simulate(sc).catch((e) => ({ seed: sc.seed, profile: sc.profile, outcome: "simulator_error", class: "simulator_error", why: String(e?.stack ?? e).slice(0, 900), calls: 0, refused: 0, ok: {}, tried: {}, coverage: [], transitions: [], refused_hints: [], crashes: [], broken: [], trace: [], faults: [], ms: 0 }))); });
    return;
  }
  const o = parse(process.argv.slice(2));
  if (o.replay !== undefined || o.scenario) {
    const sc = o.scenario ? JSON.parse(fs.readFileSync(o.scenario, "utf8")) : scenarioOf(o.replay, o.profile);
    const r = await simulate(sc, { log: (e) => console.log(line(e)), keep: o.keep });
    console.log(`\n${r.outcome} (${r.class})${r.why ? `: ${r.why}` : ""}${r.root ? `\nkept: ${r.root}` : ""}`);
    if (o.json) fs.writeFileSync(o.json, JSON.stringify({ scenario: sc, result: r }, null, 1));
    process.exit(0);
  }
  if (o.shrink !== undefined) {
    const { scenario, result, tries } = await shrink(scenarioOf(o.shrink, o.profile), { log: (t) => console.error(t) });
    console.log(result.trace.map(line).join("\n"));
    console.log(`\n${result.outcome} (${result.class}) after ${tries} tries: ${result.why}\n${JSON.stringify(scenario)}`);
    if (o.json) fs.writeFileSync(o.json, JSON.stringify({ scenario, result }, null, 1));
    process.exit(0);
  }
  const results = [], seen = new Set(), good = [];
  let made = 0;
  const queue = o.directed ? DIRECTED.filter((d) => !o.only || o.only.split(",").includes(d.seed)) : [];
  const count = o.builds + queue.length;
  const next = () => {
    if (queue.length) return queue.shift();
    if (made >= o.builds) return null;
    const seed = o.seed + made++;
    const r = rngOf(seed, "explore");
    return o.explore && good.length && r.chance(0.5) ? mutate(r.pick(good), seed) : scenarioOf(seed, o.profile);
  };
  if (o.trace) fs.writeFileSync(o.trace, "");
  await sweep(next, Math.min(o.jobs, 2), (sc, r) => {
    const fresh = r.coverage.filter((c) => !seen.has(c));
    for (const c of fresh) seen.add(c);
    if (fresh.length) good.push(sc);
    results.push({ ...r, new_coverage: fresh.length, ...(sc.from ? { from: sc.from, scenario: sc } : {}) });
    console.error(`${results.length}/${count} seed ${r.seed}: ${r.outcome}${r.class !== r.outcome ? ` (${r.class})` : ""} ${r.calls} calls, ${r.refused} refused, ${Math.round(r.ms / 1000)} s, +${fresh.length}${r.outcome === "complete" ? "" : `  ${String(r.why).slice(0, 220)}`}`);
    if (o.trace && r.class !== "complete") fs.appendFileSync(o.trace, `## seed ${r.seed} ${r.outcome} (${r.class}): ${r.why}\n${r.trace.map(line).join("\n")}\n\n`);
  });
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  const { tools } = await load("server/review-tracker.mjs");
  results.sort((a, b) => (Number(a.seed) || 0) - (Number(b.seed) || 0));
  const summary = { tracker: TRACKER_ROOT, command: `node sim/run.mjs ${process.argv.slice(2).join(" ")}`, note: "a rate under the simulator's fault mix (sim/scenario.mjs), not a measurement of real builds", ...summarize(results, Object.keys(tools), await machine()) };
  if (o.json) {
    fs.mkdirSync(path.dirname(path.resolve(o.json)), { recursive: true });
    fs.writeFileSync(o.json, JSON.stringify({ summary, builds: results.map(({ trace, coverage, transitions, ok, tried, edges, guards, ...r }) => ({ ...r, ...(r.outcome === "complete" ? {} : { last_calls: trace.slice(-6).map(line) }) })) }, null, 1));
  }
  console.log(JSON.stringify(summary, null, 1));
  process.exit(0);
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) main().catch((e) => { console.error(e.message); process.exit(2); });
