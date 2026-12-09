// A reviewer's reproduction that has no container receipt can block a finished iteration for good: record_lane_iteration
// refuses ("OrbStack evidence required for R-1"), reset_lane refuses a finished lane, and disposition_repro refused while the
// wave was open. The operator can now retire the reproduction in that window (the lane is between iterations, or its iteration
// is finished and not recorded), the record goes through, and the result, its digest and its failing rows stay as the runner
// wrote them. No model call is made; the container answers come from the fake docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, drivers, receiptsOf, read, write, refused } from "./helpers/realign.mjs";

const root = tmpRoot("rt-retire-finished-");
const stateDir = path.join(root, "state");
const home = path.join(root, "home");
fs.mkdirSync(home);
Object.assign(process.env, {
  HOME: home,
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.NODE_TEST_CONTEXT; // the reproduction commands run `node --test` themselves
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const driver = drivers(tools);
const call = driver.call;

const BUGGY = "export const add = (a, b) => Math.abs(a) + Math.abs(b);\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const reproTest = (name) => `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\ntest("${name}", () => {\n  assert.equal(add(-1, 1), 0);\n});\n`;
const block = (id, file) => `REPRO ${id}: add drops the sign of a negative operand (${id})\nFILE: ${file}\nCMD: node --test ${file}\n\`\`\`js\n${reproTest(`${id} add keeps the sign`)}\`\`\`\n`;
const EXEC_STEP = "mkdir -p src && echo 1 > src/f1.txt";
const EXEC_FIX = `${EXEC_STEP} && printf '${FIXED}' > src/add.mjs`;
const verdict = (stance) => `ATTEST T-1: ${stance} — checked the diff and ran it\n`;

let scenarios = 0;
// A new-rules build, one task. Iteration 1 is recorded and attested PARTIAL with the reproductions in `repros` ([id, file]);
// iteration 2 is assigned and its runner has finished (executor `second`), not recorded: the lane is `running` with a result.
// stop: "checking" leaves the lane between iterations instead (iteration 1 attested, nothing assigned).
async function scenario({ repros = [["R-1", "tests/r1.test.mjs"]], second = EXEC_FIX, stop = null } = {}) {
  const dir = path.join(root, `s${++scenarios}`);
  fs.mkdirSync(dir);
  const docker = installFakeDocker(dir, { exec: execRules(["AC-1"]) });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "src/add.mjs": BUGGY, "tests/existing.test.mjs": 'import test from "node:test";\ntest("existing", () => {});\n' } });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 1 }));
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: { steps: 1 }, params: { repro_citations: false } });
  // Preserve the stored format these historical fixtures exercise. Current builds use the S05 suite.
  const existing = read(run.state_file);
  delete existing.repro_container;
  write(run.state_file, existing);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const one = await driver.iterate(run, "T-1", EXEC_STEP);
  assert.equal(one.rec.lane_status, "attesting", JSON.stringify(one.rec));
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: one.lane.lane_id });
  write(at.output_file, `${repros.map(([id, file]) => block(id, file)).join("")}${verdict("PARTIAL")}`);
  const stored = await call("record_lane_attest", { run_id: run.run_id, lane_id: one.lane.lane_id });
  assert.deepEqual(stored.repros.stored.map((r) => r.id), repros.map(([id]) => id));
  const state = () => read(run.state_file);
  const task = () => state().tasks.find((t) => t.id === "T-1");
  const repro = (id) => task().repros.find((r) => r.id === id);
  const laneNow = () => state().lanes.find((l) => l.id === one.lane.lane_id);
  const retire = async (id, extra = {}) => call("disposition_repro", { run_id: run.run_id, task_id: "T-1", expected_revision: state().revision, repro_id: id, reason: "its container check cannot run", decision_ref: "test", ...extra });
  const ctx = { dir, repo, run, docker, one, state, task, repro, laneNow, retire };
  if (stop === "checking") return ctx;
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: second } });
  assert.equal(ran.status, 0, ran.stderr);
  const resultFile = path.join(lane.out_dir, "result.json");
  const record = () => call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  // a lane receipt for `claim`, copied from AC-1's (same target, source and recipe) with another outcome
  const writeReceipt = (claim, changes) => {
    const attempt = laneNow().attempt_id;
    const model = receiptsOf(stateDir, run.run_id).find((r) => r.claim === "AC-1" && r.target === `lane:${lane.lane_id}:${attempt}`);
    assert.ok(model, "a receipt of AC-1 on this lane to model the new one on");
    const receipt = { ...model, claim, evidence_id: "E-" + crypto.randomBytes(16).toString("hex"), finished_at: new Date(Date.now() + 1000).toISOString(), ...changes };
    write(path.join(stateDir, "orbstack", run.run_id, `${receipt.evidence_id}.json`), receipt);
  };
  return { ...ctx, lane, resultFile, record, writeReceipt, resultBytes: () => fs.readFileSync(resultFile, "utf8") };
}
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

test("a finished iteration blocked by a reproduction with no receipt is recorded once the reproduction is retired", async () => {
  const s = await scenario();
  assert.match(await refused(s.record()), /OrbStack evidence required for R-1/);
  const before = s.resultBytes();
  const out = await s.retire("R-1");
  assert.equal(out.retirement.prior_status, "proposed");
  const rec = await s.record();
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  assert.equal(s.repro("R-1").status, "retired", "the record does not bring it back");
  assert.equal(s.resultBytes(), before, "result.json is untouched");
  const history = s.laneNow().history.find((h) => h.iter === 2);
  assert.equal(history.result_sha256, sha(JSON.stringify(JSON.parse(before))), "the digest is the runner's result");
  assert.deepEqual(history.failing, []);
  const done = await driver.attest(s.run, s.lane.lane_id, "T-1", "FIXED");
  assert.equal(done.task_status ?? s.task().status, "done");
});

test("a container receipt that is blocked no longer fails the iteration once the reproduction is retired", async () => {
  const s = await scenario();
  assert.match(await refused(s.record()), /OrbStack evidence required for R-1/);
  s.writeReceipt("R-1", { outcome: "blocked", exit_code: 1, reason: "check failed (exit 1)" });
  await s.retire("R-1");
  const rec = await s.record();
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  assert.equal(s.laneNow().history.find((h) => h.iter === 2).container_failures, undefined);
  assert.equal(s.repro("R-1").status, "retired");
});

test("without retirement, a blocked receipt for the reproduction fails the iteration (the control for the test above)", async () => {
  const s = await scenario();
  assert.match(await refused(s.record()), /OrbStack evidence required for R-1/);
  s.writeReceipt("R-1", { outcome: "blocked", exit_code: 1, reason: "check failed (exit 1)" });
  const rec = await s.record();
  assert.equal(rec.lane_status, "checking");
  assert.equal(s.laneNow().history.find((h) => h.iter === 2).container_failures[0].claim, "R-1");
  assert.equal(s.repro("R-1").status, "verified");
});

test("a reproduction that fails on the host is still a failing row after it is retired, and stays retired", async () => {
  // the executor does not fix add: the reproduction's own check fails at the head
  const s = await scenario({ second: EXEC_STEP });
  const before = s.resultBytes();
  const row = JSON.parse(before).checks.find((c) => c.repro === "R-1");
  assert.ok(row && row.exit !== 0, "the reproduction's row failed on the host");
  await s.retire("R-1");
  const rec = await s.record();
  assert.equal(rec.lane_status, "checking", JSON.stringify(rec));
  assert.equal(s.resultBytes(), before);
  const history = s.laneNow().history.find((h) => h.iter === 2);
  assert.ok(history.failing.some((f) => String(f.ac).includes("R-1")), JSON.stringify(history.failing));
  assert.equal(s.repro("R-1").status, "retired");
  assert.equal(s.repro("R-1").last_run, undefined, "no run of it is credited to a retired reproduction");
  // the next iteration is not asked to make it pass
  const next = await call("assign_lane_iteration", { run_id: s.run.run_id, task_id: "T-1" });
  assert.deepEqual([...(next.repros?.to_verify ?? []), ...(next.repros?.carried ?? [])], []);
});

test("a reproduction that is not retired still blocks the record", async () => {
  const s = await scenario({ repros: [["R-1", "tests/r1.test.mjs"], ["R-2", "tests/r2.test.mjs"]] });
  assert.match(await refused(s.record()), /OrbStack evidence required for .*R-1.*R-2|OrbStack evidence required for .*R-2.*R-1/);
  await s.retire("R-1");
  const still = await refused(s.record());
  assert.match(still, /OrbStack evidence required for R-2/);
  assert.doesNotMatch(still, /R-1/);
  await s.retire("R-2");
  assert.equal((await s.record()).lane_status, "attesting");
});

test("a reproduction retired while the record is waiting on the deployment is not asked for", async () => {
  const s = await scenario();
  const pending = s.record(); // runs up to its first await (the claim deployment) and waits there
  await s.retire("R-1");
  const rec = await pending;
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  assert.equal(s.repro("R-1").status, "retired");
});

test("retirement stays refused while the lane's executor has not finished", async () => {
  const s = await scenario({ stop: "checking" });
  await call("assign_lane_iteration", { run_id: s.run.run_id, task_id: "T-1" }); // assigned, its runner not started: no result for this iteration
  assert.equal(s.laneNow().status, "running");
  assert.match(await refused(s.retire("R-1")), /finish the active wave/);
  assert.equal(s.repro("R-1").status, "proposed");
});

test("retirement stays refused while a reviewer is assigned to the lane", async () => {
  const s = await scenario();
  assert.match(await refused(s.record()), /OrbStack evidence required for R-1/); // leaves AC-1's receipt, the model for R-1's
  s.writeReceipt("R-1", {}); // the reproduction is proven: the iteration records, the lane goes to its reviewer
  assert.equal((await s.record()).lane_status, "attesting");
  await call("assign_lane_attest", { run_id: s.run.run_id, lane_id: s.lane.lane_id }); // the reviewer is working from this prompt
  assert.match(await refused(s.retire("R-1")), /finish the active wave/);
  assert.equal(s.repro("R-1").status, "verified");
});

test("an attested PARTIAL's reproduction can be retired between iterations, and the next assignment and attestation go on without it", async () => {
  const s = await scenario({ stop: "checking" });
  assert.equal(s.laneNow().status, "checking");
  await s.retire("R-1");
  const next = await call("assign_lane_iteration", { run_id: s.run.run_id, task_id: "T-1" });
  assert.deepEqual([...(next.repros?.to_verify ?? []), ...(next.repros?.carried ?? [])], []);
  const ran = spawnSync("/bin/sh", ["-c", next.command], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: EXEC_FIX } });
  assert.equal(ran.status, 0, ran.stderr);
  const rec = await call("record_lane_iteration", { run_id: s.run.run_id, lane_id: next.lane_id });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  const prompt = fs.readFileSync((await call("assign_lane_attest", { run_id: s.run.run_id, lane_id: next.lane_id })).prompt_file, "utf8");
  assert.doesNotMatch(prompt, /Reproduction R-1/);
  assert.equal(s.repro("R-1").status, "retired");
});

test("retiring a reproduction touches that task's reproduction only, not a same-id one on another task", async () => {
  const s = await scenario({ stop: "checking" });
  const st = s.state();
  st.tasks.push({ ...st.tasks[0], id: "T-9", status: "pending", repros: [{ ...st.tasks[0].repros[0] }] });
  write(s.run.state_file, st);
  await s.retire("R-1");
  const after = s.state();
  assert.equal(after.tasks.find((t) => t.id === "T-1").repros[0].status, "retired");
  assert.equal(after.tasks.find((t) => t.id === "T-9").repros[0].status, "proposed");
});
