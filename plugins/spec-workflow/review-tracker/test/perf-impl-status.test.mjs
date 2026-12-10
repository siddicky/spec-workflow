// The repeated work in impl_status is paid once per call (completion blockers, receipt sets and their fingerprints,
// environment receipts, lane process lookups, git show of a known-issue file), and the receipt store parses a receipt once
// until its file changes. Counts come from the counters the modules export for tests. In-process, with the fake docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, makeRepo, checkFor, execRules, installFakeDocker, createNewRulesBuild, drivers, refused } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-perf-impl-status-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const Orb = await import("../server/orbstack.mjs");
const { perfCounters } = await import("../server/impl.mjs");
const D = drivers(tools);
const dock = installFakeDocker(root, {});

const SCRIPT = "bash scripts/x/check.sh";
const KI_FILE = "docs/known-issues.md";

const planFile = (name) => {
  const file = path.join(root, `${name}.plan.md`);
  write(file, `# perf fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n### Step 1. Add file 1\nDepends on: none\nFiles: \`src/f1.txt\`, \`scripts/x/check.sh\`, \`${KI_FILE}\`\n\n### Step 2. Add file 2\nDepends on: step 1\nFiles: \`src/f2.txt\`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] \`test -f src/f1.txt\` |\n| AC-2 | 2 | [static_assertion] [new] \`test -f src/f2.txt\` |\n\n## Verification\n\n- \`${SCRIPT}\`\n`);
  return file;
};
const kiRows = (...ids) => ids.map((id) => `| ${id} | a known issue | |`).join("\\n");
const producer = `mkdir -p src scripts/x docs && echo 1 > src/f1.txt && printf '#!/bin/sh\\necho check ok\\n' > scripts/x/check.sh && chmod +x scripts/x/check.sh && printf '${kiRows("KI-1", "KI-2")}\\n' > ${KI_FILE}`;
const sh = (command, env = {}) => {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } });
  assert.equal(ran.status, 0, ran.stderr);
};
const measure = async (counter, fn) => {
  const before = { ...perfCounters, fingerprint: Orb.perf?.fingerprint ?? 0, receiptParses: Orb.perf?.receiptParses ?? 0 };
  const value = await fn();
  const after = { ...perfCounters, fingerprint: Orb.perf?.fingerprint ?? 0, receiptParses: Orb.perf?.receiptParses ?? 0 };
  return { value, count: after[counter] - before[counter] };
};

const repo = makeRepo(root, "perf", { stateDir });
const claims = ["AC-1", "AC-2", commandClaim(SCRIPT)];
const run = await createNewRulesBuild(tools, root, { repo, plan: planFile("perf"), runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) }, params: { preflight_verification: true } });
dock.setControl({ exec: execRules(claims) });

const status = () => D.call("impl_status", { run_id: run.run_id });
const mutate = (fn) => { const st = read(run.state_file); fn(st); write(run.state_file, st); };

test("the lane's verdict reuses its receipt set, so a record fingerprints once fewer", async () => {
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  sh(lane.command, { SPEC_RALPH_EXECUTOR_CMD: producer });
  const recorded = await measure("fingerprint", () => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id }));
  assert.equal(recorded.count, 3, "the record fingerprints three times: four before the verdict reused its receipt set");
  await D.attest(run, lane.lane_id, "T-1");
});

test("after the merge: one fingerprint and one environment receipt per distinct input for the whole call, same blockers as the close", async () => {
  const rec = await D.merge(run);
  assert.equal(rec.all_checks_passed, true, JSON.stringify(rec));
  await D.gateReview(run);
  // several check rows of one merge share their cwd and setup commands: a row stored like the first, three more times
  mutate((x) => {
    const m = x.waves.at(-1).merge;
    const row = [...(m.verification ?? []), ...(m.merge_checks ?? []), ...(m.local_checks ?? [])].find((c) => c.environment || c.environment_ref);
    assert.ok(row, "the merge stored a check row with an environment");
    m.local_checks = [...(m.local_checks ?? []), ...[1, 2, 3].map(() => ({ ...row }))];
  });
  const m = read(run.state_file).waves.at(-1).merge;
  const rows = [...(m.verification ?? []), ...(m.merge_checks ?? []), ...(m.local_checks ?? [])].filter((c) => c.environment || c.environment_ref);
  const distinct = new Set(rows.map((c) => c.cwd)).size;
  assert.ok(rows.length >= 4 && distinct === 1, `${rows.length} rows, ${distinct} cwd`);
  const once = await measure("completeBlockers", status);
  assert.equal(once.count, 1, "the blockers are computed once for the board and its hints");
  const fp = await measure("fingerprint", status);
  assert.equal(fp.count, 1, "the receipts of the merge target are read once");
  const env = await measure("environmentReceipt", status);
  assert.equal(env.count, distinct, "one environment receipt per distinct cwd, not one per row");
  const b = await status();
  const { ready_time: _a, ...boardA } = env.value;
  const { ready_time: _b, ...boardB } = b;
  assert.deepEqual(boardA, boardB, "the same call twice gives the same board");
  assert.ok(!env.value.completion_blockers.some((x) => /environment changed/.test(x)), "the unchanged environment is no blocker");
});

test("a pending obligation's refusal shares the receipt set of the call, and the board matches the close", async () => {
  const claim = commandClaim(SCRIPT);
  const dir = path.join(stateDir, "orbstack", run.run_id);
  const mine = fs.readdirSync(dir).filter((f) => /^E-[0-9a-f]{32}\.json$/.test(f)).filter((f) => read(path.join(dir, f)).claim === claim);
  assert.ok(mine.length > 0);
  const saved = mine.map((f) => [f, fs.readFileSync(path.join(dir, f))]);
  for (const f of mine) fs.rmSync(path.join(dir, f));
  try {
    const board = await measure("fingerprint", status);
    const o = board.value.verification_obligations.find((x) => x.claim === claim);
    assert.equal(o.disposition, "pending", JSON.stringify(o));
    const line = board.value.completion_blockers.find((b) => /Verification obligation .*pending/.test(b));
    assert.match(line, /OrbStack evidence required for .* on merge:/);
    assert.equal(board.count, 1, "the board, the hints and the blockers share one fingerprint");
    // the close asks outside any call scope: it names the same first blocker
    const refusal = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }));
    assert.ok(refusal.includes(board.value.completion_blockers[0]), refusal);
  } finally {
    for (const [f, bytes] of saved) fs.writeFileSync(path.join(dir, f), bytes);
  }
  assert.ok(!(await status()).completion_blockers.some((x) => /Verification obligation/.test(x)), "the receipts back: the blocker is gone on the next call");
});

test("a running lane's processes are looked up once per call, and agree across the board", async () => {
  const st = read(run.state_file);
  // a lane that runs: both pid files name this process (its start time is what `ps` reports for it)
  const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).stdout.trim();
  const dir = path.join(root, "pids");
  const rec = `${process.pid} ${process.pid + 1} ${ps}\n`;
  write(path.join(dir, "lane.pid"), rec);
  write(path.join(dir, "child.pid"), rec);
  const lane = st.lanes.at(-1);
  // a result file ends the question of whether the lane runs before any process is asked about
  const result = path.join(lane.out_dir, "result.json");
  fs.renameSync(result, `${result}.aside`);
  mutate((x) => { const l = x.lanes.at(-1); l.status = "running"; l.pid_file = path.join(dir, "lane.pid"); l.child_pid_file = path.join(dir, "child.pid"); });
  const board = await measure("lstart", status);
  const l = board.value.lanes.find((x) => x.id === lane.id);
  assert.deepEqual(l.procs, { lane_iter: true, executor: true });
  assert.equal(l.reported_status, "running");
  assert.equal(board.count, 2, "one ps per pid file, once for the lane");
  mutate((x) => { x.lanes.at(-1).status = lane.status; });
  fs.renameSync(`${result}.aside`, result);
});

test("a deferred known issue is read with git show once per merged revision and file", async () => {
  // a run under a proposal gate never asks about its known issues: lift the gate for the question
  const gate = read(run.state_file).proposal_gate;
  mutate((x) => { delete x.proposal_gate; });
  mutate((x) => { x.deferred_known_issues = [1, 2, 3].map((n) => ({ finding_id: `F-${n}`, known_issue_id: `KI-${n}`, file: KI_FILE })); });
  const first = await measure("knownIssueShow", async () => { const a = await status(); return a; });
  const blockers = first.value.completion_blockers.filter((b) => /deferred as/.test(b));
  assert.equal(blockers.length, 1);
  assert.match(blockers[0], /F-3 is deferred as KI-3, but docs\/known-issues\.md has no matching row/);
  assert.ok(first.count <= 1, `${first.count} git show calls for three entries of one file`);
  const again = await measure("knownIssueShow", status);
  assert.equal(again.count, 0, "a later call reads the same revision from the cache");
  assert.deepEqual(again.value.completion_blockers, first.value.completion_blockers);
  mutate((x) => { x.proposal_gate = gate; delete x.deferred_known_issues; });
});

test("the receipt store parses a receipt once until its file changes", () => {
  const store = Orb.deploymentStore(path.join(root, "store-state"));
  const runId = "r-0123abcd-0123-0123-0123-0123456789ab";
  const dir = path.join(root, "store-state", "orbstack", runId);
  const id = (n) => `E-${String(n).repeat(32)}`;
  const target = { key: "merge:1:-" };
  const source = { heads: { ".": "a".repeat(40) } };
  const put = (n, extra = {}) => write(path.join(dir, `${id(n)}.json`), { evidence_id: id(n), target: target.key, source, claim: `C-${n}`, finished_at: "2026-01-01T00:00:00.000Z", ...extra });
  put(1); put(2); put(3, { source: { heads: { ".": "b".repeat(40) } } });
  const parses = () => Orb.perf.receiptParses;
  const before = parses();
  assert.deepEqual(store.receipts(runId, target, source).map((r) => r.claim).sort(), ["C-1", "C-2"], "the source filter holds");
  assert.equal(parses() - before, 3);
  assert.equal(store.receipts(runId, target, source).length, 2);
  assert.equal(store.receipts(runId).length, 3);
  assert.equal(parses() - before, 3, "nothing is parsed again");
  // rewritten the way the module writes (a temp file renamed over it), with the same size
  const file = path.join(dir, `${id(1)}.json`);
  const bytes = fs.readFileSync(file, "utf8").replace("C-1", "C-9");
  fs.writeFileSync(`${file}.tmp`, bytes);
  fs.renameSync(`${file}.tmp`, file);
  assert.deepEqual(store.receipts(runId, target, source).map((r) => r.claim).sort(), ["C-2", "C-9"]);
  assert.equal(parses() - before, 4, "only the rewritten receipt is parsed again");
  // rewritten in place, same size, mtime put back: the change time still moves
  const stat = fs.statSync(file);
  fs.writeFileSync(file, bytes.replace("C-9", "C-8"));
  fs.utimesSync(file, stat.atime, stat.mtime);
  assert.deepEqual(store.receipts(runId, target, source).map((r) => r.claim).sort(), ["C-2", "C-8"]);
  assert.equal(parses() - before, 5);
});
