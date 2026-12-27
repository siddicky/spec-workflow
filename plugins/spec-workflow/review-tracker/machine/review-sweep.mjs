#!/usr/bin/env node
// node machine/review-sweep.mjs <from> <to> [examples] : seeded trials of the real review tools, tallied by how they end.
process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const { setupTestEnv } = await import("../test/helpers/env.mjs");
const env = setupTestEnv("review-sweep-");
const { trial } = await import("./review-drive.mjs");
const api = await import("../server/review-tracker.mjs");
const [from = 1, to = 100, show] = process.argv.slice(2);
const only = process.env.SWEEP_CONFIG ? { config: JSON.parse(process.env.SWEEP_CONFIG) } : {};
const tally = {}; const examples = {}; const guards = {}; const t0 = Date.now();
const add = (k, seed, x) => { tally[k] = (tally[k] ?? 0) + 1; if ((examples[k] ??= []).length < 3) examples[k].push({ seed, ...x }); };
const norm = (m) => String(m).replace(/F-\d+/g, "F").replace(/\bD\d+\b/g, "D").replace(/[0-9a-f]{30,}/g, "SHA").replace(/\/\S+/g, "PATH").replace(/\d+/g, "N").slice(0, 200);
for (let seed = Number(from); seed <= Number(to); seed++) {
  let r;
  try { r = trial(api, env, seed, only); } catch (e) { add(`HARNESS ${e.stack.slice(0, 300)}`, seed); continue; }
  add(`${r.end}${r.at ? `:${r.at}: ${norm(r.message)}` : ["livelock", "stuck"].includes(r.end) ? `:${r.phase}: ${norm(r.message)}` : ""}${r.solved ? ` | solver ${r.solved.open ? "OPEN" : r.solved.cap ? "cap" : `NO ${norm(r.solved.why)}`}` : ""}`, seed, { cfg: r.cfg, message: r.message, step: r.step, why: r.solved?.why });
  if (r.carried) add(`  carried on: ${r.carried.end}${r.carried.at ? `:${r.carried.at}: ${norm(r.carried.message)}` : ["livelock", "stuck", "held", "cap"].includes(r.carried.end) ? `: ${norm(r.carried.message ?? r.carried.gate?.reasons)}` : ""}`, seed);
  for (const b of r.broken) add(`UNLISTED ${b.entity} ${b.from} -> ${b.to} by ${b.tool}`, seed);
  for (const c of r.crashes) add(`CRASH ${c.tool} ${norm(c.error)}`, seed);
  for (const [g, n] of Object.entries(r.guards)) guards[g] = (guards[g] ?? 0) + n;
}
for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(v, k, `(seeds ${examples[k].map((e) => e.seed).join(", ")})`);
if (show) console.log(JSON.stringify(examples, null, 1), JSON.stringify(guards, null, 1));
console.log(`${Object.keys(guards).length} guards reached, ${Date.now() - t0} ms`);
env.cleanup();
