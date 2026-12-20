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
  refused,
  specText,
  contractPlanText,
  outsideRunner,
} from "./helpers/contract-fixture.mjs";
import { classifyContractChanges } from "../server/contract.mjs";
import * as OR from "../server/orchestration.mjs";
import { DENIED_TOOLS } from "../bin/decider.mjs";

const { root, stateDir } = initContractEnv("rt-contract-drift-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = async (name, args) => D.call(name, args);

let seq = 0;
function freshDir(label) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const iterateOutside = (run, taskId, executor) => outsideRunner(() => D.iterate(run, taskId, executor));

async function setupBuild(label, { specEntries, steps, acs, pins, claims } = {}) {
  const dir = freshDir(label);
  const allClaims = claims ?? ["AC-1", "P-1.1", "P-1.2"];
  installFakeDocker(dir, { exec: execRules(allClaims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const specFile = path.join(dir, "build.md");

  write(
    planFile,
    contractPlanText({
      steps: steps ?? [{ n: 1, files: ["src/a.mjs"] }],
      acs: acs ?? [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
      pins: pins ?? [
        "P-1.1 [AC-1.E1] src/a.mjs exists",
        "P-1.2 [AC-1.I1] invariant holds",
      ],
    }),
  );
  const initialEntries = specEntries ?? [
    {
      ac: "AC-1",
      contract: {
        requires: { R1: "repo is clean" },
        ensures: { E1: "src/a.mjs exists" },
        invariants: { I1: "order preserved" },
        assumes: ["A-1"],
      },
    },
  ];
  write(specFile, specText(initialEntries));

  const runtime = runtimeFor(allClaims);
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime });
  const resume = () =>
    call("create_impl_run", {
      plan_path: planFile,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime,
    });
  return { dir, repo, planFile, specFile, run, runtime, resume, initialEntries };
}

test("P-8.5 classifyContractChanges assigns exact dispositions to every change kind", () => {
  const base = {
    "AC-1": {
      ac: "AC-1",
      requires: { R1: "valid input" },
      ensures: { E1: "writes output", E2: "no duplicates" },
      invariants: { I1: "order kept" },
      assumes: ["A-1"],
      verify: { E2: "review" },
    },
    "AC-2": {
      ac: "AC-2",
      requires: {},
      ensures: { E1: "second criterion" },
      invariants: {},
      assumes: [],
      verify: {},
    },
  };

  const ensuresChanged = classifyContractChanges(base, {
    ...base,
    "AC-1": { ...base["AC-1"], ensures: { E1: "writes trimmed output", E2: "no duplicates" } },
  });
  assert.equal(ensuresChanged.length, 1);
  assert.equal(ensuresChanged[0].ac, "AC-1");
  assert.equal(ensuresChanged[0].clause, "E1");
  assert.equal(ensuresChanged[0].disposition, "pending_approval");
  assert.equal(ensuresChanged[0].before, "writes output");
  assert.equal(ensuresChanged[0].after, "writes trimmed output");

  const verifyAdded = classifyContractChanges(base, {
    ...base,
    "AC-1": { ...base["AC-1"], verify: { E1: "review", E2: "review" } },
  });
  assert.equal(verifyAdded.length, 1);
  assert.equal(verifyAdded[0].ac, "AC-1");
  assert.equal(verifyAdded[0].clause, "E1");
  assert.equal(verifyAdded[0].disposition, "pending_approval");

  const reqRemoved = classifyContractChanges(base, {
    ...base,
    "AC-1": { ...base["AC-1"], requires: {} },
  });
  assert.equal(reqRemoved.length, 1);
  assert.equal(reqRemoved[0].ac, "AC-1");
  assert.equal(reqRemoved[0].clause, "R1");
  assert.equal(reqRemoved[0].disposition, "permitted");

  const acRemoved = classifyContractChanges(base, { "AC-1": base["AC-1"] });
  assert.equal(acRemoved.length, 1);
  assert.equal(acRemoved[0].ac, "AC-2");
  assert.equal(acRemoved[0].clause, null);
  assert.equal(acRemoved[0].disposition, "block");

  const permittedOthers = classifyContractChanges(base, {
    ...base,
    "AC-1": { ...base["AC-1"], assumes: [], verify: {} },
    "AC-3": {
      ac: "AC-3",
      requires: {},
      ensures: { E1: "new criterion" },
      invariants: {},
      assumes: [],
      verify: {},
    },
  });
  assert.equal(permittedOthers.length, 3);
  assert.ok(permittedOthers.every((c) => c.disposition === "permitted"));
});

test("P-8.6 approve_contract_change is in decider DENIED_TOOLS and not in MECHANICAL_TOOLS", () => {
  assert.ok(DENIED_TOOLS.includes("mcp__plugin_spec-workflow_review-tracker__approve_contract_change"));
  assert.equal(OR.MECHANICAL_TOOLS.has("approve_contract_change"), false);
  assert.ok(OR.IMPL_TOOLS.includes("approve_contract_change"));
  const actions = OR.nextActions("i-test", [
    'approve_contract_change {"run_id":"i-test","change_id":"C-1"} (requires_changed AC-1.R1: operator decision)',
  ]);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].tool, "approve_contract_change");
  assert.equal(actions[0].args.change_id, "C-1");
  assert.equal(actions[0].mechanical, false);
});

test("P-8.1 deleting AC-1.E1 blocks assign_wave_merge until restored in spec", async () => {
  const { specFile, run, initialEntries } = await setupBuild("p81");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await iterateOutside(run, "T-1", "mkdir -p src && echo ok > src/a.mjs");
  await D.attest(run, lane.lane_id, "T-1", "FIXED");

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1"],
        },
      },
    ]),
  );

  const err1 = await refused(call("assign_wave_merge", { run_id: run.run_id }));
  assert.match(err1, /C-1/);
  assert.match(err1, /removed/);
  assert.match(err1, /AC-1\.E1/);
  assert.match(err1, /blocks the build/);

  const st1 = await call("impl_status", { run_id: run.run_id });
  assert.equal(st1.contract_changes.length, 1);
  assert.equal(st1.contract_changes[0].id, "C-1");
  assert.equal(st1.contract_changes[0].disposition, "block");
  assert.equal(st1.contract_changes[0].status, "blocked");

  await refused(call("assign_wave_merge", { run_id: run.run_id }));
  const stRepeat = await call("impl_status", { run_id: run.run_id });
  assert.equal(stRepeat.contract_changes.length, 1, "unchanged repeat is recorded once");

  write(specFile, specText(initialEntries));
  const assigned = await call("assign_wave_merge", { run_id: run.run_id });
  assert.ok(assigned.command);

  const stRestored = await call("impl_status", { run_id: run.run_id });
  assert.equal(stRestored.contract_changes[0].id, "C-1");
  assert.equal(stRestored.contract_changes[0].status, "restored");
});

test("P-8.2 changing AC-1.R1 or adding R2 holds route_wave and lists approve_contract_change in next", async () => {
  const { specFile, run } = await setupBuild("p82");

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean and tagged", R2: "network is reachable" },
          ensures: { E1: "src/a.mjs exists" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1"],
        },
      },
    ]),
  );

  const err = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(err, /held for an operator decision/);
  assert.match(err, /C-1/);
  assert.match(err, /C-2/);

  const st = await call("impl_status", { run_id: run.run_id });
  assert.equal(st.contract_changes.length, 2);
  for (const ch of st.contract_changes) {
    assert.equal(ch.disposition, "pending_approval");
    assert.equal(ch.status, "held");
  }
  assert.ok(st.next.some((h) => h.includes("approve_contract_change")));
  assert.equal(st.next_actions.some((a) => a.tool === "route_wave"), false);
  assert.equal(
    st.next_actions.filter((a) => a.tool === "approve_contract_change" && a.mechanical === false).length,
    2,
  );
});

test("P-8.3 approve_contract_change refuses auto:true and applies approved AC-1.E1 text so route_wave proceeds", async () => {
  const { specFile, run } = await setupBuild("p83");

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean" },
          ensures: { E1: "src/a.mjs exists and is non-empty" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1"],
        },
      },
    ]),
  );

  await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));

  const autoErr = await refused(
    call("approve_contract_change", {
      run_id: run.run_id,
      change_id: "C-1",
      reason: "tightened postcondition",
      decision_ref: "op-1",
      auto: true,
    }),
  );
  assert.match(autoErr, /never under --auto/);

  const stillHeld = await call("impl_status", { run_id: run.run_id });
  assert.equal(stillHeld.contract_changes[0].status, "held");

  const approved = await call("approve_contract_change", {
    run_id: run.run_id,
    change_id: "C-1",
    reason: "operator approved refined wording",
    decision_ref: "sid-2026-12-19",
  });
  assert.equal(approved.contract_changes[0].status, "approved");
  assert.equal(approved.contract_changes[0].reason, "operator approved refined wording");
  assert.equal(approved.contract_changes[0].decision_ref, "sid-2026-12-19");

  const routed = await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  assert.equal(routed.routed, true);

  const st = await call("impl_status", { run_id: run.run_id });
  const obE1 = st.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(obE1.predicate, "src/a.mjs exists and is non-empty");
});

test("P-8.4 assumes addition, E3 addition, and invariant remove/change/add dispositions and effects", async () => {
  const { specFile, run, resume } = await setupBuild("p84");

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean" },
          ensures: { E1: "src/a.mjs exists", E3: "exports default handler" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1", "A-2"],
        },
      },
    ]),
  );

  const r1 = await resume();
  const cAssumes = r1.contract_changes.find((c) => c.clause === "A-2");
  const cE3 = r1.contract_changes.find((c) => c.clause === "E3");
  assert.equal(cAssumes.disposition, "needs_justification");
  assert.equal(cAssumes.status, "held");
  assert.equal(cE3.disposition, "permitted");
  assert.equal(cE3.status, "permitted");

  const st1 = await call("impl_status", { run_id: run.run_id });
  const obE3 = st1.contract_obligations.find((o) => o.id === "AC-1.E3");
  assert.ok(obE3, "permitted E3 creates obligation AC-1.E3");
  assert.equal(obE3.predicate, "exports default handler");
  assert.deepEqual(obE3.checker, ["test -f src/a.mjs", "receipt:AC-1"]);

  await call("approve_contract_change", {
    run_id: run.run_id,
    change_id: cAssumes.id,
    reason: "A-2 holds in target deployment",
    decision_ref: "op-a2",
  });
  const stAfterA2 = await call("impl_status", { run_id: run.run_id });
  assert.deepEqual(stAfterA2.contract_obligations.find((o) => o.id === "AC-1.E1").assumptions, ["A-1", "A-2"]);

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean" },
          ensures: { E1: "src/a.mjs exists", E3: "exports default handler" },
          assumes: ["A-1", "A-2"],
        },
      },
    ]),
  );
  const invRemErr = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(invRemErr, /AC-1\.I1/);
  assert.match(invRemErr, /blocks the build/);

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean" },
          ensures: { E1: "src/a.mjs exists", E3: "exports default handler" },
          invariants: { I1: "order preserved strictly", I2: "memory stays bounded" },
          assumes: ["A-1", "A-2"],
        },
      },
    ]),
  );
  const r2 = await resume();
  const invRemoved = r2.contract_changes.find((c) => c.clause === "I1" && c.disposition === "block");
  const invChanged = r2.contract_changes.find((c) => c.clause === "I1" && c.disposition === "pending_approval");
  const invAdded = r2.contract_changes.find((c) => c.clause === "I2" && c.disposition === "permitted");
  assert.equal(invRemoved.status, "restored");
  assert.equal(invChanged.status, "held");
  assert.equal(invAdded.status, "permitted");

  await call("approve_contract_change", {
    run_id: run.run_id,
    change_id: invChanged.id,
    reason: "strict ordering required",
    decision_ref: "op-i1",
  });

  const stFinal = await call("impl_status", { run_id: run.run_id });
  assert.equal(stFinal.contract_obligations.find((o) => o.id === "AC-1.I1").predicate, "order preserved strictly");
  const obI2 = stFinal.contract_obligations.find((o) => o.id === "AC-1.I2");
  assert.ok(obI2, "permitted I2 adds AC-1.I2");
  assert.equal(obI2.predicate, "memory stays bounded");
});

test("P-8.10 deleting AC-2's only clause and changing AC-1.R1 records two changes, not a parse error", async () => {
  const { specFile, run, resume } = await setupBuild("p810", {
    claims: ["AC-1", "AC-2", "P-1.1", "P-2.1"],
    steps: [
      { n: 1, files: ["src/a.mjs"] },
      { n: 2, files: ["src/b.mjs"] },
    ],
    acs: [
      { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" },
      { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
    ],
    pins: [
      "P-1.1 [AC-1.E1] src/a.mjs exists",
      "P-2.1 [AC-2.E1] src/b.mjs exists",
    ],
    specEntries: [
      { ac: "AC-1", contract: { requires: { R1: "repo ready" }, ensures: { E1: "src/a.mjs exists" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
    ],
  });

  write(
    specFile,
    specText([
      { ac: "AC-1", contract: { requires: { R1: "repo ready and clean" }, ensures: { E1: "src/a.mjs exists" } } },
      { ac: "AC-2", contract: {} },
    ]),
  );

  const r1 = await resume();
  assert.equal(r1.contract_changes.length, 2, JSON.stringify(r1.contract_changes));
  const blockCh = r1.contract_changes.find((c) => c.ac === "AC-2" && c.clause === "E1");
  const heldCh = r1.contract_changes.find((c) => c.ac === "AC-1" && c.clause === "R1");
  assert.ok(blockCh, "AC-2.E1 deletion recorded per clause, not as parse error");
  assert.equal(blockCh.disposition, "block");
  assert.equal(blockCh.status, "blocked");
  assert.ok(heldCh);
  assert.equal(heldCh.disposition, "pending_approval");
  assert.equal(heldCh.status, "held");

  write(
    specFile,
    specText([
      { ac: "AC-1", contract: { requires: { R1: "repo ready and clean" }, ensures: { E1: "src/a.mjs exists" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
    ]),
  );

  const r2 = await resume();
  assert.equal(r2.contract_changes.find((c) => c.id === blockCh.id).status, "restored");
  assert.equal(r2.contract_changes.find((c) => c.id === heldCh.id).status, "held");
});

test("P-8.7 impl_status, approve_contract_change, resume and close report list all four change states", async () => {
  const { specFile, run, resume } = await setupBuild("p87");

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean and signed" },
          ensures: { E2: "extra postcondition" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1", "A-2"],
        },
      },
    ]),
  );
  const r1 = await resume();
  assert.equal(r1.contract_changes.length, 4);

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean and signed" },
          ensures: { E1: "src/a.mjs exists", E2: "extra postcondition" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1", "A-2"],
        },
      },
    ]),
  );
  const r2 = await resume();
  assert.equal(r2.contract_changes.length, 4);
  const restoredCh = r2.contract_changes.find((c) => c.clause === "E1");
  const r1Ch = r2.contract_changes.find((c) => c.clause === "R1");
  const a2Ch = r2.contract_changes.find((c) => c.clause === "A-2");
  const e2Ch = r2.contract_changes.find((c) => c.clause === "E2");
  assert.equal(restoredCh.status, "restored");
  assert.equal(r1Ch.status, "held");
  assert.equal(a2Ch.status, "held");
  assert.equal(e2Ch.status, "permitted");

  const approveRes = await call("approve_contract_change", {
    run_id: run.run_id,
    change_id: r1Ch.id,
    reason: "signed commits required by policy",
    decision_ref: "DR-87",
  });
  assert.equal(approveRes.contract_changes.length, 4);
  assert.equal(approveRes.contract_changes.find((c) => c.id === r1Ch.id).status, "approved");
  assert.equal(approveRes.contract_changes.find((c) => c.id === a2Ch.id).status, "held");

  const st = await call("impl_status", { run_id: run.run_id });
  assert.equal(st.contract_changes.length, 4);
  assert.equal(st.contract_changes.find((c) => c.id === restoredCh.id).status, "restored");
  assert.equal(st.contract_changes.find((c) => c.id === r1Ch.id).status, "approved");
  assert.equal(st.contract_changes.find((c) => c.id === r1Ch.id).reason, "signed commits required by policy");
  assert.equal(st.contract_changes.find((c) => c.id === r1Ch.id).decision_ref, "DR-87");
  assert.equal(st.contract_changes.find((c) => c.id === a2Ch.id).status, "held");
  assert.equal(st.contract_changes.find((c) => c.id === e2Ch.id).status, "permitted");

  const closed = await call("close_impl_run", {
    run_id: run.run_id,
    outcome: "aborted",
    reason: "ending after verifying drift report",
  });
  const report = fs.readFileSync(closed.report, "utf8");
  const idx = report.indexOf("## Contract changes");
  assert.notEqual(idx, -1, report);
  const section = report.slice(idx);
  for (const ch of st.contract_changes) {
    assert.ok(section.includes(ch.id), `report lists ${ch.id}`);
    assert.ok(section.includes(ch.kind), `report lists ${ch.kind}`);
    assert.ok(section.includes(ch.disposition), `report lists ${ch.disposition}`);
    assert.ok(section.includes(ch.status), `report lists ${ch.status}`);
  }
  assert.ok(section.includes("signed commits required by policy"));
  assert.ok(section.includes("DR-87"));
});

test("P-8.8 resume after mixed edit classifies all three, refuses merge and complete naming C-1 and C-2, and keeps obligations hint", async () => {
  const { specFile, run, resume } = await setupBuild("p88");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await iterateOutside(run, "T-1", "mkdir -p src && echo ok > src/a.mjs");
  await D.attest(run, lane.lane_id, "T-1", "FIXED");

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean and rebased" },
          ensures: { E2: "additional guarantee" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1"],
        },
      },
    ]),
  );

  const resumed = await resume();
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.contract_changes.length, 3);
  assert.equal(resumed.contract_changes[0].id, "C-1");
  assert.equal(resumed.contract_changes[0].disposition, "block");
  assert.equal(resumed.contract_changes[1].id, "C-2");
  assert.equal(resumed.contract_changes[1].disposition, "pending_approval");
  assert.equal(resumed.contract_changes[2].id, "C-3");
  assert.equal(resumed.contract_changes[2].disposition, "permitted");

  const mergeErr = await refused(call("assign_wave_merge", { run_id: run.run_id }));
  assert.match(mergeErr, /C-1/);
  assert.match(mergeErr, /C-2/);

  const completeErr = await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  assert.match(completeErr, /C-1/);
  assert.match(completeErr, /C-2/);
  assert.match(completeErr, /contract obligations outstanding:/);

  const st = await call("impl_status", { run_id: run.run_id });
  assert.equal(
    st.next_actions.some((a) => a.tool === "route_wave" || a.tool === "assign_wave_merge" || a.tool === "close_impl_run"),
    false,
    JSON.stringify(st.next_actions),
  );
  assert.ok(st.next.some((h) => h.startsWith("contract obligations outstanding:")));
  assert.ok(st.next.some((h) => h.includes("restore it in")));
  assert.ok(st.next.some((h) => h.includes("approve_contract_change")));
});

test("P-8.9 approve_contract_change validates reason and decision_ref and leaves other held changes held", async () => {
  const { specFile, run, resume } = await setupBuild("p89");

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          requires: { R1: "repo is clean and verified" },
          ensures: { E1: "src/a.mjs exists" },
          invariants: { I1: "order preserved" },
          assumes: ["A-1", "A-2"],
        },
      },
    ]),
  );

  const r = await resume();
  assert.equal(r.contract_changes.length, 2);

  await refused(
    call("approve_contract_change", {
      run_id: run.run_id,
      change_id: "C-1",
      decision_ref: "op-1",
    }),
  );
  await refused(
    call("approve_contract_change", {
      run_id: run.run_id,
      change_id: "C-1",
      reason: "good reason",
      decision_ref: "   ",
    }),
  );

  const stBefore = await call("impl_status", { run_id: run.run_id });
  assert.equal(stBefore.contract_changes[0].status, "held");
  assert.equal(stBefore.contract_changes[1].status, "held");

  await call("approve_contract_change", {
    run_id: run.run_id,
    change_id: "C-1",
    reason: "approved first change",
    decision_ref: "op-1",
  });

  const stMid = await call("impl_status", { run_id: run.run_id });
  assert.equal(stMid.contract_changes[0].status, "approved");
  assert.equal(stMid.contract_changes[1].status, "held");

  const stillRefused = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(stillRefused, /C-2/);
  assert.doesNotMatch(stillRefused, /C-1/);

  const alreadyApprovedErr = await refused(
    call("approve_contract_change", {
      run_id: run.run_id,
      change_id: "C-1",
      reason: "again",
      decision_ref: "op-2",
    }),
  );
  assert.match(alreadyApprovedErr, /not held/);
});

test("unparseable or unreadable spec records one blocked change and clears on restore; verify:review approval updates obligation", async () => {
  const { specFile, run, initialEntries } = await setupBuild("drift-parse-verify");

  write(specFile, "# broken spec\n\n## Acceptance criteria\n\n- AC-1 broken\n\n```contract\nac: AC-1\nensures: [unclosed\n```\n");
  const parseErr = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(parseErr, /C-1/);
  assert.match(parseErr, /YAML/);

  const stBroken = await call("impl_status", { run_id: run.run_id });
  assert.equal(stBroken.contract_changes.length, 1);
  assert.equal(stBroken.contract_changes[0].status, "blocked");
  assert.equal(stBroken.contract_changes[0].disposition, "block");

  fs.unlinkSync(specFile);
  const missingErr = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(missingErr, /C-2/);
  assert.match(missingErr, /not readable/);

  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        contract: {
          ...initialEntries[0].contract,
          verify: { E1: "review" },
        },
      },
    ]),
  );

  const verifyErr = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(verifyErr, /C-3/);
  assert.match(verifyErr, /held for an operator decision/);

  const stRestored = await call("impl_status", { run_id: run.run_id });
  assert.equal(stRestored.contract_changes[0].status, "restored");
  assert.equal(stRestored.contract_changes[1].status, "restored");
  assert.equal(stRestored.contract_changes[2].status, "held");
  assert.equal(stRestored.contract_obligations.find((o) => o.id === "AC-1.E1").verify, "machine");

  await call("approve_contract_change", {
    run_id: run.run_id,
    change_id: "C-3",
    reason: "review evidence accepted for E1",
    decision_ref: "op-verify",
  });

  const stApproved = await call("impl_status", { run_id: run.run_id });
  assert.equal(stApproved.contract_obligations.find((o) => o.id === "AC-1.E1").verify, "review");

  const routed = await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  assert.equal(routed.routed, true);
});
