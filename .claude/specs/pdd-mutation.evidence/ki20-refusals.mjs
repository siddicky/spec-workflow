// KI-20 driver trial: a prefix (build, route, one real iteration) is made once; every run restores the saved state files and
// goes on from there with real calls. Prints JSON lines for the trace check.
import fs from "node:fs"; import path from "node:path";
const T = process.env.TRACKER ?? "../../../plugins/spec-workflow/review-tracker";
const { setupTestEnv } = await import(T + "/test/helpers/env.mjs");
const H = await import(T + "/test/helpers/realign.mjs");
process.env.REVIEW_TRACKER_REX = "0";
const env = setupTestEnv("drv-ki20b-");
const { tools } = await import(T + "/server/review-tracker.mjs");
const D = H.drivers(tools);
H.installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: H.execRules(["AC-1"]) });
const T0 = performance.now(); const flagged = process.argv[2] !== "plain"; const max = Number(process.argv[3] ?? 99);
const exec = (n, weaken) => { const p = path.join(env.root, `ex${n}${weaken}.sh`);
  H.write(p, `#!/bin/sh\nmkdir -p src\necho v${n} > src/f1.txt\n${weaken ? `grep -v 'assert.equal(${n}' test/a.test.mjs > t.tmp; mv t.tmp test/a.test.mjs\n` : ""}git add -A\ngit -c commit.gpgsign=false commit -qm it${n}\n`); fs.chmodSync(p, 0o755); return p; };
const repo = H.makeRepo(env.root, "r", { stateDir: env.stateDir, files: { "test/a.test.mjs": "import {test} from 'node:test';\nimport assert from 'node:assert';\ntest('a',()=>{\n  assert.equal(1,1);\n  assert.equal(2,2);\n  assert.equal(3,3);\n});\n" } });
const run = await H.createNewRulesBuild(tools, env.root, { name: "b", repo, plan_opts: { steps: 1 }, params: { monotonic_gate: true, plan_adherence: true, lane_iter_cap: 2 } });
const st = () => H.read(run.state_file);
const view = () => { const s = st(), t = s.tasks.find((x) => x.id === "T-1"), l = s.lanes.filter((x) => x.task_id === "T-1").at(-1);
  const hist = l?.history ?? []; const lastIter = hist.findLast((h) => Number.isInteger(h.iter) && h.head_sha);
  const lastAtt = hist.findLast((h) => h.attest);
  return { iter: l?.iterations ?? 0, laneStatus: l ? l.status : "checking", taskStatus: t.status === "done" ? "done" : "open", flagged: Object.values(lastIter?.integrity_flags ?? {}).slice(0, 3).flat().length > 0, misses: l?.attest?.flag_misses ?? 0, lastUnanswered: Boolean(lastAtt?.unanswered_flags?.length), reviewRule: Boolean(t.review_rule), repeatMiss: hist.some((h) => h.attest && h.unanswered_flags?.length > 0) }; };
const init = view();
await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
const { lane } = await D.iterate(run, "T-1", exec(1, flagged));
const afterIter = view();
if (process.env.SHOW) { const l = st().lanes[0]; console.error(Object.keys(l), JSON.stringify(l.history).slice(0, 1500)); }
const outDir = path.dirname(run.state_file); const save = path.join(env.root, "save");
const skip = (src) => !src.includes("/worktrees");
const copy = (a, b) => fs.cpSync(a, b, { recursive: true, filter: skip });
copy(outDir, path.join(save, "out")); copy(env.stateDir, path.join(save, "state"));
const restore = () => { for (const f of fs.readdirSync(outDir)) if (f !== "worktrees") fs.rmSync(path.join(outDir, f), { recursive: true, force: true }); copy(path.join(save, "out"), outDir); fs.rmSync(env.stateDir, { recursive: true, force: true }); copy(path.join(save, "state"), env.stateDir); };
const prefixMs = Math.round(performance.now() - T0);
const recordRefused = async () => { try { await D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id }); return false; } catch (e) { return e.message; } };
const attest = async (v, a, notes) => {
  const at = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id }); const assigned = view();
  const flag = a === "NONE" || !flagged ? "" : `FLAG J-1: ${a} — looked\n`;
  const block = notes && v !== "FIXED" ? "REPRO R-1: a remark\nFILE: test/remark.test.mjs\nCMD: node test/remark.test.mjs\nCITES: none\nREALISM: EDGE — trigger: x; signal: y\n```js\nthrow new Error('x')\n```\n\n" : "";
  H.write(at.output_file, `${block}${flag}PLAN: FOLLOWS\nATTEST T-1: ${v} — looked\n`);
  const res = await D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  return { assigned, res, after: view() };
};
let n = 0; const ms = [];
const seqs = []; for (const v of ["FIXED", "PARTIAL", "NOT-FIXED"]) for (const a of flagged ? ["OK", "PROBLEM", "NONE"] : ["NONE"]) for (const c of [false, true]) seqs.push([v, a, c]);
const scen = [...seqs.filter((s) => !flagged || s[1] !== "NONE").map((s) => [s]), ...(flagged ? ["FIXED", "PARTIAL", "NOT-FIXED"].flatMap((m) => seqs.map((s) => [[m, "NONE", false], s])) : [])];
for (const sc of scen.slice(0, max)) {
  const t = performance.now(); restore(); n++;
  const lines = [{ action: "Init", inputs: {}, state: init }, { action: "Iterate", inputs: {}, state: afterIter }];
  try { await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" }); } catch { lines.push({ action: "Iterate", inputs: {}, refused: true, state: view() }); }
  for (const [v, a, c] of sc) {
    if (view().laneStatus === "attesting") { const why = await recordRefused(); if (!why) throw new Error("not refused"); globalThis.whys = (globalThis.whys ?? new Set()).add(why.replace(/L-\d+/, "L").slice(0, 90));
      lines.push({ action: "Record", inputs: { v, a, converges: c && v !== "FIXED" }, refused: true, state: view() }); if (a === "NONE") lines.push({ action: "FirstMiss", inputs: { v }, refused: true, state: view() }); }
    const r = await attest(v, a, c); lines.push({ action: "AssignAttest", inputs: {}, state: r.assigned });
    // one call, two model actions: the tool's own answer says which one it took; the other did not happen for these inputs
    if (r.res.needs_reattest) lines.push({ action: "Record", inputs: { v, a, converges: c && v !== "FIXED" }, refused: true, state: r.assigned });
    else if (a === "NONE") lines.push({ action: "FirstMiss", inputs: { v }, refused: true, state: r.assigned });
    lines.push(r.res.needs_reattest ? { action: "FirstMiss", inputs: { v }, state: r.after } : { action: "Record", inputs: { v, a, converges: c && v !== "FIXED" }, state: r.after });
  }
  for (const l of lines) console.log(JSON.stringify({ run: n, ...l })); console.log(JSON.stringify({ run: n, end: true }));
  ms.push(Math.round(performance.now() - t));
}
console.error(`${flagged ? "flagged" : "plain"}: prefix ${prefixMs} ms; ${n} runs, mean ${Math.round(ms.reduce((a, b) => a + b, 0) / n)} ms, max ${Math.max(...ms)}`);
console.error([...(globalThis.whys ?? [])]); env.cleanup(); process.exit(0);
