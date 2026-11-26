// The three orchestration changes, all on by default (server/orchestration.mjs, server/ready-time.mjs, impl.mjs):
//   A. the replan signal: reviews in a row that found defects on a task, counted across lanes, with the findings handed to
//      the orchestrator (record_lane_attest and impl_status: replan), the next executor prompt, the next attester prompt
//      (PRIOR lines, parsed and stored, never required), impl_status per-task review, and the final report;
//   B. the task-split lint in parsePlan (and so in preview_plan.mjs);
//   C. ready-work timing and pause: ready_log written by ordinary tool calls, finished_at on the records that read a
//      worker's file, pause_impl_run / unpause_impl_run, the unattended flag, impl_status.next_actions, the final
//      report's "Time waiting";
//   and a tracker from before any of it, which must keep working.
// TypeSafe is unconfigured for the whole process (HOME is an empty directory, no key): no model call is made.
// No lane runs a process: the tests write each worker's result.json and attester output by hand, as impl-seq does.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-orchestration-"));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const { parsePlan } = await import("../server/impl.mjs");
const OR = await import("../server/orchestration.mjs");
const RT = await import("../server/ready-time.mjs");
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
// Give the fixture distinct assignment, finish and record timestamps. The worker span starts at the assignment
// event, which the server stamps after assigned_at (and later still under load), so finish after the latest event.
async function finishFixtureAfter(file, state) {
  const finished = Date.parse(state.events.at(-1).ts) + 10;
  fs.utimesSync(file, new Date(finished), new Date(finished));
  while (Date.now() <= finished) await sleep(5);
}
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
let passed = 0, failed = 0;
const test = async (name, fn) => {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 7).join("\n  ")}`); }
};
const call = async (name, args) => tools[name].run(args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const makeRepo = (name) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const PLAN = `# orchestration fixture
> Status: APPROVED by user on 2026-11-21

## Steps

1. **Write a.** Create \`src/a.txt\`.
   Files: \`src/a.txt\`
   Depends on: none
2. **Write b.** Create \`src/b.txt\`.
   Files: \`src/b.txt\`
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |
| AC-2 | 2 | [static_assertion] [existing] \`test -s README.md\` |

## Verification

- \`test -f README.md\`
`;
let n = 0;
const create = (name, extra = {}, planText = PLAN) => {
  const repo = makeRepo(name);
  const plan = path.join(root, `${name}.plan.md`); write(plan, planText);
  return call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra }).then((run) => ({ run, repo, id: run.run_id, file: run.state_file }));
};
const stateOf = (x) => read(x.file);
const patchState = (x, fn) => { const st = stateOf(x); fn(st); write(x.file, st); };
// Move every timestamp in the tracker back by `ms`, as if the run had started that much earlier: a test that needs a non-zero number of
// rounded minutes shifts the history instead of waiting for it.
const rewind = (x, ms) => patchState(x, (st) => {
  const walk = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) ? new Date(Date.parse(v) - ms).toISOString()
    : Array.isArray(v) ? v.map(walk) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, w]) => [k, walk(w)])) : v;
  for (const k of Object.keys(st)) st[k] = walk(st[k]);
});
const status = (x) => call("impl_status", { run_id: x.id });
const reportOf = (x) => fs.readFileSync(path.join(x.repo, ".spec-ralph", "report.md"), "utf8");
// one iteration of a task: assign, a hand-written result.json (all checks pass), record
const iterate = async (x, task, extra = {}) => {
  const a = await call("assign_lane_iteration", { run_id: x.id, task_id: task, ...extra });
  write(path.join(a.out_dir, "result.json"), { iter: a.iteration, executor_exit: 0, committed: true, setup: [], checks: [], all_passed: true, changed_files: ["src/a.txt"], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] }, head_sha: String(++n).padStart(40, "0") });
  const rec = await call("record_lane_iteration", { run_id: x.id, lane_id: a.lane_id });
  assert.equal(rec.lane_status, "attesting");
  return { a, rec };
};
// one attestation: assign, the attester's output written by hand (`text` is everything before the ATTEST line), record
const attest = async (x, lane, task, verdict, evidence, before = "") => {
  const at = await call("assign_lane_attest", { run_id: x.id, lane_id: lane });
  write(at.output_file, `${before}ATTEST ${task}: ${verdict} — ${evidence}\n`);
  const rec = await call("record_lane_attest", { run_id: x.id, lane_id: lane });
  return { at, rec, prompt: fs.readFileSync(at.prompt_file, "utf8") };
};
const brief = (iv) => iv.map((r) => [r.ready_kind, r.claim_kind, r.lane ?? null, r.wave ?? null, r.ready_at, r.claimed_at, r.waiting_on]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
// what a dispatcher may rely on in impl_status.next_actions, checked wherever a test reads a status
const checkActions = (st) => {
  const calls = st.next.filter((h) => !/^wait for L-\d+/.test(h));
  assert.equal(st.next_actions.length, calls.length, `one next_actions entry per next[] hint that names a call: ${JSON.stringify(st.next)}`);
  for (const a of st.next_actions) {
    assert.deepEqual(Object.keys(a).sort(), ["args", "mechanical", "tool", "why"]);
    assert.ok(tools[a.tool], `${a.tool} is a registered tool`);
    assert.equal(a.args.run_id, st.run_id);
    for (const req of tools[a.tool].schema.required ?? []) if (req !== "run_id") assert.ok(req in a.args, `${a.tool} args carry ${req}: ${JSON.stringify(a.args)}`);
    assert.equal(typeof a.mechanical, "boolean");
    assert.ok(a.why.length > 0);
  }
};
const MECHANICAL = new Set(["assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest", "route_wave", "assign_wave_merge", "record_wave_merge"]);

// The story every replan test reads: T-1 in lane L-1 is rejected twice (the second review answers the first with a PRIOR
// line), the lane is reset, a fresh lane L-2 is rejected once more (its review answers in several spellings), then
// FIXED with no PRIOR line at all. Everything is captured as it happens.
const story = (async () => {
  const x = await create("story", { lane_iter_cap: 8 });
  const s = { x, snaps: {} };
  await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
  s.board0 = await status(x);
  const i1 = await iterate(x, "T-1");
  s.prompt1 = fs.readFileSync(i1.a.prompt_file, "utf8");
  s.at1 = await attest(x, "L-1", "T-1", "PARTIAL", "the history reload lets a late page response write into a disabled store");
  s.board1 = await status(x);
  const i2 = await iterate(x, "T-1");
  s.prompt2 = fs.readFileSync(i2.a.prompt_file, "utf8");
  s.at2 = await attest(x, "L-1", "T-1", "NOT-FIXED", "a queued refresh still writes into the store after sign-out", "PRIOR L-1#1: STILL-BROKEN — the late page response is guarded but the refresh path is not\n");
  s.board2 = await status(x);
  s.events2 = stateOf(x).events.map((e) => e.what);
  await call("reset_lane", { run_id: x.id, lane_id: "L-1" });
  s.i3 = await iterate(x, "T-1", { operator_note: "rule: a response from a disabled store or a previous session must not change the current inbox" });
  s.prompt3 = fs.readFileSync(s.i3.a.prompt_file, "utf8");
  s.at3 = await attest(x, "L-2", "T-1", "PARTIAL", "a late find call still marks the thread read", [
    "PRIOR L-1#1: FIXED — the lookup is guarded now",
    "- PRIOR L-1#2 : still-broken -- a queued refresh still writes",
    "**PRIOR L-1#9**: NOT-CHECKED",
    "PRIOR nonsense",
    "",
  ].join("\n"));
  s.board3 = await status(x);
  s.events3 = stateOf(x).events.map((e) => e.what);
  const i4 = await iterate(x, "T-1");
  s.prompt4 = fs.readFileSync(i4.a.prompt_file, "utf8");
  s.at4 = await attest(x, "L-2", "T-1", "FIXED", "every late response is dropped, checked with the reproduction and the order permutations");
  s.board4 = await status(x);
  return s;
})();
story.catch(() => {}); // a failure here is reported by the first test that reads the story, not as an unhandled rejection

const FOUND = (k) => `${k} reviews in a row found defects. Before fixing the newest one, state the one rule these findings break, audit every place that rule applies, and fix the rule, not the instance.`;

try {
  // ------------------------------------------------------------------------------------------------------------------
  // A. the replan signal
  // ------------------------------------------------------------------------------------------------------------------
  await test("the setting: replan_after defaults to 2, accepts 1..20, reads 0 and false as off, refuses anything else", async () => {
    const d = await create("setting-default");
    assert.equal(d.run.replan_after, 2);
    assert.equal(stateOf(d).replan_after, 2);
    assert.equal((await status(d)).replan_after, 2);
    assert.equal((await create("setting-five", { replan_after: 5 })).run.replan_after, 5);
    assert.equal((await create("setting-zero", { replan_after: 0 })).run.replan_after, 0);
    assert.equal((await create("setting-false", { replan_after: false })).run.replan_after, 0);
    assert.equal(stateOf(await create("setting-false2", { replan_after: false })).replan_after, 0);
    for (const bad of [21, -1, 1.5, "2", true, null]) {
      const repo = makeRepo(`setting-bad-${String(bad)}`);
      const plan = path.join(root, `setting-bad-${String(bad)}.plan.md`); write(plan, PLAN);
      await assert.rejects(call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, replan_after: bad }), { message: "replan_after must be an integer 1..20, or 0 / false for off" }, String(bad));
    }
    assert.deepEqual(Object.keys(d.run.caps).sort(), ["lane_iter_cap", "max_lanes", "wave_cap"], "the setting is not a cap");
    const prop = tools.create_impl_run.schema.properties.replan_after;
    assert.deepEqual(prop.type, ["integer", "boolean"]);
    assert.equal(prop.maximum, 20);
    assert.match(prop.description, /default 2; 0 or false turns it off/);
  });

  await test("a streak counts the reviews in a row that found defects, across lanes: a fresh lane does not reset it, a FIXED does", async () => {
    const s = await story;
    assert.equal(s.at1.rec.review_streak, 1);
    assert.equal(s.at2.rec.review_streak, 2);
    assert.equal(s.at3.rec.review_streak, 3, "L-2 is a fresh lane: the count carries over from L-1");
    assert.equal(s.at4.rec.stance, "FIXED");
    assert.equal("review_streak" in s.at4.rec, false, "a FIXED review leaves no streak");
    const lanes = stateOf(s.x).lanes;
    assert.deepEqual(lanes.map((l) => l.id), ["L-1", "L-2"]);
    const st = OR.reviewStatus(stateOf(s.x), stateOf(s.x).tasks[0], () => root);
    assert.equal(st.streak, 0);
    assert.equal(st.max_streak, 3);
    assert.deepEqual(st.records.map((r) => `${r.lane}#${r.iter} ${r.verdict}`), ["L-1#1 PARTIAL", "L-1#2 NOT-FIXED", "L-2#1 PARTIAL", "L-2#2 FIXED"]);
  });

  await test("below the setting nothing is signalled; at it, record_lane_attest and impl_status carry replan with the findings and one fixed instruction", async () => {
    const s = await story;
    assert.equal("replan" in s.at1.rec, false);
    assert.deepEqual(s.board1.replan, []);
    assert.deepEqual(s.board0.replan, []);
    assert.equal(s.at2.rec.replan.length, 1);
    const r = s.at2.rec.replan[0];
    assert.deepEqual(Object.keys(r), ["task", "streak", "findings", "instruction"]);
    assert.equal(r.task, "T-1");
    assert.equal(r.streak, 2);
    assert.equal(r.instruction, OR.REPLAN_INSTRUCTION);
    assert.match(r.instruction, /Group these findings and name the one rule they break/);
    assert.match(r.instruction, /Pass that rule as operator_note on the next assign_lane_iteration for this task/);
    assert.deepEqual(r.findings.map((f) => `${f.lane}#${f.iter} ${f.verdict}`), ["L-1#1 PARTIAL", "L-1#2 NOT-FIXED"], "oldest first");
    for (const f of r.findings) assert.deepEqual(Object.keys(f), ["lane", "iter", "verdict", "reviewed_sha", "summary", "output_file"]);
    assert.equal(r.findings[0].summary, "the history reload lets a late page response write into a disabled store", "the verdict line's evidence");
    assert.match(r.findings[1].output_file, /lanes\/L-1\/attest-2\.out\.md$/);
    assert.match(r.findings[1].reviewed_sha, /^0+\d+$/);
    assert.equal(r.findings[1].reviewed_sha.length, 40);
    assert.deepEqual(s.board2.replan, s.at2.rec.replan, "impl_status carries the same entry");
    assert.equal(s.board3.replan[0].streak, 3);
    assert.equal(s.board3.replan[0].findings.length, 3);
    assert.deepEqual(s.board4.replan, [], "a FIXED task is not signalled any more");
  });

  await test("one event per streak value, pushed before the attested event so the lane's own event stays last", async () => {
    const s = await story;
    const ev = (events) => events.filter((e) => e.startsWith("replan signal: "));
    assert.equal(ev(s.events2).length, 1);
    assert.equal(ev(s.events2)[0], "replan signal: T-1 has 2 reviews in a row that found defects (L-1#1 PARTIAL, L-1#2 NOT-FIXED)");
    assert.match(s.events2.at(-1), /^lane L-1 attested NOT-FIXED by codex -> checking$/);
    assert.equal(s.events2.at(-2), ev(s.events2)[0]);
    assert.equal(ev(s.events3).length, 2);
    assert.equal(ev(s.events3)[1], "replan signal: T-1 has 3 reviews in a row that found defects (L-1#1 PARTIAL, L-1#2 NOT-FIXED, L-2#1 PARTIAL)");
    assert.match(s.events3.at(-1), /^lane L-2 attested PARTIAL by codex -> checking$/);
    assert.equal(RT.classifyEvent(ev(s.events3)[0]).type, "replan_signal");
    assert.equal(RT.classifyEvent(ev(s.events3)[0]).informational, true);
    assert.equal(stateOf(s.x).events.filter((e) => e.what.startsWith("replan signal: ")).length, 2, "the FIXED review adds none");
  });

  await test("the next executor prompt for the task lists every earlier finding of every lane, oldest first; from the setting on it says to fix the rule", async () => {
    const s = await story;
    const H = "## Earlier review findings on this task (all lanes)";
    assert.equal(s.prompt1.includes(H), false, "no review yet");
    // streak 1 (below the setting): the finding is shown, the sentence is not
    assert.ok(s.prompt2.includes(H));
    assert.match(s.prompt2, /rejected this task 1 time\(s\) in a row, in every lane that worked on it\. Oldest first:\n- L-1#1 PARTIAL \(reviewed 0{10}\): the history reload lets a late page response write into a disabled store\n/);
    assert.equal(s.prompt2.includes("reviews in a row found defects"), false);
    // streak 2 on a fresh lane: both findings of the lane before it, and the instruction
    assert.ok(s.prompt3.includes(H));
    const i1 = s.prompt3.indexOf("- L-1#1 PARTIAL");
    const i2 = s.prompt3.indexOf("- L-1#2 NOT-FIXED");
    assert.ok(i1 > 0 && i2 > i1, "oldest first");
    assert.ok(s.prompt3.includes(FOUND(2)), "N reviews in a row found defects. Before fixing the newest one, state the one rule these findings break, audit every place that rule applies, and fix the rule, not the instance.");
    assert.ok(s.prompt3.includes("## Operator guidance for this assignment\nrule: a response from a disabled store or a previous session must not change the current inbox"), "the orchestrator's operator_note comes after it");
    assert.ok(s.prompt3.indexOf(H) < s.prompt3.indexOf("## Operator guidance"));
    // a lane's own reviewer feedback stays, and the section does not replace it
    assert.match(s.prompt2, /## Reviewer feedback \(codex: PARTIAL\)/);
    assert.ok(s.prompt4.includes(FOUND(3)));
    assert.equal(s.prompt4.split("\n").filter((l) => /^- L-\d#\d /.test(l)).length, 3);
  });

  await test("the list is bounded: the last 8 findings, each summary at most 400 characters", async () => {
    const x = await create("bounded", { lane_iter_cap: 12 });
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
    const long = "x".repeat(900);
    for (let k = 1; k <= 10; k++) {
      await iterate(x, "T-1");
      await attest(x, "L-1", "T-1", "PARTIAL", `finding ${k} ${long}`);
    }
    const next = await call("assign_lane_iteration", { run_id: x.id, task_id: "T-1" });
    const prompt = fs.readFileSync(next.prompt_file, "utf8");
    const lines = prompt.split("\n").filter((l) => /^- L-1#\d+ PARTIAL/.test(l));
    assert.equal(lines.length, 8);
    assert.match(lines[0], /^- L-1#3 PARTIAL/, "oldest of the last eight");
    assert.match(lines[7], /^- L-1#10 PARTIAL/);
    assert.match(prompt, /rejected this task 10 time\(s\) in a row, in every lane that worked on it \(the last 8 are listed\)/);
    for (const l of lines) assert.ok(l.length < 480, `a line is bounded: ${l.length}`);
    assert.ok(prompt.includes(FOUND(10)));
    const st = await status(x);
    assert.equal(st.replan[0].streak, 10);
    assert.equal(st.replan[0].findings.length, 8);
    for (const f of st.replan[0].findings) assert.ok(f.summary.length <= 400);
    await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
  });

  await test("the next attester prompt lists the same findings and asks for a PRIOR line each, before the ATTEST line; the first review has none", async () => {
    const s = await story;
    const H = "## Earlier review findings on this task (answer each)";
    assert.equal(s.at1.prompt.includes(H), false);
    assert.ok(s.at2.prompt.includes(H));
    assert.ok(s.at2.prompt.includes("- L-1#1 PARTIAL (reviewed 0000000000): the history reload lets a late page response write into a disabled store"));
    assert.ok(s.at2.prompt.includes("`PRIOR <lane>#<iter>: FIXED|STILL-BROKEN|NOT-CHECKED — <reason>`"));
    assert.ok(s.at2.prompt.includes("`PRIOR L-1#1: STILL-BROKEN — <what still fails>`"), "an example with a real id");
    assert.ok(s.at2.prompt.indexOf(H) < s.at2.prompt.indexOf("Decide whether the task is FIXED"));
    assert.ok(s.at2.prompt.indexOf("PRIOR <lane>#<iter>") < s.at2.prompt.lastIndexOf("ATTEST T-1: FIXED|PARTIAL|NOT-FIXED"), "the ATTEST line stays last");
    assert.match(s.at2.prompt, /A defect in a different place than the earlier ones is a new finding, not a failed repair/);
    // the third review (fresh lane) sees both findings of the lane before it
    assert.ok(s.at3.prompt.includes("- L-1#1 PARTIAL") && s.at3.prompt.includes("- L-1#2 NOT-FIXED"));
    assert.ok(s.at3.prompt.includes("`PRIOR L-1#1: STILL-BROKEN"));
  });

  await test("PRIOR lines are parsed tolerantly, stored on the attest record and its history entry, shown in the answer; a missing line never refuses the record", async () => {
    const s = await story;
    assert.deepEqual(s.at2.rec.prior, [{ lane: "L-1", iter: 1, verdict: "STILL-BROKEN", reason: "the late page response is guarded but the refresh path is not" }]);
    assert.deepEqual(s.at3.rec.prior, [
      { lane: "L-1", iter: 1, verdict: "FIXED", reason: "the lookup is guarded now" },
      { lane: "L-1", iter: 2, verdict: "STILL-BROKEN", reason: "a queued refresh still writes" },
      { lane: "L-1", iter: 9, verdict: "NOT-CHECKED", reason: null },
    ], "list marker, bold, spacing, case, '--' and a missing reason; 'PRIOR nonsense' is ignored");
    const st = stateOf(s.x);
    const l2 = st.lanes.find((l) => l.id === "L-2");
    const entry = l2.history.find((h) => h.attest === "PARTIAL");
    assert.deepEqual(entry.prior, s.at3.rec.prior);
    assert.equal(entry.reviewed_iter, 1);
    assert.equal(entry.summary, "a late find call still marks the thread read");
    assert.match(entry.output_file, /lanes\/L-2\/attest-1\.out\.md$/);
    assert.match(entry.finished_at, /^\d{4}-\d\d-\d\dT/);
    // never required: the FIXED review of L-2 answered nothing and was recorded
    assert.equal(s.at4.rec.stance, "FIXED");
    assert.equal("prior" in s.at4.rec, false);
    assert.deepEqual(l2.attest.prior, [], "an attestation with no PRIOR line stores an empty list");
    assert.deepEqual(OR.parsePrior("PRIOR L-3#12: fixed\n`PRIOR L-3#12: STILL_BROKEN — later line wins`\n"), [{ lane: "L-3", iter: 12, verdict: "STILL-BROKEN", reason: "later line wins" }]);
    assert.deepEqual(OR.parsePrior("no such line\nPRIOR L-1: FIXED\nPRIOR L-1#2 MAYBE"), []);
    assert.deepEqual(OR.parsePrior(undefined), []);
  });

  await test("impl_status shows per task which earlier findings still stand: a fresh finding is told from a failed repair", async () => {
    const s = await story;
    const t = (b) => b.tasks.find((x) => x.id === "T-1");
    assert.equal("review" in t(s.board0), false);
    assert.deepEqual(t(s.board1).review, { streak: 1, max_streak: 1, findings: [{ id: "L-1#1", lane: "L-1", iter: 1, verdict: "PARTIAL", status: "latest" }], standing: ["L-1#1"] });
    const r2 = t(s.board2).review;
    assert.equal(r2.replan, true);
    assert.deepEqual(r2.findings.map((f) => `${f.id}:${f.status}`), ["L-1#1:still_broken", "L-1#2:latest"], "the second review said L-1#1 is still broken");
    const r3 = t(s.board3).review;
    assert.deepEqual(r3.findings.map((f) => `${f.id}:${f.status}`), ["L-1#1:fixed", "L-1#2:still_broken", "L-2#1:latest"], "the latest PRIOR line for each finding decides");
    assert.deepEqual(r3.standing, ["L-1#2", "L-2#1"], "L-1#1 was repaired; L-1#2 still fails; L-2#1 is new");
    assert.equal("review" in t(s.board4), false, "FIXED clears it");
    assert.equal(s.board3.next_actions.every((a) => a.tool !== "assign_lane_iteration" || a.mechanical === false), true);
  });

  await test("a threshold above the streak shows the findings without the instruction and signals nothing; replan_after 0 turns the whole signal off", async () => {
    const hi = await create("threshold", { replan_after: 3 });
    await call("route_wave", { run_id: hi.id, candidates: [{ task_id: "T-1" }] });
    await iterate(hi, "T-1");
    await attest(hi, "L-1", "T-1", "PARTIAL", "one");
    await iterate(hi, "T-1");
    const two = await attest(hi, "L-1", "T-1", "PARTIAL", "two");
    assert.equal(two.rec.review_streak, 2);
    assert.equal("replan" in two.rec, false, "2 < 3");
    assert.deepEqual((await status(hi)).replan, []);
    assert.equal(stateOf(hi).events.some((e) => e.what.startsWith("replan signal")), false);
    const p = await call("assign_lane_iteration", { run_id: hi.id, task_id: "T-1" });
    const prompt = fs.readFileSync(p.prompt_file, "utf8");
    assert.ok(prompt.includes("## Earlier review findings on this task (all lanes)"));
    assert.ok(prompt.includes("- L-1#2 PARTIAL"));
    assert.equal(prompt.includes("reviews in a row found defects"), false, "below the setting there is no instruction");
    write(path.join(p.out_dir, "result.json"), { iter: p.iteration, executor_exit: 0, committed: true, setup: [], checks: [], all_passed: true, changed_files: ["a"], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] }, head_sha: String(++n).padStart(40, "0") });
    await call("record_lane_iteration", { run_id: hi.id, lane_id: "L-1" });
    const three = await attest(hi, "L-1", "T-1", "PARTIAL", "three");
    assert.equal(three.rec.replan[0].streak, 3, "3 >= 3");
    await call("close_impl_run", { run_id: hi.id, outcome: "aborted" });

    const off = await create("off", { replan_after: false });
    await call("route_wave", { run_id: off.id, candidates: [{ task_id: "T-1" }] });
    let last;
    for (let k = 1; k <= 4; k++) {
      await iterate(off, "T-1");
      last = await attest(off, "L-1", "T-1", "PARTIAL", `finding ${k}`);
      assert.equal("replan" in last.rec, false);
      assert.equal(last.prompt.includes("Earlier review findings"), false, "the attester prompt is what it was");
    }
    const st = await status(off);
    assert.deepEqual(st.replan, []);
    assert.equal(st.replan_after, 0);
    assert.equal(st.tasks[0].review, undefined);
    assert.equal(stateOf(off).events.some((e) => e.what.startsWith("replan signal")), false);
    const q = await call("assign_lane_iteration", { run_id: off.id, task_id: "T-1" });
    assert.equal(fs.readFileSync(q.prompt_file, "utf8").includes("Earlier review findings"), false, "the executor prompt is what it was");
    assert.ok(st.next_actions.every((a) => a.mechanical === MECHANICAL.has(a.tool) || a.tool === "route_wave"));
    await call("close_impl_run", { run_id: off.id, outcome: "aborted" });
    assert.match(reportOf(off), /## Review streaks\n\nThe replan signal was off for this run \(replan_after 0\)\./);
  });

  await test("the final report has a Review streaks section: the tasks that reached the setting, their longest streak, whether they ended FIXED", async () => {
    const s = await story;
    const done = await call("close_impl_run", { run_id: s.x.id, outcome: "aborted", reason: "fixture" });
    const md = reportOf(s.x);
    assert.match(md, /## Review streaks\n\nReviews in a row that found defects, per task \(replan_after 2\):\n\n\| task \| max streak \| reviews \| ended \|\n\|---\|---\|---\|---\|\n\| T-1 \| 3 \| 4 \| FIXED \|\n/);
    assert.deepEqual(done.review_streaks, [{ task: "T-1", max_streak: 3, ended: "FIXED" }]);
    // a task that never got there is not listed, and one that did and did not end FIXED says so
    const x = await create("streak-report");
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
    await iterate(x, "T-1");
    await attest(x, "L-1", "T-1", "PARTIAL", "a");
    await iterate(x, "T-1");
    await attest(x, "L-1", "T-1", "NOT-FIXED", "b");
    await iterate(x, "T-2");
    await attest(x, "L-2", "T-2", "PARTIAL", "c");
    const closed = await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
    assert.match(reportOf(x), /\| T-1 \| 2 \| 2 \| not FIXED \(active\) \|/);
    assert.equal(/\| T-2 \|/.test(reportOf(x).split("## Review streaks")[1].split("## Time waiting")[0]), false);
    assert.deepEqual(closed.review_streaks, [{ task: "T-1", max_streak: 2, ended: "not FIXED (active)" }]);
    const none = await create("streak-none");
    await call("close_impl_run", { run_id: none.id, outcome: "aborted" });
    assert.match(reportOf(none), /## Review streaks\n\nNo task had 2 reviews in a row that found defects\./);
  });

  await test("a legacy attest history (only attest, by, ts, snapshot) still gives the streak, the findings and their summaries, from the output files", async () => {
    const x = await create("legacy-history");
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
    await iterate(x, "T-1");
    await attest(x, "L-1", "T-1", "PARTIAL", "the first defect in words");
    await iterate(x, "T-1");
    await attest(x, "L-1", "T-1", "PARTIAL", "the second defect in words");
    patchState(x, (st) => {
      for (const l of st.lanes) {
        for (const h of l.history) for (const k of ["reviewed_iter", "summary", "output_file", "finished_at", "prior"]) delete h[k];
        delete l.attest.prior; delete l.attest.finished_at;
      }
    });
    const st = await status(x);
    assert.equal(st.replan.length, 1);
    assert.equal(st.replan[0].streak, 2);
    assert.deepEqual(st.replan[0].findings.map((f) => [f.lane, f.iter, f.summary]), [["L-1", 1, "the first defect in words"], ["L-1", 2, "the second defect in words"]]);
    assert.match(st.replan[0].findings[0].output_file, /lanes\/L-1\/attest-1\.out\.md$/);
    await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
  });

  // ------------------------------------------------------------------------------------------------------------------
  // B. the task-split lint
  // ------------------------------------------------------------------------------------------------------------------
  const TAIL = "one acceptance decision covers all of them, so no part can finish while another is repaired. Split the step by behaviour that can be verified independently (see the plan-format doc)";
  const splitPlan = ({ pins = { 1: 9 }, files = "`src/a.ts`" } = {}) => {
    const pinLines = Object.entries(pins).flatMap(([ac, k]) => Array.from({ length: k }, (_, i) => `- P-${ac}.${i + 1} behaviour ${ac}.${i + 1} of the step`));
    return `# split\n> Status: APPROVED by user\n\n## Steps\n\n1. **Big step.** Do the things.\n   Files: ${files}\n   Depends on: none\n2. **Small step.** One thing.\n   Files: \`docs/x.md\`\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n| AC-2 | 1 | [static_assertion] [existing] \`test -s README.md\` |\n| AC-3 | 2 | [static_assertion] [existing] \`test -e README.md\` |\n\n## Verification\n\n- \`test -f README.md\`\n\n## Pins\n\n${pinLines.join("\n")}\n`;
  };
  const lint = (plan, repo) => parsePlan(plan, process.env.PATH, repo).warnings.filter((w) => /^T-\d+ carries /.test(w));
  const lintRepo = makeRepo("lint");
  await test("split lint: a step that carries more than 8 pins gets one warning naming the ACs; 8 or fewer stay quiet", async () => {
    assert.equal(OR.SPLIT_PINS_MAX, 8);
    assert.deepEqual(lint(splitPlan({ pins: { 1: 9 } }), lintRepo), [`T-1 carries 9 pins across AC-1: ${TAIL}`]);
    assert.deepEqual(lint(splitPlan({ pins: { 1: 8 } }), lintRepo), []);
    // the pins of every AC the step delivers add up
    assert.deepEqual(lint(splitPlan({ pins: { 1: 5, 2: 4 } }), lintRepo), [`T-1 carries 9 pins across AC-1, AC-2: ${TAIL}`]);
    assert.deepEqual(lint(splitPlan({ pins: { 1: 4, 2: 4 } }), lintRepo), []);
    // a pin on the other step's AC is that step's, not this one's
    assert.deepEqual(lint(splitPlan({ pins: { 1: 4, 2: 4, 3: 6 } }), lintRepo), []);
    assert.deepEqual(lint(splitPlan({ pins: { 3: 9 } }), lintRepo), [`T-2 carries 9 pins across AC-3: ${TAIL}`]);
  });

  await test("split lint: files in 3 or more top-level areas and 5 or more pins is warned about too, as one warning per step", async () => {
    const three = "`src/a.ts`, `tests/a.test.ts`, `docs/a.md`";
    const msg = (areas) => `T-1 carries 5 pins across AC-1 and its files span 3 areas (${areas}): ${TAIL}`;
    assert.deepEqual(lint(splitPlan({ pins: { 1: 5 }, files: three }), lintRepo), [msg("docs, src, tests")]);
    assert.deepEqual(lint(splitPlan({ pins: { 1: 4 }, files: three }), lintRepo), [], "4 pins");
    assert.deepEqual(lint(splitPlan({ pins: { 1: 5 }, files: "`src/a.ts`, `src/b.ts`, `tests/a.test.ts`" }), lintRepo), [], "2 areas");
    assert.deepEqual(lint(splitPlan({ pins: { 1: 5 }, files: "`package.json`, `src/a.ts`, `tests/a.test.ts`" }), lintRepo), [], "a root file is no area");
    assert.deepEqual(lint(splitPlan({ pins: { 1: 5 }, files: "`apps/web/a.ts`, `apps/api/b.ts`, `packages/ui/c.ts`" }), lintRepo), [msg("apps/api, apps/web, packages/ui")], "a monorepo container counts one level down");
    assert.equal(lint(splitPlan({ pins: { 1: 9 }, files: three }), lintRepo).length, 1, "over 8 pins: the first warning only");
    assert.deepEqual(OR.areasOf(["a.ts", "src/x/y.ts", "src/z.ts", "apps/web/q.ts", "./tests/t.ts"]), ["apps/web", "src", "tests"]);
    assert.equal(OR.SPLIT_AREAS_MIN, 3);
    assert.equal(OR.SPLIT_AREAS_PINS_MIN, 5);
  });

  await test("split lint: create_impl_run's warnings and preview_plan.mjs carry it", async () => {
    const repo = makeRepo("lint-run");
    const plan = path.join(root, "lint-run.plan.md"); write(plan, splitPlan({ pins: { 1: 9 } }));
    const out = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } });
    assert.ok(out.warnings.includes(`T-1 carries 9 pins across AC-1: ${TAIL}`), JSON.stringify(out.warnings));
    await call("close_impl_run", { run_id: out.run_id, outcome: "aborted" });
    const r = spawnSync("node", [path.resolve(rt, "..", "skills", "spec-flow", "scripts", "preview_plan.mjs"), plan, repo], { encoding: "utf8", cwd: repo, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).warnings.includes(`T-1 carries 9 pins across AC-1: ${TAIL}`));
  });

  // ------------------------------------------------------------------------------------------------------------------
  // C. ready-work timing, pause, unattended
  // ------------------------------------------------------------------------------------------------------------------
  await test("ready_log is written by ordinary tool calls and is the same set of intervals the events derive", async () => {
    const s = await story;
    const st = stateOf(s.x);
    assert.ok(Array.isArray(st.ready_log) && st.ready_log.length > 6, "rows written without any per-tool call");
    assert.ok(st.ready_ctx && typeof st.ready_ctx === "object");
    assert.equal(st.ready_log[0].action, "run_created");
    assert.equal(st.ready_log[0].claim, "wave_routed");
    const picked = st.ready_log.find((r) => r.action === "wave_routed");
    assert.equal(picked.task, "T-1");
    assert.equal(picked.claim, "iteration_assigned");
    assert.equal(picked.lane, "L-1", "claimed by the lane assigned for it");
    const opened = st.ready_log.find((r) => r.action === "iteration_recorded" && r.lane === "L-1");
    assert.equal(opened.claim, "attest_assigned");
    assert.ok(st.ready_log.some((r) => r.action === "attested_partial" && r.claim === "iteration_assigned"));
    assert.ok(st.ready_log.some((r) => r.action === "lane_returned" || r.action === "lane_interrupted"), "the reset opened a row for the lane");
    assert.ok(st.ready_log.every((r) => typeof r.ready_at === "string" && r.waiting_on === "orchestrator"));
    const derived = { ...st }; delete derived.ready_log; delete derived.ready_ctx;
    const now = new Date(Date.now() + 60000).toISOString();
    assert.equal(RT.readySummary(st, { now }).source, "explicit");
    assert.equal(RT.readySummary(derived, { now }).source, "derived");
    assert.deepEqual(brief(RT.readyIntervals(st, { now })), brief(RT.readyIntervals(derived, { now })));
    for (const k of ["total_wall_minutes", "worker_minutes", "ready_minutes", "other_minutes"]) assert.deepEqual(RT.readySummary(st, { now })[k], RT.readySummary(derived, { now })[k], k);
    // impl_status trims it to the totals, what is ready now and the longest three
    const t = (await status(s.x)).ready_time;
    assert.deepEqual(Object.keys(t), ["source", "total_wall_minutes", "worker_minutes", "ready_minutes", "other_minutes", "open", "longest"]);
    assert.equal(t.source, "explicit");
    assert.ok(t.longest.length <= 3);
    assert.deepEqual(Object.keys(t.ready_minutes), ["orchestrator", "paused", "decision"]);
    const parts = t.worker_minutes + t.ready_minutes.orchestrator + t.ready_minutes.paused + t.ready_minutes.decision + t.other_minutes;
    assert.ok(Math.abs(parts - t.total_wall_minutes) <= 0.03, `worker + ready + other == wall (each is rounded to 0.01): ${parts} vs ${t.total_wall_minutes}`);
  });

  // The ready-time arithmetic of finished_at (spans, minutes, explicit against derived) is ready-time.mjs's; what only the server decides is
  // that the mtime of the worker's file is what it stores, for each of the three kinds, and that the interval it opens is there.
  await test("finished_at: the mtime of the worker's file is stored on the record, and finished -> recorded is orchestrator time, not worker time", async () => {
    const x = await create("finished");
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
    const a = await call("assign_lane_iteration", { run_id: x.id, task_id: "T-1" });
    const resultFile = path.join(a.out_dir, "result.json");
    write(resultFile, { iter: a.iteration, executor_exit: 0, committed: true, setup: [], checks: [], all_passed: true, changed_files: ["a"], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] }, head_sha: String(++n).padStart(40, "0") });
    await finishFixtureAfter(resultFile, stateOf(x));
    await call("record_lane_iteration", { run_id: x.id, lane_id: a.lane_id });
    const wrote = fs.statSync(resultFile).mtime.toISOString();
    let st = stateOf(x);
    assert.equal(st.lanes[0].history.find((h) => h.iter === 1).finished_at, wrote);
    const now = () => new Date(Date.now() + 1000);
    const gap = RT.readyIntervals(st, { now: now() }).find((r) => r.ready_kind === "executor_finished");
    assert.ok(gap, "the time until the record is ready time");
    assert.equal(gap.ready_at, wrote);
    assert.equal(gap.claim_kind, "iteration_recorded");
    assert.equal(gap.waiting_on, "orchestrator");
    assert.ok(st.ready_log.some((r) => r.action === "executor_finished" && r.finished === true), "and the explicit log has the row too");
    // the attester's output file
    const at = await call("assign_lane_attest", { run_id: x.id, lane_id: a.lane_id });
    write(at.output_file, "ATTEST T-1: FIXED — fine\n");
    await finishFixtureAfter(at.output_file, stateOf(x));
    await call("record_lane_attest", { run_id: x.id, lane_id: a.lane_id });
    const wroteAt = fs.statSync(at.output_file).mtime.toISOString();
    st = stateOf(x);
    assert.equal(st.lanes[0].history.find((h) => h.attest === "FIXED").finished_at, wroteAt);
    assert.equal(st.lanes[0].attest.finished_at, wroteAt);
    assert.ok(RT.readyIntervals(st, { now: now() }).some((r) => r.ready_kind === "attester_finished" && r.ready_at === wroteAt && r.claim_kind === "attested"));
    // the wave merge's result file (written by hand here)
    const m = await call("assign_wave_merge", { run_id: x.id });
    write(m.result_path, { wave: 1, base_sha: git(x.repo, "rev-parse", "HEAD"), head_sha: git(x.repo, "rev-parse", "HEAD"), merged: [], already: [], conflicts: [], errors: [], verification: [], merge_checks: [], local_checks: [] });
    await finishFixtureAfter(m.result_path, stateOf(x));
    await call("record_wave_merge", { run_id: x.id });
    st = stateOf(x);
    assert.equal(st.waves[0].merge.finished_at, fs.statSync(m.result_path).mtime.toISOString());
    assert.ok(RT.readyIntervals(st, { now: now() }).some((r) => r.ready_kind === "merge_finished" && r.claim_kind === "merge_recorded"));
    await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
  });

  await test("pause_impl_run / unpause_impl_run: the pause is stated, assign_* refuse with one error, records keep working, paused time is not orchestrator time", async () => {
    const x = await create("pause");
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
    const a = await call("assign_lane_iteration", { run_id: x.id, task_id: "T-1" });
    assert.equal((await status(x)).pause, null);
    assert.deepEqual(tools.pause_impl_run.schema.required, ["run_id", "reason"]);
    assert.deepEqual(tools.unpause_impl_run.schema.required, ["run_id"]);
    await assert.rejects(call("pause_impl_run", { run_id: x.id }), /reason must be a non-empty string/);
    const p = await call("pause_impl_run", { run_id: x.id, reason: "waiting for the design review" });
    assert.equal(p.paused, true);
    assert.deepEqual(Object.keys(p.pause), ["since", "reason", "by"]);
    assert.equal(p.pause.reason, "waiting for the design review");
    assert.equal(p.pause.by, "operator");
    assert.ok(stateOf(x).events.some((e) => e.what === "run paused: waiting for the design review"));
    // pausing again keeps the first reason and time
    const again = await call("pause_impl_run", { run_id: x.id, reason: "another reason" });
    assert.equal(again.already, true);
    assert.deepEqual(again.pause, p.pause);
    // one clear error from every tool that hands out work
    const msg = new RegExp(`(?:^|: )run ${x.id} is paused \\(waiting for the design review\\) since ${p.pause.since.replace(/[.+]/g, "\\$&")}: call unpause_impl_run first$`);
    for (const [tool, args] of [["assign_lane_iteration", { task_id: "T-2" }], ["assign_lane_attest", { lane_id: "L-1" }], ["assign_wave_merge", {}], ["route_wave", { candidates: [{ task_id: "T-2" }] }], ["open_wave_gate", {}], ["retry_wave_verification", {}]])
      await assert.rejects(call(tool, { run_id: x.id, ...args }), msg, tool);
    // the board leads with the unpause call and names no call the server would refuse
    const st = await status(x);
    assert.deepEqual(st.pause, p.pause);
    assert.match(st.next[0], /^unpause_impl_run \{"run_id":"i-[^"]+"\} — the run is paused since .* by operator: waiting for the design review; assign_\* tools and route_wave refuse until it is unpaused$/);
    assert.ok(st.next.slice(1).every((h) => !/^(assign_|route_wave|open_wave_gate|retry_wave_verification)/.test(h)), JSON.stringify(st.next));
    checkActions(st);
    assert.equal(st.next_actions[0].tool, "unpause_impl_run");
    assert.deepEqual(st.next_actions[0].args, { run_id: x.id });
    assert.ok(st.next_actions.every((q) => q.mechanical === false), "nothing is mechanical while paused");
    // a worker that was already running can still be recorded
    const resultFile = path.join(a.out_dir, "result.json");
    write(resultFile, { iter: 1, executor_exit: 0, committed: true, setup: [], checks: [], all_passed: true, changed_files: ["a"], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] }, head_sha: String(++n).padStart(40, "0") });
    await finishFixtureAfter(resultFile, stateOf(x));
    assert.equal((await call("record_lane_iteration", { run_id: x.id, lane_id: a.lane_id })).lane_status, "attesting");
    // paused time is reported as paused: what is ready while paused waits on the pause
    let t = (await status(x)).ready_time;
    assert.equal(t.open.waiting_on, "paused");
    rewind(x, 5000); // the pause has lasted five seconds
    const u = await call("unpause_impl_run", { run_id: x.id });
    assert.equal(u.paused, false);
    assert.equal(u.window.reason, "waiting for the design review");
    assert.ok(u.minutes > 0.01);
    assert.ok(stateOf(x).events.some((e) => /^run unpaused after [\d.]+ min \(paused since .*: waiting for the design review\)$/.test(e.what)));
    const after = stateOf(x);
    assert.equal(after.pause, null);
    assert.equal(after.pauses.length, 1);
    assert.equal(after.pauses[0].until, u.window.until);
    t = (await status(x)).ready_time;
    assert.ok(t.ready_minutes.paused >= 0.02, `paused minutes: ${t.ready_minutes.paused}`);
    const rows = RT.readyIntervals(after, { now: new Date(Date.now() + 1000) });
    assert.ok(rows.some((r) => r.waiting_on === "paused" && r.ready_kind === "executor_finished"), "a result written during the pause waited for the record as paused time too");
    const paused = rows.find((r) => r.waiting_on === "paused" && r.ready_kind === "iteration_recorded");
    assert.ok(paused, "the lane that waited through the pause is paused time");
    assert.equal(paused.claim_kind, "pause_boundary", "the row is split where the pause ended");
    assert.equal(paused.claimed_at, u.window.until);
    assert.ok(paused.idle_minutes >= 0.02, "and it is idle time owned by the pause, not by the orchestrator");
    assert.ok(rows.some((r) => r.ready_kind === "iteration_recorded" && r.waiting_on === "orchestrator" && r.ready_at === u.window.until), "what follows the pause waits on the orchestrator again");
    assert.equal((await call("unpause_impl_run", { run_id: x.id })).already, true, "unpausing twice is a no-op");
    // and the tools work again
    const at = await call("assign_lane_attest", { run_id: x.id, lane_id: a.lane_id });
    assert.ok(at.output_file);
    assert.equal((await status(x)).next.some((h) => h.startsWith("unpause_impl_run")), false);
    await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
    await assert.rejects(call("pause_impl_run", { run_id: x.id, reason: "late" }), /is closed/);
  });

  await test("unattended: false by default, create_impl_run unattended: true or set_unattended changes it, impl_status shows it", async () => {
    const d = await create("unattended-default");
    assert.equal(d.run.unattended, false);
    assert.equal(stateOf(d).unattended, false);
    let st = await status(d);
    assert.equal(st.unattended, false);
    assert.equal("unattended_note" in st, false);
    const on = await create("unattended-on", { unattended: true });
    assert.equal(on.run.unattended, true);
    assert.equal((await status(on)).unattended, true);
    const repo = makeRepo("unattended-bad"); const plan = path.join(root, "unattended-bad.plan.md"); write(plan, PLAN);
    await assert.rejects(call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, unattended: "yes" }), { message: "unattended must be a boolean" });
    assert.deepEqual(tools.set_unattended.schema.required, ["run_id", "unattended"]);
    const set = await call("set_unattended", { run_id: d.id, unattended: true, reason: "overnight, Sid is asleep" });
    assert.equal(set.unattended, true);
    st = await status(d);
    assert.equal(st.unattended, true);
    assert.equal(st.unattended_note.reason, "overnight, Sid is asleep");
    assert.equal(st.unattended_note.set, true);
    assert.ok(stateOf(d).events.some((e) => e.what === "unattended authorization set: overnight, Sid is asleep"));
    assert.equal(RT.classifyEvent("unattended authorization set: x").type, "unattended_set");
    await call("set_unattended", { run_id: d.id, unattended: false });
    assert.equal((await status(d)).unattended, false);
    assert.ok(stateOf(d).events.some((e) => e.what === "unattended authorization cleared"));
    await assert.rejects(call("set_unattended", { run_id: d.id, unattended: "no" }), { message: "unattended must be a boolean" });
    // a resume can set it too
    const again = await call("create_impl_run", { plan_path: path.join(root, "unattended-default.plan.md"), repo: d.repo, path_env: process.env.PATH, unattended: true });
    assert.equal(again.resumed, true);
    assert.equal(again.unattended, true);
    await call("close_impl_run", { run_id: d.id, outcome: "aborted" });
    await assert.rejects(call("set_unattended", { run_id: d.id, unattended: true }), /is closed/);
  });

  await test("next_actions: one {tool, args, mechanical, why} per next[] hint that names a call; mechanical only where no judgement is needed", async () => {
    const x = await create("actions");
    let st = await status(x);
    checkActions(st);
    assert.equal(st.next_actions[0].tool, "route_wave");
    assert.deepEqual(Array.isArray(st.next_actions[0].args.candidates), true);
    assert.equal(st.next_actions[0].mechanical, true, "route_wave with candidates");
    assert.match(st.next[0], /^route_wave /);
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
    st = await status(x);
    checkActions(st);
    assert.deepEqual(st.next_actions.map((a) => [a.tool, a.args.task_id, a.mechanical]), [["assign_lane_iteration", "T-1", true], ["assign_lane_iteration", "T-2", true]]);
    const a = await iterate(x, "T-1");
    st = await status(x);
    checkActions(st);
    assert.ok(st.next_actions.some((q) => q.tool === "assign_lane_attest" && q.args.lane_id === "L-1" && q.mechanical === true));
    const at = await call("assign_lane_attest", { run_id: x.id, lane_id: "L-1" });
    st = await status(x);
    checkActions(st);
    const rec = st.next_actions.find((q) => q.tool === "record_lane_attest");
    assert.deepEqual(rec.args, { run_id: x.id, lane_id: "L-1" });
    assert.equal(rec.mechanical, true);
    assert.match(rec.why, /after the attester finishes/);
    write(at.output_file, "ATTEST T-1: FIXED — done\n");
    await call("record_lane_attest", { run_id: x.id, lane_id: "L-1" });
    // T-2's lane: running, then a wait hint (no entry), then its record
    const b = await call("assign_lane_iteration", { run_id: x.id, task_id: "T-2" });
    st = await status(x);
    checkActions(st);
    assert.ok(st.next.some((h) => /^wait for L-2 /.test(h)));
    assert.ok(st.next_actions.every((q) => q.tool !== "record_lane_iteration"), "the lane is still running");
    write(path.join(b.out_dir, "result.json"), { iter: 1, executor_exit: 0, committed: true, setup: [], checks: [], all_passed: true, changed_files: ["a"], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] }, head_sha: String(++n).padStart(40, "0") });
    st = await status(x);
    checkActions(st);
    assert.ok(st.next_actions.some((q) => q.tool === "record_lane_iteration" && q.args.lane_id === "L-2" && q.mechanical === true));
    await call("record_lane_iteration", { run_id: x.id, lane_id: "L-2" });
    const at2 = await call("assign_lane_attest", { run_id: x.id, lane_id: "L-2" });
    write(at2.output_file, "ATTEST T-2: FIXED — done\n");
    await call("record_lane_attest", { run_id: x.id, lane_id: "L-2" });
    st = await status(x);
    checkActions(st);
    assert.deepEqual(st.next_actions.map((q) => [q.tool, q.mechanical]), [["assign_wave_merge", true]]);
    const m = await call("assign_wave_merge", { run_id: x.id });
    st = await status(x);
    checkActions(st);
    assert.ok(st.next_actions.some((q) => q.tool === "record_wave_merge" && q.mechanical === true));
    write(m.result_path, { wave: 1, base_sha: git(x.repo, "rev-parse", "HEAD"), head_sha: git(x.repo, "rev-parse", "HEAD"), merged: [], already: [], conflicts: [], errors: [], verification: [], merge_checks: [], local_checks: [] });
    await call("record_wave_merge", { run_id: x.id });
    st = await status(x);
    checkActions(st);
    const gate = st.next_actions.find((q) => q.tool === "open_wave_gate");
    assert.ok(gate, JSON.stringify(st.next));
    assert.equal(gate.mechanical, false, "a gate is a decision");
    await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
    st = await status(x);
    assert.deepEqual(st.next, []);
    assert.deepEqual(st.next_actions, []);
    assert.equal(st.status, "closed");
    // nextActions on its own: the close, a hold, a proposal and a resolve_task are never mechanical
    const acts = OR.nextActions("r1", [
      'close_impl_run {"run_id":"r1","outcome":"aborted","reason":"x"}',
      "close_impl_run outcome=complete",
      'resolve_remote_hold {"run_id":"r1","incident_id":"a","resolution":"external_movement","evidence":"<attribution evidence>"}',
      "route_wave with a {new:{title, ac_refs, rationale}} proposal for the fix: x",
      'route_wave {"run_id":"r1","candidates":[]} opens a verification wave',
      "reset_lane L-3 then assign_lane_iteration T-3 (the iteration failed in the runner: x)",
      "wait for L-9 (its iteration is running)",
      "land carried_findings, run the gate review lanes, gate_status, record_wave_gate",
      "run the wave-merge command (if not already run), then record_wave_merge",
      // a failed merge: something has to be fixed first, so the call alone is not mechanical
      'route_wave {"run_id":"r1","candidates":[]} opens a merge-only wave whose merge retries L-1 (failed to merge without a conflict: fix the cause from the last wave merge\'s errors first)',
      "assign_wave_merge again (the last wave-merge run failed: boom; fix the cause first), run its command, then record_wave_merge",
    ]);
    assert.deepEqual(acts.map((q) => [q.tool, q.mechanical]), [["close_impl_run", false], ["close_impl_run", false], ["resolve_remote_hold", false], ["route_wave", false], ["route_wave", true], ["reset_lane", false], ["record_wave_gate", false], ["record_wave_merge", true], ["route_wave", false], ["assign_wave_merge", false]]);
    assert.deepEqual(acts[1].args, { run_id: "r1", outcome: "complete" });
    assert.deepEqual(acts[5].args, { run_id: "r1", lane_id: "L-3" });
  });

  await test("next_actions: a task with the replan signal gets no mechanical assignment, and says why", async () => {
    const s = await story;
    const rows = s.board2.next_actions;
    const assign = rows.find((q) => q.tool === "assign_lane_iteration");
    assert.ok(assign, JSON.stringify(s.board2.next));
    assert.deepEqual(assign.args, { run_id: s.x.id, task_id: "T-1" });
    assert.equal(assign.mechanical, false);
    assert.match(assign.why, /^replan: T-1 had repeated review findings; group them, name the shared rule and pass it as operator_note\. assign_lane_iteration T-1/);
    checkActions(s.board2);
    // the record and the attest of the same task stay mechanical
    assert.equal(OR.nextActions("r", ["record_lane_attest L-1 (after the attester finishes)"], { replanTasks: new Set(["T-1"]) })[0].mechanical, true);
    assert.equal(OR.nextActions("r", ['route_wave {"run_id":"r","candidates":["T-1","T-2"]} — x'], { replanTasks: new Set(["T-2"]) })[0].mechanical, false, "a route that starts a replan task needs the grouping too");
    // once the task is FIXED the signal is gone
    assert.deepEqual(s.board4.replan, []);
    checkActions(s.board0); checkActions(s.board1); checkActions(s.board3); checkActions(s.board4);
  });

  await test("the final report has a Time waiting section and close_impl_run's answer carries the totals", async () => {
    const x = await create("time-report");
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
    await iterate(x, "T-1");
    rewind(x, 5000);
    const closed = await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
    assert.deepEqual(Object.keys(closed.ready_time), ["source", "total_wall_minutes", "worker_minutes", "ready_minutes", "other_minutes", "open", "longest"]);
    assert.equal(closed.ready_time.open, null);
    assert.ok(closed.ready_time.total_wall_minutes > 0.01);
    const md = reportOf(x);
    const sec = md.split("## Time waiting")[1];
    assert.ok(sec, "section present");
    assert.match(sec, /- wall: \d+\.\d min\n- worker \(an executor, attester, merge or gate review running\): \d+\.\d min( \(\d+%\))?\n- ready and unclaimed, by what it waited on: orchestrator \d+\.\d min.*, operator decision \d+\.\d min.*, paused \d+\.\d min/);
    assert.match(sec, /Longest waits:\n\n\| minutes \| waiting on \| what was ready \| what claimed it \| lane \| wave \| ready at \|\n\|---\|---\|---\|---\|---\|---\|---\|\n\| \d+\.\d \| orchestrator \| (run_created|wave_routed|iteration_recorded|executor_finished) \|/);
    assert.ok(sec.split("\n").filter((l) => /^\| \d+\.\d \|/.test(l)).length <= 5, "at most the 5 longest");
    assert.ok(md.indexOf("## Review streaks") < md.indexOf("## Time waiting"));
    // the section builder: five rows, a stale assignment named as such, an open wait
    const lines = OR.timeWaitingSection({ total_wall_minutes: 100, worker_minutes: 40, ready_minutes: { orchestrator: 50, paused: 5, decision: 5 }, other_minutes: 0, longest: Array.from({ length: 7 }, (_, i) => ({ minutes: 30 - i, waiting_on: "orchestrator", ready_kind: i ? "wave_settled" : "merge_unrecorded", stale: i === 0, claim_kind: i === 1 ? null : "merge_assigned", lane: "L-1", ready_at: "2026-11-21T10:00:00.000Z" })) });
    assert.equal(lines.filter((l) => /^\| \d+\.\d \|/.test(l)).length, 5);
    assert.ok(lines.some((l) => l.includes("merge_unrecorded (assignment never recorded)")));
    assert.ok(lines.some((l) => l.includes("| (open) |")));
    assert.ok(lines.includes("- ready and unclaimed, by what it waited on: orchestrator 50.0 min (50%), operator decision 5.0 min (5%), paused 5.0 min (5%)"));
  });

  // ------------------------------------------------------------------------------------------------------------------
  // a tracker from before any of this
  // ------------------------------------------------------------------------------------------------------------------
  await test("a legacy tracker without replan_after, unattended, pause, ready_log or ready_ctx reads with the defaults and is adopted by the next event", async () => {
    const x = await create("legacy");
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
    await iterate(x, "T-1");
    await attest(x, "L-1", "T-1", "PARTIAL", "first");
    patchState(x, (st) => { for (const k of ["replan_after", "unattended", "unattended_note", "pause", "pauses", "ready_log", "ready_ctx", "ready_log_dropped"]) delete st[k]; });
    assert.equal("ready_log" in stateOf(x), false);
    let st = await status(x);
    assert.equal(st.replan_after, 2, "the default applies to a run that has no setting");
    assert.equal(st.unattended, false);
    assert.equal(st.pause, null);
    assert.deepEqual(st.replan, []);
    assert.equal(st.ready_time.source, "derived");
    assert.ok(st.ready_time.total_wall_minutes >= 0);
    checkActions(st);
    // the next review reaches the default threshold, whatever the tracker was created with
    await iterate(x, "T-1");
    const r = (await attest(x, "L-1", "T-1", "PARTIAL", "second")).rec;
    assert.equal(r.replan[0].streak, 2);
    // the events pushed since adopted the run: everything derived so far became rows, then the log followed the events
    const after = stateOf(x);
    assert.ok(Array.isArray(after.ready_log) && after.ready_ctx);
    assert.equal(RT.readySummary(after).source, "explicit");
    const derived = { ...after }; delete derived.ready_log; delete derived.ready_ctx;
    const now = new Date(Date.now() + 1000);
    assert.deepEqual(brief(RT.readyIntervals(after, { now })), brief(RT.readyIntervals(derived, { now })));
    // pause and unattended work on it too
    await call("pause_impl_run", { run_id: x.id, reason: "legacy pause" });
    assert.equal((await status(x)).pause.reason, "legacy pause");
    await call("unpause_impl_run", { run_id: x.id });
    await call("set_unattended", { run_id: x.id, unattended: true });
    assert.equal((await status(x)).unattended, true);
    await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
    const md = reportOf(x);
    assert.match(md, /## Review streaks/);
    assert.match(md, /## Time waiting/);
  });

  await test("a legacy tracker closed before any of this still reports: no ready_log, no streak fields, no replan setting", async () => {
    const x = await create("legacy-closed", { replan_after: 2 });
    await call("route_wave", { run_id: x.id, candidates: [{ task_id: "T-1" }] });
    await call("close_impl_run", { run_id: x.id, outcome: "aborted" });
    patchState(x, (st) => { for (const k of ["replan_after", "unattended", "ready_log", "ready_ctx"]) delete st[k]; });
    const st = await status(x);
    assert.equal(st.status, "closed");
    assert.equal(st.replan_after, 2);
    assert.deepEqual(st.replan, []);
    assert.deepEqual(st.next_actions, []);
    assert.equal(st.ready_time.source, "derived");
    assert.equal(st.ready_time.open, null);
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
