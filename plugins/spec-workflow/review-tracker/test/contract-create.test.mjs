import assert from "node:assert/strict";
import crypto from "node:crypto";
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
  checkFor,
  drivers,
  read,
  write,
  refused,
  receiptsOf,
  specText,
  contractPlanText,
  outsideRunner,
  writeFileCmd,
  writeManualReceipt,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-contract-create-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const { headsSnapshot, receiptRevision } = await import("../server/impl.mjs");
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

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

test("P-2.1 create_impl_run refuses a spec with ACs lacking contract blocks and writes no tracker file", async () => {
  const dir = freshDir("p21");
  const claims = ["AC-1", "AC-2", "AC-3", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(
    planFile,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/a.mjs"] },
        { n: 2, files: ["src/b.mjs"] },
        { n: 3, files: ["src/c.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
        { ac: "AC-3", step: 3, tag: "[static_assertion] [new]", cmd: "test -f src/c.mjs" },
      ],
      pins: ["P-1.1 [AC-1.E1] file a exists"],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      { ac: "AC-1", text: "a exists", contract: { ensures: { E1: "src/a.mjs exists" } } },
      { ac: "AC-2", text: "b exists", contract: null },
      { ac: "AC-3", text: "c exists", contract: null },
    ]),
  );

  const err = await refused(
    call("create_impl_run", {
      plan_path: planFile,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(claims),
    }),
  );
  assert.match(err, /AC-2 has no contract block/);
  assert.match(err, /AC-3 has no contract block/);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);
});

test("P-2.2 an open contracted build resumes even after its spec loses a contract block", async () => {
  const dir = freshDir("p22");
  const claims = ["AC-1", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const specFile = path.join(dir, "build.md");
  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
      pins: ["P-1.1 [AC-1.E1] file a exists"],
    }),
  );
  write(
    specFile,
    specText([{ ac: "AC-1", text: "a exists", contract: { ensures: { E1: "src/a.mjs exists" } } }]),
  );

  const created = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  write(specFile, specText([{ ac: "AC-1", text: "a exists", contract: null }]));

  const resumed = await call("create_impl_run", {
    plan_path: planFile,
    repo,
    path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
    runtime: runtimeFor(claims),
  });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.run_id, created.run_id);
});

test("P-2.3 a plan with no spec beside it builds with contract null and contract_warning", async () => {
  const dir = freshDir("p23");
  const claims = ["AC-1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "nospec.plan.md");
  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
    }),
  );

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  const status = await call("impl_status", { run_id: run.run_id });
  assert.equal(status.contract, null);
  assert.equal(status.contract_warning, "no spec beside the plan: no contract obligations");
  assert.deepEqual(status.contract_obligations, []);
});

test("P-2.4 a plan whose pins leave AC-1.I1 uncited is refused naming AC-1.I1", async () => {
  const dir = freshDir("p24");
  const claims = ["AC-1", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
      pins: ["P-1.1 [AC-1.E1] file a exists"],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      {
        ac: "AC-1",
        text: "a exists and stays sorted",
        contract: { ensures: { E1: "src/a.mjs exists" }, invariants: { I1: "order preserved" } },
      },
    ]),
  );

  const err = await refused(
    call("create_impl_run", {
      plan_path: planFile,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(claims),
    }),
  );
  assert.match(err, /AC-1\.I1/);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);
});

test("P-2.5 an older run with no contract key resumes cleanly with empty obligations and no warning or blocker", async () => {
  const dir = freshDir("p25");
  const claims = ["AC-1", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const specFile = path.join(dir, "build.md");
  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
      pins: ["P-1.1 [AC-1.E1] file a exists"],
    }),
  );
  write(
    specFile,
    specText([{ ac: "AC-1", text: "a exists", contract: { ensures: { E1: "src/a.mjs exists" } } }]),
  );

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  const st = read(run.state_file);
  delete st.contract;
  delete st.contract_obligations;
  delete st.contract_warning;
  write(run.state_file, st);

  const resumed = await call("create_impl_run", {
    plan_path: planFile,
    repo,
    path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
    runtime: runtimeFor(claims),
  });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.contract_changes, undefined);

  const status = await call("impl_status", { run_id: run.run_id });
  assert.equal(status.contract, null);
  assert.deepEqual(status.contract_obligations, []);
  assert.equal(Object.hasOwn(status, "contract_warning"), false);
  assert.equal(status.completion_blockers.some((b) => /contract obligation/i.test(b)), false);

  write(specFile, "# edited spec\n");
  const routed = await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  assert.equal(routed.routed, true);
});

async function setupSingleAcBuild(label) {
  const dir = freshDir(label);
  const claims = ["AC-1", "P-1.1", "P-1.2"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const specFile = path.join(dir, "build.md");
  const cmd = "test -f src/a.mjs";

  write(
    planFile,
    contractPlanText({
      steps: [
        {
          n: 1,
          title: "Create a",
          files: ["src/a.mjs"],
          body: "Also read `src/other.mjs` for context.",
        },
      ],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd }],
      pins: [
        "P-1.1 [AC-1.E1] creates src/a.mjs",
        "P-1.2 [AC-1.I1] preserves ordering",
      ],
    }),
  );
  write(
    specFile,
    specText([
      {
        ac: "AC-1",
        text: "a exists and order holds",
        contract: {
          ensures: { E1: "src/a.mjs exists" },
          invariants: { I1: "order holds" },
          assumes: ["A-1"],
        },
      },
    ]),
  );

  const expectedSnapshot = {
    "AC-1": {
      ac: "AC-1",
      requires: {},
      ensures: { E1: "src/a.mjs exists" },
      invariants: { I1: "order holds" },
      assumes: ["A-1"],
      verify: {},
    },
  };
  const expectedCanonical =
    '{"AC-1":{"ac":"AC-1","assumes":["A-1"],"ensures":{"E1":"src/a.mjs exists"},"invariants":{"I1":"order holds"},"requires":{},"verify":{}}}';
  const expectedSha = sha256(expectedCanonical);

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  return { run, specFile, cmd, expectedSnapshot, expectedSha };
}

test("P-4.1 contracted build stores snapshot, sha256 and pending obligations before merge", async () => {
  const { run, specFile, cmd, expectedSnapshot, expectedSha } = await setupSingleAcBuild("p41");
  const disk = read(run.state_file);
  assert.deepEqual(disk.contract.snapshot, expectedSnapshot);
  assert.equal(disk.contract.sha256, expectedSha);

  const beforeMerge = await call("impl_status", { run_id: run.run_id });
  assert.deepEqual(beforeMerge.contract, { spec_path: specFile, sha256: expectedSha });
  assert.equal(beforeMerge.contract_obligations.length, 2);
  const [e1, i1] = beforeMerge.contract_obligations;
  assert.equal(e1.id, "AC-1.E1");
  assert.equal(e1.acceptance_criterion, "AC-1");
  assert.equal(e1.predicate, "src/a.mjs exists");
  assert.deepEqual(e1.dependencies, ["src/a.mjs"]);
  assert.deepEqual(e1.checker, [cmd, "receipt:AC-1"]);
  assert.deepEqual(e1.assumptions, ["A-1"]);
  assert.equal(e1.status, "pending");

  assert.equal(i1.id, "AC-1.I1");
  assert.equal(i1.acceptance_criterion, "AC-1");
  assert.equal(i1.predicate, "order holds");
  assert.deepEqual(i1.dependencies, ["src/a.mjs"]);
  assert.deepEqual(i1.checker, [cmd, "receipt:AC-1"]);
  assert.deepEqual(i1.assumptions, ["A-1"]);
  assert.equal(i1.status, "pending");
});

test("P-4.2 merge satisfies obligations with machine evidence and writes report section at close", async () => {
  const { run, cmd } = await setupSingleAcBuild("p42");

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane, rec } = await iterateOutside(run, "T-1", "mkdir -p src && echo ok > src/a.mjs");
  assert.equal(rec.lane_status, "attesting");
  await D.attest(run, lane.lane_id, "T-1", "FIXED");
  const merged = await mergeOutside(run);
  assert.equal(merged.all_checks_passed, true);

  const afterMerge = await call("impl_status", { run_id: run.run_id });
  const head = afterMerge.integration_head;
  const mergeReceiptId = merged.runtime_evidence["AC-1"];
  assert.ok(mergeReceiptId);
  for (const ob of afterMerge.contract_obligations) {
    assert.equal(ob.status, "satisfied");
    assert.equal(ob.evidence_class, "machine");
    assert.equal(ob.revision, head);
    assert.deepEqual(ob.evidence, [
      { wave: 1, head_sha: head, cmd, exit: 0 },
      { evidence_id: mergeReceiptId, revision: head },
    ]);
  }

  D.gateOpen(run);
  const closed = await call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  const report = fs.readFileSync(closed.report, "utf8");
  const sectionStart = report.indexOf("## Contract obligations");
  assert.notEqual(sectionStart, -1, report);
  const section = report.slice(sectionStart);
  assert.match(section, /AC-1\.E1.*satisfied/);
  assert.match(section, /AC-1\.I1.*satisfied/);
});

test("P-4.3 receipt matching checks target and procedure; text-only manual_checks adds no receipt entry", async () => {
  const dir = freshDir("p43");
  const claims = ["AC-1", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const cmd = "test -f src/a.mjs";

  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd }],
      pins: ["P-1.1 [AC-1.E1] creates src/a.mjs"],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([{ ac: "AC-1", text: "a exists", contract: { ensures: { E1: "src/a.mjs exists" } } }]),
  );

  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: { checks: { "AC-1": checkFor("AC-1"), "P-1.1": checkFor("P-1.1") } },
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await iterateOutside(run, "T-1", "mkdir -p src && echo ok > src/a.mjs");
  await D.attest(run, lane.lane_id, "T-1", "FIXED");
  const merged = await mergeOutside(run);
  const mergeReceiptId = merged.runtime_evidence["AC-1"];
  const mergeReceipt = receiptsOf(stateDir, run.run_id).find((r) => r.evidence_id === mergeReceiptId);
  assert.ok(mergeReceipt);

  const afterMerge = await call("impl_status", { run_id: run.run_id });
  assert.deepEqual(afterMerge.contract_obligations[0].checker, [cmd, "receipt:AC-1"]);
  assert.equal(afterMerge.contract_obligations[0].status, "satisfied");
  assert.ok(afterMerge.contract_obligations[0].evidence.some((e) => e.evidence_id === mergeReceiptId));

  writeManualReceipt(stateDir, run.run_id, mergeReceipt, {
    argv: ["echo", "other"],
    outcome: "contradicted",
    exit_code: 1,
  });
  const afterWrongArgv = await call("impl_status", { run_id: run.run_id });
  assert.equal(afterWrongArgv.contract_obligations[0].status, "satisfied");
  assert.ok(afterWrongArgv.contract_obligations[0].evidence.some((e) => e.evidence_id === mergeReceiptId));

  writeManualReceipt(stateDir, run.run_id, mergeReceipt, {
    target: `lane:${lane.lane_id}:1`,
    outcome: "contradicted",
    exit_code: 1,
    finished_at: new Date(Date.now() + 10000).toISOString(),
  });
  const afterLaneTarget = await call("impl_status", { run_id: run.run_id });
  assert.equal(afterLaneTarget.contract_obligations[0].status, "satisfied");
  assert.ok(afterLaneTarget.contract_obligations[0].evidence.some((e) => e.evidence_id === mergeReceiptId));

  writeManualReceipt(stateDir, run.run_id, mergeReceipt, {
    outcome: "contradicted",
    exit_code: 1,
    finished_at: new Date(Date.now() + 15000).toISOString(),
  });
  const afterMergeContradicted = await call("impl_status", { run_id: run.run_id });
  assert.equal(afterMergeContradicted.contract_obligations[0].status, "violated");

  const dir2 = freshDir("p43-manual");
  installFakeDocker(dir2, { exec: execRules(claims) });
  const repo2 = makeRepo(dir2, "repo", { stateDir });
  const planFile2 = path.join(dir2, "build.plan.md");
  write(
    planFile2,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd }],
      pins: ["P-1.1 [AC-1.E1] creates src/a.mjs"],
    }),
  );
  write(
    path.join(dir2, "build.md"),
    specText([{ ac: "AC-1", text: "a exists", contract: { ensures: { E1: "src/a.mjs exists" } } }]),
  );
  const run2 = await createNewRulesBuild(tools, dir2, {
    repo: repo2,
    plan: planFile2,
    runtime: runtimeFor(claims, { manual: ["AC-1"] }),
  });
  const st2Before = await call("impl_status", { run_id: run2.run_id });
  assert.deepEqual(st2Before.contract_obligations[0].checker, [cmd]);
  assert.equal(st2Before.contract_obligations[0].status, "pending");

  writeManualReceipt(stateDir, run2.run_id, mergeReceipt, {
    target: "merge:1:-",
    source: { heads: { ".": st2Before.integration_head }, digest: "x" },
    outcome: "verified",
    exit_code: 0,
  });
  const st2After = await call("impl_status", { run_id: run2.run_id });
  assert.equal(st2After.contract_obligations[0].status, "pending");
});

test("P-4.4 staleness across waves when a merge omits a checker row and refresh when rerun", async () => {
  const dir = freshDir("p44");
  const claims = ["AC-1", "AC-2", "AC-3", "P-1.1", "P-2.1", "P-3.1"];
  installFakeDocker(dir, { exec: claims.map((claim) => ({ when: `echo ${claim}:ok`, stdout: `${claim}:ok\n` })) });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "bin/exists.mjs": "import fs from 'node:fs';\nprocess.exit(fs.existsSync(process.argv[2]) ? 0 : 1);\n" } });
  const planFile = path.join(dir, "build.plan.md");
  const cmd1 = "node bin/exists.mjs src/f1.txt";
  const cmd2 = "test -f src/f2.txt";
  const cmd3 = "test -f src/f3.txt";

  write(
    planFile,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/f1.txt"] },
        { n: 2, files: ["src/f2.txt"] },
        { n: 3, depends: [2], files: ["src/f3.txt"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: cmd1 },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: cmd2 },
        { ac: "AC-3", step: 3, tag: "[static_assertion] [new]", cmd: cmd3 },
      ],
      pins: [
        "P-1.1 [AC-1.E1] file 1 exists",
        "P-2.1 [AC-2.E1] file 2 exists",
        "P-3.1 [AC-3.E1] file 3 exists",
      ],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      { ac: "AC-1", contract: { ensures: { E1: "src/f1.txt exists" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/f2.txt exists" } } },
      { ac: "AC-3", contract: { ensures: { E1: "src/f3.txt exists" } } },
    ]),
  );

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: { checks: Object.fromEntries(claims.map((claim) => [claim, { ...checkFor(claim), argv: ["echo", `${claim}:ok`], expected: `${claim}:ok` }])) } });

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it1 = await iterateOutside(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, it1.lane.lane_id, "T-1", "FIXED");
  const m1 = await mergeOutside(run);
  D.gateOpen(run);

  const s1 = await call("impl_status", { run_id: run.run_id });
  const ob1 = s1.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(ob1.status, "satisfied");
  assert.equal(ob1.revision, m1.head_sha);
  assert.deepEqual(
    ob1.evidence.filter((e) => e.cmd).map((e) => e.wave),
    [1],
  );

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it2 = await iterateOutside(run, "T-2", "mkdir -p src && echo 2 > src/f2.txt");
  await D.attest(run, it2.lane.lane_id, "T-2", "FIXED");
  const m2 = await mergeOutside(run);
  D.gateOpen(run);

  const s2 = await call("impl_status", { run_id: run.run_id });
  const ob2 = s2.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(ob2.status, "satisfied");
  assert.equal(ob2.revision, m2.head_sha);
  assert.deepEqual(
    ob2.evidence.filter((e) => e.cmd).map((e) => e.wave),
    [2],
  );

  const st = read(run.state_file);
  st.waves[1].merge.local_checks = st.waves[1].merge.local_checks.filter((r) => r.cmd !== cmd1);
  write(run.state_file, st);

  const s2Carried = await call("impl_status", { run_id: run.run_id });
  const obCarried = s2Carried.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(obCarried.status, "satisfied");
  assert.equal(obCarried.carried, true);
  assert.equal(obCarried.revision, m1.head_sha);

  delete st.waves[1].merge.changed_paths;
  write(run.state_file, st);

  const s2Stale = await call("impl_status", { run_id: run.run_id });
  const obStale = s2Stale.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(obStale.status, "stale");
  assert.equal(obStale.revision, m1.head_sha);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it3 = await iterateOutside(run, "T-3", "mkdir -p src && echo 3 > src/f3.txt");
  await D.attest(run, it3.lane.lane_id, "T-3", "FIXED");
  const m3 = await mergeOutside(run);
  D.gateOpen(run);

  const s3 = await call("impl_status", { run_id: run.run_id });
  const ob3 = s3.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(ob3.status, "satisfied");
  assert.equal(ob3.revision, m3.head_sha);
});

test("P-4.5 receiptRevision maps workspace path heads to alias headsSnapshot and single-repo to source.heads['.']", () => {
  const A = "111111111111aaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const B = "222222222222bbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const wsState = {
    layout: 3,
    repos: {
      api: { rel: "services/api-core", path: "/ws/services/api-core" },
      web: { rel: "apps/web-ui", path: "/ws/apps/web-ui" },
    },
  };
  const wsReceipt = { source: { heads: { "services/api-core": A, "apps/web-ui": B } } };
  const expected = "api@111111111111+web@222222222222";
  assert.equal(headsSnapshot({ api: A, web: B }), expected);
  assert.equal(receiptRevision(wsState, wsReceipt), expected);
  assert.notEqual(receiptRevision(wsState, wsReceipt), headsSnapshot(wsReceipt.source.heads));

  const singleState = { layout: 2, repo: "/tmp/repo" };
  const singleReceipt = { source: { heads: { ".": A } } };
  assert.equal(receiptRevision(singleState, singleReceipt), A);
});

test("P-4.6 verify:review obligation stays pending on PARTIAL and becomes reviewer_judgment on FIXED", async () => {
  const dir = freshDir("p46");
  const claims = ["AC-1", "P-1.1", "P-1.2"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const cmd = "test -f src/a.mjs";

  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd }],
      pins: [
        "P-1.1 [AC-1.E1] src/a.mjs exists",
        "P-1.2 [AC-1.E2] code style reviewed",
      ],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      {
        ac: "AC-1",
        contract: {
          ensures: { E1: "src/a.mjs exists", E2: "reviewed by cross-vendor attester" },
          verify: { E2: "review" },
        },
      },
    ]),
  );

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await iterateOutside(run, "T-1", "mkdir -p src && echo v1 > src/a.mjs");
  await D.attest(run, lane.lane_id, "T-1", "PARTIAL");

  const partialStatus = await call("impl_status", { run_id: run.run_id });
  const e2Partial = partialStatus.contract_obligations.find((o) => o.id === "AC-1.E2");
  assert.equal(e2Partial.status, "pending");
  assert.equal(e2Partial.reason, "awaiting an accepted attestation: T-1 (active)");

  await iterateOutside(run, "T-1", "echo v2 > src/a.mjs");
  await D.attest(run, lane.lane_id, "T-1", "FIXED");
  await mergeOutside(run);

  const doneStatus = await call("impl_status", { run_id: run.run_id });
  const e1Done = doneStatus.contract_obligations.find((o) => o.id === "AC-1.E1");
  const e2Done = doneStatus.contract_obligations.find((o) => o.id === "AC-1.E2");
  assert.equal(e1Done.status, "satisfied");
  assert.equal(e1Done.evidence_class, "machine");
  assert.equal(e2Done.status, "satisfied");
  assert.equal(e2Done.evidence_class, "reviewer_judgment");
});

test("P-4.7 deleting runtime after creation keeps receipt:AC-1 in checker but skips it so merge satisfies and completes", async () => {
  const dir = freshDir("p47");
  const claims = ["AC-1", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const cmd = "test -f src/a.mjs";

  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd }],
      pins: ["P-1.1 [AC-1.E1] src/a.mjs exists"],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([{ ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" } } }]),
  );

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  const st = read(run.state_file);
  delete st.runtime;
  write(run.state_file, st);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await iterateOutside(run, "T-1", "mkdir -p src && echo ok > src/a.mjs");
  await D.attest(run, lane.lane_id, "T-1", "FIXED");
  await mergeOutside(run);
  D.gateOpen(run);

  const status = await call("impl_status", { run_id: run.run_id });
  const ob = status.contract_obligations[0];
  assert.ok(ob.checker.includes("receipt:AC-1"));
  assert.equal(ob.status, "satisfied");
  assert.equal(ob.evidence_class, "machine");

  const closed = await call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  assert.equal(closed.outcome, "complete");
});

test("P-4.8 cross-AC pin citation adds citing AC checker and propagates its failures and flags", async () => {
  const dir = freshDir("p48-fail");
  const claims = ["AC-1", "AC-2", "P-1.1", "P-1.2"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const cmd1 = "test -f src/f1.txt";
  const cmd2 = "test -f src/f2.txt";

  write(
    planFile,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/f1.txt"] },
        { n: 2, files: ["src/f2.txt"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: cmd1 },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: cmd2 },
      ],
      pins: [
        "P-1.1 [AC-1.E1] file 1 exists",
        "P-1.2 [AC-2.E1] file 2 covered by AC-1 pin",
      ],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      { ac: "AC-1", contract: { ensures: { E1: "src/f1.txt exists" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/f2.txt exists" } } },
    ]),
  );

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  const initStatus = await call("impl_status", { run_id: run.run_id });
  const ac2Ob = initStatus.contract_obligations.find((o) => o.id === "AC-2.E1");
  assert.ok(ac2Ob.checker.includes(cmd2));
  assert.ok(ac2Ob.checker.includes(cmd1));

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const it1 = await iterateOutside(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  const it2 = await iterateOutside(run, "T-2", "mkdir -p src && echo 2 > src/f2.txt");
  await D.attest(run, it1.lane.lane_id, "T-1", "FIXED");
  await D.attest(run, it2.lane.lane_id, "T-2", "FIXED");
  await mergeOutside(run);

  const st = read(run.state_file);
  const row1 = st.waves[0].merge.local_checks.find((r) => r.cmd === cmd1);
  row1.exit = 1;
  st.waves[0].merge.all_checks_passed = false;
  write(run.state_file, st);

  const failStatus = await call("impl_status", { run_id: run.run_id });
  assert.equal(failStatus.contract_obligations.find((o) => o.id === "AC-2.E1").status, "violated");

  const dir2 = freshDir("p48-flag");
  installFakeDocker(dir2, { exec: execRules(claims) });
  const testFile = "test/a.test.mjs";
  const origTest = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("a", () => {',
    "  assert.equal(1, 1);",
    "  assert.equal(2, 2);",
    "});",
    "",
  ].join("\n");
  const repo2 = makeRepo(dir2, "repo", { stateDir, files: { [testFile]: origTest } });
  const planFile2 = path.join(dir2, "build.plan.md");
  write(
    planFile2,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/f1.txt", testFile] },
        { n: 2, files: ["src/f2.txt"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[behavioral_test] [existing]", cmd: `node --test ${testFile}` },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: cmd2 },
      ],
      pins: [
        "P-1.1 [AC-1.E1] test a passes",
        "P-1.2 [AC-2.E1] file 2 covered by AC-1 pin",
      ],
    }),
  );
  write(
    path.join(dir2, "build.md"),
    specText([
      { ac: "AC-1", contract: { ensures: { E1: "test a holds" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/f2.txt exists" } } },
    ]),
  );

  const run2 = await createNewRulesBuild(tools, dir2, { repo: repo2, plan: planFile2, runtime: runtimeFor(claims) });
  await call("route_wave", { run_id: run2.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const weakTest = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("a", () => {',
    "  assert.equal(1, 1);",
    "});",
    "",
  ].join("\n");
  const r1 = await iterateOutside(run2, "T-1", `mkdir -p src && echo 1 > src/f1.txt && ${writeFileCmd(testFile, weakTest)}`);
  assert.ok(r1.rec.integrity_flags?.likely_weakened?.length, JSON.stringify(r1.rec));
  const r2 = await iterateOutside(run2, "T-2", "mkdir -p src && echo 2 > src/f2.txt");
  const at1First = await call("assign_lane_attest", { run_id: run2.run_id, lane_id: r1.lane.lane_id });
  write(at1First.output_file, "ATTEST T-1: FIXED — looked good\n");
  const rec1First = await call("record_lane_attest", { run_id: run2.run_id, lane_id: r1.lane.lane_id });
  assert.equal(rec1First.needs_reattest, true);
  const at1Second = await call("assign_lane_attest", { run_id: run2.run_id, lane_id: r1.lane.lane_id });
  write(at1Second.output_file, "ATTEST T-1: FIXED — still looked good\n");
  await call("record_lane_attest", { run_id: run2.run_id, lane_id: r1.lane.lane_id });
  await D.attest(run2, r2.lane.lane_id, "T-2", "FIXED");
  await mergeOutside(run2);

  const flagStatus = await call("impl_status", { run_id: run2.run_id });
  const ac2Flagged = flagStatus.contract_obligations.find((o) => o.id === "AC-2.E1");
  assert.equal(ac2Flagged.status, "blocked");
  assert.match(ac2Flagged.reason, /^pending_review: J-1\b/);
});
