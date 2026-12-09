// F-003: the merge must answer for every reproduction its manifest named. The required ids are kept in run state at
// assign_wave_merge (wave.merge_assigned.repro_rows), so a worker result (or an edited manifest) that drops a row, or a
// lane's landing entry, cannot make a merge pass without it. Legacy builds as in repro-merge-strict, real git, no model call;
// P-5.8 uses the container build of helpers/repro-build.mjs.
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// sets REVIEW_TRACKER_STATE_DIR for the whole file (the tracker reads it once, at import) and builds P-5.8's container build
import { block as containerBlock, reproBuild } from "./helpers/repro-build.mjs";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-repro-manifest-")));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.NODE_TEST_CONTEXT;
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");

const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const call = (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const runShell = (command, env = {}) => { const r = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } }); assert.equal(r.status, 0, r.stderr); };

const BUGGY = "export const add = (a, b) => Math.abs(a) + Math.abs(b);\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const REPRO_FILE = "tests/add-negative.test.mjs";
const REPRO_CMD = `node --test ${REPRO_FILE}`;
const REASON = "assigned reproduction T-1/R-1 has no merge result";
const reproTest = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\ntest("add keeps the sign of a negative operand", () => {\n  assert.equal(add(-1, 1), 0);\n});\n`;
const block = `REPRO R-1: add drops the sign\nFILE: ${REPRO_FILE}\nCMD: ${REPRO_CMD}\n\`\`\`js\n${reproTest}\`\`\`\n`;
const verdict = (task, stance) => `ATTEST ${task}: ${stance} — checked the diff and ran it\n`;

const makeRepo = (name) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, "src/add.mjs"), BUGGY);
  write(path.join(repo, "src/other.mjs"), "export const other = 1;\n");
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const plan = `# manifest plan\n> Status: APPROVED by user on 2026-11-20\n\n## Steps\n\n1. **Fix add.** Files: \`src/add.mjs\`.\n   Depends on: none\n2. **Touch other.** Files: \`src/other.mjs\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n| AC-2 | 2 | [static_assertion] [existing] \`test -f src/other.mjs\` |\n\n## Verification\n\n- \`test -f README.md\`\n`;
const attest = async (run, laneId, text) => {
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
  write(at.output_file, text);
  return call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
};
const iterate = async (run, task, executor, route) => {
  if (route) await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  runShell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  return lane;
};

// A build whose T-1 lane holds a verified reproduction T-1/R-1 that passed on the lane, and the lane is ready to merge.
// acCmd: the plan merge check AC-1 is given this command (so a reproduction with the same command tags that row).
const build = async (name, { acCmd } = {}) => {
  setLegacyRules(true);
  const repo = makeRepo(name);
  const planFile = path.join(root, `${name}.plan.md`); write(planFile, plan);
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, repro_citations: false });
  const one = await iterate(run, "T-1", "echo '// refactored' >> src/add.mjs", true);
  await attest(run, one.lane_id, `${block}${verdict("T-1", "PARTIAL")}`);
  const two = await iterate(run, "T-1", `printf '${FIXED}' > src/add.mjs`);
  assert.equal((await attest(run, two.lane_id, verdict("T-1", "FIXED"))).stance, "FIXED");
  const st = read(run.state_file);
  assert.ok(st.tasks[0].repros[0].passed, "the reproduction passed on the lane");
  st.merge_checks = acCmd ? [{ ac: "AC-1", cmd: acCmd, check_kind: "behavioral_test" }] : [];
  write(run.state_file, st);
  return { run, repo, lane: two, state: () => read(run.state_file) };
};
// assign the merge, run the real worker, let `edit` change its result (and manifest), then record
const merge = async (b, edit = () => {}) => {
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  runShell(a.command);
  const result = read(a.result_path);
  const manifest = read(a.manifest_file);
  edit(result, manifest);
  write(a.result_path, result);
  write(a.manifest_file, manifest);
  return { a, rec: await call("record_wave_merge", { run_id: b.run.run_id }) };
};
const names = (row) => row.repros?.map((x) => x.id) ?? (row.repro ? [row.repro] : []);
const dropRepro = (result) => { result.merge_checks = result.merge_checks.filter((row) => !names(row).includes("T-1/R-1")); };
const reproFailures = (rec) => rec.failing.filter((f) => /^assigned reproduction /.test(f.reason ?? ""));
const laneOf = (b) => b.state().lanes.find((l) => l.id === b.lane.lane_id);

test("P-5.1 a result that omits a landed reproduction's row fails the merge", async () => {
  const b = await build("p51");
  const { a, rec } = await merge(b, dropRepro);
  assert.ok(read(a.manifest_file).checks.merge.some((row) => names(row).includes("T-1/R-1")), "the manifest named the reproduction");
  assert.deepEqual(b.state().waves[0].merge_assigned.repro_rows, [{ task: "T-1", id: "R-1", lane: b.lane.lane_id, carried: false }]);
  assert.deepEqual(rec.merged, [b.lane.lane_id]);
  assert.equal(rec.all_checks_passed, false);
});

test("P-5.2 the failing check names the reproduction with no merge result", async () => {
  const b = await build("p52");
  const { rec } = await merge(b, dropRepro);
  const rows = reproFailures(rec);
  assert.equal(rows.length, 1, JSON.stringify(rec.failing));
  assert.equal(rows[0].reason, REASON);
  const stored = b.state().waves[0].merge.merge_checks.filter((row) => row.acceptance_reason === REASON);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].acceptance_valid, false);
});

test("P-5.3 in a later wave, omitting a carried reproduction's row still fails the merge", async () => {
  const b = await build("p53");
  const first = await merge(b);
  assert.equal(first.rec.all_checks_passed, true, JSON.stringify(first.rec.failing));
  const st = b.state();
  st.waves[0].gate = { cycle: 1, status: "OPEN", no_review: "test fixture" };
  write(b.run.state_file, st);
  const lane = await iterate(b.run, "T-2", "echo '// touched' >> src/other.mjs", true);
  assert.equal((await attest(b.run, lane.lane_id, verdict("T-2", "FIXED"))).stance, "FIXED");
  const { rec } = await merge(b, dropRepro);
  const wave = b.state().waves.at(-1);
  assert.equal(wave.n, 2);
  assert.deepEqual(wave.merge_assigned.repro_rows, [{ task: "T-1", id: "R-1", lane: b.lane.lane_id, carried: true }]);
  assert.equal(rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(rec).map((f) => f.reason), [REASON]);
});

test("P-5.4 editing merge-manifest.json to drop the row does not drop the requirement", async () => {
  const b = await build("p54");
  const { rec } = await merge(b, (result, manifest) => {
    dropRepro(result);
    manifest.checks.merge = manifest.checks.merge.filter((row) => !names(row).includes("T-1/R-1"));
  });
  assert.equal(rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(rec).map((f) => f.reason), [REASON]);
});

test("P-5.5 every required row present and passing passes the merge", async () => {
  const b = await build("p55");
  const { rec } = await merge(b);
  assert.equal(rec.all_checks_passed, true, JSON.stringify(rec.failing));
  assert.deepEqual(reproFailures(rec), []);
  assert.equal(b.state().tasks[0].repros[0].merge.passed, true);
});

test("P-5.6 omitting the row and the lane's landing entry, with the branch on the merged head, fails the merge", async () => {
  const b = await build("p56");
  const { rec } = await merge(b, (result) => {
    assert.equal(spawnSync("git", ["-C", b.repo, "merge-base", "--is-ancestor", laneOf(b).branch, result.head_sha]).status, 0, "the lane is on the merged head");
    dropRepro(result);
    result.merged = []; result.already = [];
  });
  assert.equal(rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(rec).map((f) => f.reason), [REASON]);
});

test("P-5.7 without the reproduction container, all rows passing and no merge receipts passes", async () => {
  const b = await build("p57");
  assert.notEqual(b.state().repro_container?.on, true);
  const { rec } = await merge(b);
  assert.equal(rec.all_checks_passed, true, JSON.stringify(rec.failing));
  assert.ok(!(b.state().tasks[0].repros[0].runs ?? []).some((run) => run.phase === "merge"), "no merge-phase receipt");
});

test("P-5.9 a lane missing from merged is still required; listed under conflicts it is not", async () => {
  const omitted = await build("p59a");
  const r1 = await merge(omitted, (result) => { dropRepro(result); result.merged = []; result.already = []; });
  assert.equal(r1.rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(r1.rec).map((f) => f.reason), [REASON]);
  const conflicted = await build("p59b");
  const r2 = await merge(conflicted, (result) => {
    const lane = laneOf(conflicted);
    dropRepro(result);
    result.merged = []; result.already = [];
    result.conflicts = [{ lane: lane.id, branch: lane.branch, files: ["src/add.mjs"] }];
  });
  assert.deepEqual(reproFailures(r2.rec), []);
});

test("a failing reproduction row of a lane left out of merged does not vanish with the row", async () => {
  const b = await build("kept-failing");
  const { rec } = await merge(b, (result) => {
    for (const row of result.merge_checks.filter((c) => names(c).includes("T-1/R-1"))) Object.assign(row, { exit: 1, acceptance_valid: false });
    result.merged = []; result.already = [];
  });
  assert.equal(rec.all_checks_passed, false);
  // the row is present, so it is judged on its own exit, not reported as missing
  assert.deepEqual(reproFailures(rec), []);
  assert.ok(rec.failing.some((f) => f.kind === "merge" && f.cmd === REPRO_CMD && f.exit === 1), JSON.stringify(rec.failing));
  assert.equal(b.state().tasks[0].repros[0].merge.passed, false);
});

test("P-5.10 a reproduction that tags a plan merge check is required, and omitting that row fails", async () => {
  const b = await build("p510", { acCmd: REPRO_CMD });
  const { a, rec } = await merge(b, dropRepro);
  const rows = read(a.manifest_file).checks.merge.filter((row) => row.cmd === REPRO_CMD);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ac, "AC-1", "the plan row is tagged, no reproduction row is added");
  assert.deepEqual(b.state().waves[0].merge_assigned.repro_rows, [{ task: "T-1", id: "R-1", lane: b.lane.lane_id, carried: false }]);
  assert.equal(rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(rec).map((f) => f.reason), [REASON]);
});

test("P-5.8 with the reproduction container, a passing row with no merge-phase receipt fails the merge", async (t) => {
  setLegacyRules(false);
  t.after(() => setLegacyRules(true));
  const h = await reproBuild(t);
  assert.equal(h.state().repro_container?.on, true);
  await h.attest(containerBlock("R-1"));
  assert.equal(h.reps()[0].status, "verified");
  await h.d.iterate(h.build, "T-1", "printf '%s\\n' 'export const value = 2;' > src/f.mjs");
  await h.attest("", "FIXED");
  const a = await h.d.assignMerge(h.build);
  const result = read(a.result_path);
  const row = result.merge_checks.find((c) => names(c).includes("T-1/R-1"));
  assert.ok(row && row.exit === 0, "the worker reported the reproduction's row passing");
  // the lane's landing entry is left out, so the container runs no merge reproduction for it
  result.merged = []; result.already = [];
  write(a.result_path, result);
  const rec = await h.d.call("record_wave_merge", h.args);
  assert.ok(!h.reps()[0].runs.some((run) => run.phase === "merge"), "no merge-phase receipt");
  assert.equal(rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(rec).map((f) => f.reason), [REASON]);
});

test("P-5.1 with the reproduction container, a result that keeps the landing entry but omits the reproduction's row fails the merge", async (t) => {
  setLegacyRules(false);
  t.after(() => setLegacyRules(true));
  const h = await reproBuild(t);
  assert.equal(h.state().repro_container?.on, true);
  await h.attest(containerBlock("R-1"));
  assert.equal(h.reps()[0].status, "verified");
  await h.d.iterate(h.build, "T-1", "printf '%s\\n' 'export const value = 2;' > src/f.mjs");
  await h.attest("", "FIXED");
  const a = await h.d.assignMerge(h.build);
  const result = read(a.result_path);
  assert.ok(result.merge_checks.some((c) => names(c).includes("T-1/R-1")), "the worker reported the reproduction's row");
  assert.ok([...(result.merged ?? []), ...(result.already ?? [])].length, "the lane's landing entry is in the result");
  dropRepro(result);
  write(a.result_path, result);
  const rec = await h.d.call("record_wave_merge", h.args);
  assert.deepEqual(rec.merged, [h.laneId]);
  assert.equal(rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(rec).map((f) => f.reason), [REASON]);
});

test("P-5.10 a failing reproduction tagged onto a plan merge check fails the merge even when its AC's task did not land", async () => {
  const b = await build("p510-fail", { acCmd: REPRO_CMD });
  const { rec } = await merge(b, (result) => {
    const rows = result.merge_checks.filter((c) => names(c).includes("T-1/R-1"));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ac, "AC-1");
    Object.assign(rows[0], { exit: 1, acceptance_valid: false });
    result.merged = []; result.already = [];
  });
  assert.equal(rec.all_checks_passed, false);
  assert.ok(rec.failing.some((f) => f.kind === "merge" && f.cmd === REPRO_CMD && f.exit === 1), JSON.stringify(rec));
  assert.equal(b.state().tasks[0].repros[0].merge.passed, false);
});

test("an assignment with no stored repro_rows is refused until assign_wave_merge runs again", async () => {
  const b = await build("no-repro-rows");
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  runShell(a.command);
  const st = b.state();
  delete st.waves[0].merge_assigned.repro_rows; // assigned by a tracker from before repro_rows existed
  write(b.run.state_file, st);
  await assert.rejects(call("record_wave_merge", { run_id: b.run.run_id }), /repro_rows[\s\S]*assign_wave_merge/);
  assert.ok(!b.state().waves[0].merge, "nothing was recorded");
  const { rec } = await merge(b, dropRepro);
  assert.equal(rec.all_checks_passed, false);
  assert.deepEqual(reproFailures(rec).map((f) => f.reason), [REASON]);
});
