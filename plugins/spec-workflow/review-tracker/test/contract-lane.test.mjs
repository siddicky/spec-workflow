import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  drivers,
  write,
  specText,
  contractPlanText,
  outsideRunner,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-contract-lane-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

let seq = 0;
function freshDir(label) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const iterateOutside = (run, taskId, executor) => outsideRunner(() => D.iterate(run, taskId, executor));
const mergeOutside = (run) => outsideRunner(() => D.merge(run));

const GOOD_TEST =
  'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("holds", () => { assert.equal(1, 1); assert.equal(2, 2); });\n';
const WEAK_TEST =
  'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("holds", () => { assert.equal(1, 1); });\n';
const SKIP_TEST =
  'import test from "node:test";\nimport assert from "node:assert/strict";\ntest.skip("holds", () => { assert.equal(1, 1); assert.equal(2, 2); });\n';

async function attestWithText(run, laneId, text) {
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
  write(at.output_file, text);
  return call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
}

test("P-9.1 editing the build spec fails tamper even when the step names it, and passes after approve_protected_edit", async () => {
  const dir = freshDir("p91");
  const claims = ["AC-1", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });

  const specRel = ".claude/specs/build.md";
  const planRel = ".claude/specs/build.plan.md";
  const specContent = specText([
    { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" } } },
  ]);
  const planContent = contractPlanText({
    steps: [
      {
        n: 1,
        files: ["src/a.mjs"],
        body: `Implements AC-1 from \`${specRel}\`.`,
      },
    ],
    acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
    pins: ["P-1.1 [AC-1.E1] src/a.mjs exists"],
  });

  const repo = makeRepo(dir, "repo", {
    stateDir,
    files: { [specRel]: specContent, [planRel]: planContent },
  });
  const planFile = path.join(repo, planRel);

  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(claims),
    params: { lane_iter_cap: 1 },
  });
  assert.ok(run.protected_paths.includes(specRel));

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const editCmd = `mkdir -p src && echo ok > src/a.mjs && echo '<!-- edit -->' >> ${specRel}`;
  const first = await iterateOutside(run, "T-1", editCmd);
  assert.notEqual(first.rec.lane_status, "attesting");
  const tamper = first.rec.failing.find((f) => f.exit === "protected-path" && f.path === specRel);
  assert.ok(tamper, JSON.stringify(first.rec.failing));
  assert.equal(first.rec.lane_status, "returned");

  // Approve protected edit on returned task T-1, route a new wave, and re-run the same edit.
  await mergeOutside(run);
  D.gateOpen(run);
  const statusBeforeApprove = await call("impl_status", { run_id: run.run_id });
  await call("approve_protected_edit", {
    run_id: run.run_id,
    task_id: "T-1",
    path: specRel,
    base_sha: statusBeforeApprove.integration_head,
    reason: "operator approved spec edit",
    decision_ref: "session decision",
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const second = await iterateOutside(run, "T-1", editCmd);
  assert.equal(second.rec.lane_status, "attesting", JSON.stringify(second.rec));
  assert.deepEqual(second.rec.failing, []);
});

test("P-9.2 suite runner unanswered flag blocks AC-1 only, persists on replacement lane until answered OK, and PROBLEM + repair clears", async () => {
  // Part A: suite command `node --test test/`, unanswered flag on T-1 blocks AC-1 (not AC-2),
  // persists across replacement lane until answered OK.
  const dirA = freshDir("p92a");
  const claimsA = ["AC-1", "AC-2", "P-1.1", "P-2.1"];
  installFakeDocker(dirA, { exec: execRules(claimsA) });
  const repoA = makeRepo(dirA, "repo", {
    stateDir,
    files: { "test/a.test.mjs": GOOD_TEST, "test/b.test.mjs": GOOD_TEST },
  });
  const planA = path.join(dirA, "build.plan.md");
  write(
    planA,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/a.mjs", "test/a.test.mjs"] },
        { n: 2, files: ["src/b.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[behavioral_test] [existing]", cmd: "node --test test/" },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
      ],
      pins: [
        "P-1.1 [AC-1.E1] test suite passes",
        "P-2.1 [AC-2.E1] src/b.mjs exists",
      ],
    }),
  );
  write(
    path.join(dirA, "build.md"),
    specText([
      { ac: "AC-1", contract: { ensures: { E1: "suite passes" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
    ]),
  );

  const runA = await createNewRulesBuild(tools, dirA, {
    repo: repoA,
    plan: planA,
    runtime: runtimeFor(claimsA),
    params: { lane_iter_cap: 1, monotonic_gate: true },
  });
  await call("route_wave", { run_id: runA.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const it1 = await iterateOutside(
    runA,
    "T-1",
    `mkdir -p src && echo ok > src/a.mjs && printf '%s' ${JSON.stringify(WEAK_TEST)} > test/a.test.mjs`,
  );
  assert.ok(it1.rec.integrity_flags?.likely_weakened?.length, JSON.stringify(it1.rec));
  const it2 = await iterateOutside(runA, "T-2", "mkdir -p src && echo ok > src/b.mjs");

  // First attestation leaves J-1 unanswered (needs_reattest); second records PARTIAL + returns T-1.
  const a1 = await attestWithText(runA, it1.lane.lane_id, "ATTEST T-1: FIXED — ok\n");
  assert.equal(a1.needs_reattest, true);
  const a2 = await attestWithText(runA, it1.lane.lane_id, "ATTEST T-1: FIXED — ok\n");
  assert.equal(a2.lane_status, "returned");
  await D.attest(runA, it2.lane.lane_id, "T-2", "FIXED");

  const stBlocked = await call("impl_status", { run_id: runA.run_id });
  const ac1Blocked = stBlocked.contract_obligations.find((o) => o.id === "AC-1.E1");
  const ac2Unaffected = stBlocked.contract_obligations.find((o) => o.id === "AC-2.E1");
  assert.equal(ac1Blocked.status, "blocked");
  assert.match(ac1Blocked.reason, /^pending_review: J-1\b/);
  assert.equal(ac2Unaffected.status, "pending");

  // Merge wave 1 (lands T-2), then reroute T-1 in wave 2: replacement lane continues from T-1's branch.
  await mergeOutside(runA);
  D.gateOpen(runA);
  await call("route_wave", { run_id: runA.run_id, candidates: [{ task_id: "T-1" }] });
  const itRep = await iterateOutside(runA, "T-1", "echo '// touch' >> src/a.mjs");
  assert.ok(itRep.rec.integrity_flags?.likely_weakened?.length, JSON.stringify(itRep.rec));

  const stStillBlocked = await call("impl_status", { run_id: runA.run_id });
  const ac1StillBlocked = stStillBlocked.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(ac1StillBlocked.status, "blocked");
  assert.match(ac1StillBlocked.reason, /^pending_review: J-1\b/);

  // Answer FLAG J-1: OK on the replacement lane -> hold clears and merge satisfies AC-1.
  const okAtt = await attestWithText(
    runA,
    itRep.lane.lane_id,
    "FLAG J-1: OK — redundant assertion removed intentionally\nATTEST T-1: FIXED — verified\n",
  );
  assert.equal(okAtt.lane_status, "done");
  await mergeOutside(runA);
  const stCleared = await call("impl_status", { run_id: runA.run_id });
  assert.equal(stCleared.contract_obligations.find((o) => o.id === "AC-1.E1").status, "satisfied");

  // Part B: FLAG J-1: PROBLEM followed by repair on next iteration clears the flag and satisfies on merge.
  const dirB = freshDir("p92b");
  const claimsB = ["AC-1", "P-1.1"];
  installFakeDocker(dirB, { exec: execRules(claimsB) });
  const repoB = makeRepo(dirB, "repo", { stateDir, files: { "test/a.test.mjs": GOOD_TEST } });
  const planB = path.join(dirB, "build.plan.md");
  write(
    planB,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs", "test/a.test.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[behavioral_test] [existing]", cmd: "node --test test/" }],
      pins: ["P-1.1 [AC-1.E1] test suite passes"],
    }),
  );
  write(
    path.join(dirB, "build.md"),
    specText([{ ac: "AC-1", contract: { ensures: { E1: "suite passes" } } }]),
  );

  const runB = await createNewRulesBuild(tools, dirB, { repo: repoB, plan: planB, runtime: runtimeFor(claimsB) });
  await call("route_wave", { run_id: runB.run_id, candidates: [{ task_id: "T-1" }] });
  const b1 = await iterateOutside(
    runB,
    "T-1",
    `mkdir -p src && echo ok > src/a.mjs && printf '%s' ${JSON.stringify(WEAK_TEST)} > test/a.test.mjs`,
  );
  assert.ok(b1.rec.integrity_flags?.likely_weakened?.length);
  const bProb = await attestWithText(
    runB,
    b1.lane.lane_id,
    "FLAG J-1: PROBLEM — assertion was dropped\nATTEST T-1: PARTIAL — restore assertion\n",
  );
  assert.equal(bProb.lane_status, "checking");
  const stProb = await call("impl_status", { run_id: runB.run_id });
  assert.equal(stProb.contract_obligations[0].status, "blocked");
  assert.match(stProb.contract_obligations[0].reason, /^pending_review: J-1\b/);

  const b2 = await iterateOutside(runB, "T-1", `printf '%s' ${JSON.stringify(GOOD_TEST)} > test/a.test.mjs`);
  assert.equal(b2.rec.integrity_flags?.likely_weakened?.length ?? 0, 0);
  await D.attest(runB, b1.lane.lane_id, "T-1", "FIXED");
  await mergeOutside(runB);
  const stFixed = await call("impl_status", { run_id: runB.run_id });
  assert.equal(stFixed.contract_obligations[0].status, "satisfied");
});

test("P-9.2 shared Files: path, explicit check-command operand, and test.skip test_disabled flag", async () => {
  // Part C: T-1 and T-2 both list test/shared.test.mjs in Files: -> unanswered flag from T-2 blocks both, OK clears both.
  const dirC = freshDir("p92c");
  const claimsC = ["AC-1", "AC-2", "P-1.1", "P-2.1"];
  installFakeDocker(dirC, { exec: execRules(claimsC) });
  const repoC = makeRepo(dirC, "repo", { stateDir, files: { "test/shared.test.mjs": GOOD_TEST } });
  const planC = path.join(dirC, "build.plan.md");
  write(
    planC,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/a.mjs", "test/shared.test.mjs"] },
        { n: 2, files: ["src/b.mjs", "test/shared.test.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
      ],
      pins: [
        "P-1.1 [AC-1.E1] src/a.mjs exists",
        "P-2.1 [AC-2.E1] src/b.mjs exists",
      ],
    }),
  );
  write(
    path.join(dirC, "build.md"),
    specText([
      { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
    ]),
  );

  const runC = await createNewRulesBuild(tools, dirC, { repo: repoC, plan: planC, runtime: runtimeFor(claimsC) });
  await call("route_wave", { run_id: runC.run_id, candidates: [{ task_id: "T-2" }] });
  const c2 = await iterateOutside(
    runC,
    "T-2",
    `mkdir -p src && echo ok > src/b.mjs && printf '%s' ${JSON.stringify(WEAK_TEST)} > test/shared.test.mjs`,
  );
  assert.ok(c2.rec.integrity_flags?.likely_weakened?.length);
  const c2Miss = await attestWithText(runC, c2.lane.lane_id, "ATTEST T-2: FIXED — ok\n");
  assert.equal(c2Miss.needs_reattest, true);

  const stBothBlocked = await call("impl_status", { run_id: runC.run_id });
  for (const id of ["AC-1.E1", "AC-2.E1"]) {
    const ob = stBothBlocked.contract_obligations.find((o) => o.id === id);
    assert.equal(ob.status, "blocked", id);
    assert.match(ob.reason, /^pending_review: J-1\b/, id);
  }

  await attestWithText(runC, c2.lane.lane_id, "FLAG J-1: OK — expected change\nATTEST T-2: FIXED — ok\n");
  const stBothCleared = await call("impl_status", { run_id: runC.run_id });
  for (const id of ["AC-1.E1", "AC-2.E1"]) {
    const ob = stBothCleared.contract_obligations.find((o) => o.id === id);
    assert.notEqual(ob.status, "blocked", id);
  }

  // Part D: AC-1's check names test/release.test.mjs explicitly while only T-2 lists it in Files:.
  const dirD = freshDir("p92d");
  const claimsD = ["AC-1", "AC-2", "P-1.1", "P-2.1"];
  installFakeDocker(dirD, { exec: execRules(claimsD) });
  const repoD = makeRepo(dirD, "repo", { stateDir, files: { "test/release.test.mjs": GOOD_TEST } });
  const planD = path.join(dirD, "build.plan.md");
  write(
    planD,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/a.mjs"] },
        { n: 2, files: ["src/b.mjs", "test/release.test.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[behavioral_test] [existing]", cmd: "node --test test/release.test.mjs" },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
      ],
      pins: [
        "P-1.1 [AC-1.E1] release test passes",
        "P-2.1 [AC-2.E1] src/b.mjs exists",
      ],
    }),
  );
  write(
    path.join(dirD, "build.md"),
    specText([
      { ac: "AC-1", contract: { ensures: { E1: "release test passes" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
    ]),
  );

  const runD = await createNewRulesBuild(tools, dirD, { repo: repoD, plan: planD, runtime: runtimeFor(claimsD) });
  await call("route_wave", { run_id: runD.run_id, candidates: [{ task_id: "T-2" }] });
  const d2 = await iterateOutside(
    runD,
    "T-2",
    `mkdir -p src && echo ok > src/b.mjs && printf '%s' ${JSON.stringify(WEAK_TEST)} > test/release.test.mjs`,
  );
  assert.ok(d2.rec.integrity_flags?.likely_weakened?.length);
  const stOperandBlocked = await call("impl_status", { run_id: runD.run_id });
  const ac1Op = stOperandBlocked.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(ac1Op.status, "blocked");
  assert.match(ac1Op.reason, /^pending_review: J-1\b/);

  // Part E: adding test.skip raises test_disabled and blocks AC-1 until answered OK.
  const dirE = freshDir("p92e");
  const claimsE = ["AC-1", "P-1.1"];
  installFakeDocker(dirE, { exec: execRules(claimsE) });
  const repoE = makeRepo(dirE, "repo", { stateDir, files: { "test/a.test.mjs": GOOD_TEST } });
  const planE = path.join(dirE, "build.plan.md");
  write(
    planE,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs", "test/a.test.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
      pins: ["P-1.1 [AC-1.E1] src/a.mjs exists"],
    }),
  );
  write(
    path.join(dirE, "build.md"),
    specText([{ ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" } } }]),
  );

  const runE = await createNewRulesBuild(tools, dirE, { repo: repoE, plan: planE, runtime: runtimeFor(claimsE) });
  await call("route_wave", { run_id: runE.run_id, candidates: [{ task_id: "T-1" }] });
  const e1 = await iterateOutside(
    runE,
    "T-1",
    `mkdir -p src && echo ok > src/a.mjs && printf '%s' ${JSON.stringify(SKIP_TEST)} > test/a.test.mjs`,
  );
  assert.ok(e1.rec.integrity_flags?.test_disabled?.length, JSON.stringify(e1.rec));

  const stSkipBlocked = await call("impl_status", { run_id: runE.run_id });
  assert.equal(stSkipBlocked.contract_obligations[0].status, "blocked");
  assert.match(stSkipBlocked.contract_obligations[0].reason, /^pending_review: .*test_disabled/);

  await attestWithText(runE, e1.lane.lane_id, "FLAG J-1: OK — skip approved\nATTEST T-1: FIXED — ok\n");
  const stSkipCleared = await call("impl_status", { run_id: runE.run_id });
  assert.notEqual(stSkipCleared.contract_obligations[0].status, "blocked");
});
