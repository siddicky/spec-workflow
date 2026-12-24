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
  read,
  write,
  refused,
  receiptsOf,
  specText,
  contractPlanText,
  outsideRunner,
  runShellOutsideRunner,
} from "./helpers/contract-fixture.mjs";
import { headsSnapshot, registerImplTools } from "../server/impl.mjs";

const { root, stateDir } = initContractEnv("rt-evidence-build-");

const plainWordCheck = (claim) => ({ service: "web", argv: ["echo", `${claim}:ok`], expected: `${claim}:ok`, observation: `${claim} holds` });
const plainWordRuntime = (claims) => ({ checks: Object.fromEntries(claims.map((claim) => [claim, plainWordCheck(claim)])) });
const plainWordExecRules = (claims) => claims.map((claim) => ({ when: `echo ${claim}:ok`, stdout: `${claim}:ok\n` }));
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
const retryVerificationOutside = async (run) => {
  const retried = await call("retry_wave_verification", { run_id: run.run_id });
  runShellOutsideRunner(retried.command);
  return call("record_wave_merge", { run_id: run.run_id });
};

function assumptionsSection(registry) {
  const body = Object.entries(registry)
    .map(([id, entry]) => [`${id}:`, ...Object.entries(entry).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`)].join("\n"))
    .join("\n");
  return `\n## Assumptions\n\n\`\`\`assumptions\n${body}\n\`\`\`\n`;
}

async function newBuild(label, { steps, acs, pins = [], contracts, registry = null, files = {}, verification = [], claims, runtime }) {
  const dir = freshDir(label);
  const allClaims = claims ?? [...acs.map((a) => a.ac), ...pins.map((p) => p.split(" ")[0])];
  installFakeDocker(dir, { exec: plainWordExecRules(allClaims) });
  const repo = makeRepo(dir, "repo", { stateDir, files });
  const plan = path.join(dir, "build.plan.md");
  write(plan, contractPlanText({ steps, acs, pins, verification }));
  if (contracts) write(path.join(dir, "build.md"), specText(contracts) + (registry ? assumptionsSection(registry) : ""));
  const run = await createNewRulesBuild(tools, dir, { repo, plan, runtime: runtime ?? plainWordRuntime(allClaims) });
  return { dir, repo, run, plan, claims: allClaims };
}

async function landWave(run, lanes, { gate = true } = {}) {
  await call("route_wave", { run_id: run.run_id, candidates: lanes.map(([task]) => ({ task_id: task })) });
  for (const [task, executor, stance = "FIXED"] of lanes) {
    const it = await iterateOutside(run, task, executor);
    assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
    await D.attest(run, it.lane.lane_id, task, stance);
  }
  const merged = await mergeOutside(run);
  if (gate) D.gateOpen(run);
  return merged;
}

const EXISTS_FILES = { "bin/exists.mjs": "import fs from 'node:fs';\nprocess.exit(process.argv.slice(2).every((f) => fs.existsSync(f)) ? 0 : 1);\n" };
const exists = (file) => `node bin/exists.mjs ${file}`;

const status = (run) => call("impl_status", { run_id: run.run_id });
const obligation = (st, id) => st.contract_obligations.find((o) => o.id === id);
const withoutRowsFor = (merge, cmd) => {
  for (const key of ["verification", "merge_checks", "local_checks"]) merge[key] = (merge[key] ?? []).filter((r) => r.cmd !== cmd);
};
function editState(run, edit) {
  const st = read(run.state_file);
  edit(st);
  write(run.state_file, st);
  return st;
}
const exported = (a) => ({ id: a.id, claim: a.claim, status: a.status, evidence: a.evidence, affects: a.affects });

const FLAG_CHECK = "node -e \"process.exit(require('fs').readFileSync('flag.txt','utf8').trim()==='ok'?0:1)\"";
const FLAG_CLAIM = "flag.txt reads ok on the merged head";

function flagBuild(label, { ac1Assumes = ["A-1"], ac2Assumes = ["A-2"] } = {}) {
  return newBuild(label, {
    steps: [
      { n: 1, files: ["flag.txt"] },
      { n: 2, depends: [1], files: ["src/b.mjs"] },
    ],
    acs: [
      { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f flag.txt" },
      { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
    ],
    pins: ["P-1.1 [AC-1.E1] flag.txt exists", "P-2.1 [AC-2.E1] src/b.mjs exists"],
    contracts: [
      { ac: "AC-1", contract: { ensures: { E1: "flag.txt exists" }, assumes: ac1Assumes } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" }, assumes: ac2Assumes } },
    ],
    registry: { "A-1": { claim: FLAG_CLAIM, check: FLAG_CHECK }, "A-2": { claim: "the host clock is monotonic" } },
  });
}

let flagged = null;
async function flaggedBuildAfterWave2() {
  if (flagged) return flagged;
  const ctx = await flagBuild("p21");
  const m1 = await landWave(ctx.run, [["T-1", "echo ok > flag.txt"]]);
  const afterWave1 = await status(ctx.run);
  const m2 = await landWave(ctx.run, [["T-2", "mkdir -p src && echo b > src/b.mjs && echo bad > flag.txt"]]);
  const afterWave2 = await status(ctx.run);
  flagged = { ...ctx, m1, m2, afterWave1, afterWave2 };
  return flagged;
}

test("P-2.1 assumption statuses come from the check run at every wave merge", async () => {
  const { run, m1, m2, afterWave1, afterWave2 } = await flaggedBuildAfterWave2();

  const a1 = afterWave1.assumptions.find((a) => a.id === "A-1");
  assert.deepEqual(exported(a1), {
    id: "A-1",
    claim: FLAG_CLAIM,
    status: "validated",
    evidence: [{ wave: 1, head_sha: m1.head_sha, cmd: FLAG_CHECK, exit: 0 }],
    affects: ["AC-1.E1"],
  });

  const a1Later = afterWave2.assumptions.find((a) => a.id === "A-1");
  assert.equal(a1Later.status, "violated");
  assert.equal(a1Later.evidence.length, 1);
  assert.equal(a1Later.evidence[0].wave, 2);
  assert.equal(a1Later.evidence[0].head_sha, m2.head_sha);
  assert.equal(a1Later.evidence[0].exit, 1);
  const wave2Rows = read(run.state_file).waves[1].merge.assumption_checks;
  assert.deepEqual(wave2Rows.map((r) => [r.assumption, r.cmd]), [["A-1", FLAG_CHECK]]);

  const a2 = afterWave2.assumptions.find((a) => a.id === "A-2");
  assert.equal(a2.status, "unverified");
  assert.equal(a2.reason, "no check");
  assert.deepEqual(a2.affects, ["AC-2.E1"]);
});

test("P-3.1 a violated assumption blocks the obligations that assume it and refuses complete; an unverified one does not", async () => {
  const { run, afterWave2 } = await flaggedBuildAfterWave2();
  const ac1 = obligation(afterWave2, "AC-1.E1");
  assert.equal(ac1.status, "blocked");
  assert.equal(ac1.reason, "assumption A-1 violated");
  assert.equal(obligation(afterWave2, "AC-2.E1").status, "satisfied");
  const err = await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  assert.match(err, /contract obligations outstanding: /);
  assert.match(err, /AC-1\.E1 \(blocked\)/);

  const other = await flagBuild("p31-unverified", { ac1Assumes: ["A-2"], ac2Assumes: [] });
  await landWave(other.run, [["T-1", "echo ok > flag.txt"]]);
  await landWave(other.run, [["T-2", "mkdir -p src && echo b > src/b.mjs && echo bad > flag.txt"]]);
  const st = await status(other.run);
  assert.equal(st.assumptions.find((a) => a.id === "A-1").status, "violated");
  assert.equal(st.assumptions.find((a) => a.id === "A-2").status, "unverified");
  assert.equal(obligation(st, "AC-1.E1").status, "satisfied");
  const closed = await call("close_impl_run", { run_id: other.run.run_id, outcome: "complete" });
  assert.equal(closed.outcome, "complete");
});

test("P-8.4 the report sorts every obligation into one evidence class and assumptions.json is written beside it", async () => {
  const { run } = await flaggedBuildAfterWave2();
  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted", reason: "assumption A-1 violated" });
  const st = await status(run);
  const reportDir = path.join(read(run.state_file).repo, ".spec-ralph");
  const report = fs.readFileSync(path.join(reportDir, "report.md"), "utf8");
  const obligationsAt = report.indexOf("## Contract obligations");
  const classesAt = report.indexOf("## Evidence by class");
  assert.ok(obligationsAt >= 0 && classesAt > obligationsAt);
  const section = report.slice(classesAt).split(/\n## /)[0];
  for (const o of st.contract_obligations) {
    const primary = section.split("\n").filter((line) => line.startsWith(`- ${o.id} (`) || line.startsWith(`- ${o.id}: `));
    assert.equal(primary.length, 1, `${o.id} in ${section}`);
  }

  const exportFile = read(path.join(reportDir, "assumptions.json"));
  assert.equal(exportFile.revision, st.integration_head);
  assert.deepEqual(exportFile.assumptions, st.assumptions.map(exported));

  const dir = freshDir("p84-nospec");
  installFakeDocker(dir, { exec: execRules(["AC-1"]) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const plan = path.join(dir, "nospec.plan.md");
  write(
    plan,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
    }),
  );
  const bare = await createNewRulesBuild(tools, dir, { repo, plan, runtime: runtimeFor(["AC-1"]) });
  await call("close_impl_run", { run_id: bare.run_id, outcome: "aborted", reason: "fixture" });
  assert.deepEqual(read(path.join(repo, ".spec-ralph", "assumptions.json")).assumptions, []);
  const bareReport = fs.readFileSync(path.join(repo, ".spec-ralph", "report.md"), "utf8");
  const bareSection = bareReport.slice(bareReport.indexOf("## Evidence by class")).split(/\n## /)[0];
  const bodies = bareSection.split(/\n### /).slice(1).map((part) => part.split("\n").slice(1).join("\n").trim());
  assert.deepEqual(bodies, ["none", "none", "none", "none (spec-guard evidence is not part of the build report)", "none", "none", "none"]);
});

test("P-2.2 a run opened before the registry existed resumes and reports its assumption ids undefined", async () => {
  const ctx = await newBuild("p22", {
    steps: [{ n: 1, files: ["src/a.mjs"] }],
    acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" }],
    pins: ["P-1.1 [AC-1.E1] src/a.mjs exists"],
    contracts: [{ ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" }, assumes: ["A-1", "A-3"] } }],
  });
  editState(ctx.run, (st) => {
    delete st.contract.assumptions;
    delete st.contract.assumptions_sha256;
  });
  const resumed = await call("create_impl_run", {
    plan_path: ctx.plan,
    repo: ctx.repo,
    path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
    runtime: plainWordRuntime(ctx.claims),
  });
  assert.equal(resumed.resumed, true);
  const st = await status(ctx.run);
  assert.deepEqual(st.assumptions.map((a) => [a.id, a.status, a.claim]), [["A-1", "undefined", null], ["A-3", "undefined", null]]);
});

test("P-5.7 machine evidence carries past merges that did not touch its dependency set and goes stale when one does", async () => {
  const cmd1 = exists("src/a.mjs");
  const ctx = await newBuild("p57", {
    files: EXISTS_FILES,
    steps: [
      { n: 1, files: ["src/a.mjs"] },
      { n: 2, depends: [1], files: ["src/b.mjs"] },
      { n: 3, depends: [2], files: ["src/a.mjs"] },
    ],
    acs: [
      { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: cmd1 },
      { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
      { ac: "AC-3", step: 3, tag: "[static_assertion] [new]", cmd: "grep -q three src/a.mjs" },
    ],
    pins: ["P-1.1 [AC-1.E1] a exists", "P-2.1 [AC-2.E1] b exists", "P-3.1 [AC-3.E1] a says three"],
    contracts: [
      { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
      { ac: "AC-3", contract: { ensures: { E1: "src/a.mjs says three" } } },
    ],
  });
  const m1 = await landWave(ctx.run, [["T-1", "mkdir -p src && echo one > src/a.mjs"]]);
  await landWave(ctx.run, [["T-2", "mkdir -p src && echo b > src/b.mjs"]]);
  const st2 = editState(ctx.run, (st) => withoutRowsFor(st.waves[1].merge, cmd1));

  const carried = obligation(await status(ctx.run), "AC-1.E1");
  assert.equal(carried.status, "satisfied");
  assert.equal(carried.evidence_class, "machine");
  assert.equal(carried.revision, m1.head_sha);
  assert.equal(carried.carried, true);

  const changedPaths = st2.waves[1].merge.changed_paths;
  editState(ctx.run, (st) => delete st.waves[1].merge.changed_paths);
  const fallback = obligation(await status(ctx.run), "AC-1.E1");
  assert.equal(fallback.status, "stale");
  assert.equal(fallback.revision, m1.head_sha);
  assert.match(fallback.head_rule, /recorded no changed paths/);
  editState(ctx.run, (st) => (st.waves[1].merge.changed_paths = changedPaths));

  await landWave(ctx.run, [["T-3", "echo three > src/a.mjs"]]);
  editState(ctx.run, (st) => withoutRowsFor(st.waves[2].merge, cmd1));
  const stale = obligation(await status(ctx.run), "AC-1.E1");
  assert.equal(stale.status, "stale");
  assert.equal(stale.revision, m1.head_sha);
  const wave3 = stale.invalidated_by.find((e) => e.wave === 3);
  assert.ok(wave3 && wave3.paths.includes("src/a.mjs"), JSON.stringify(stale.invalidated_by));
});

const CHECK_DATA_SCRIPT = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "const arg = process.argv[2];",
  "const file = fs.statSync(arg).isDirectory() ? path.join(arg, 'data.json') : arg;",
  "JSON.parse(fs.readFileSync(file, 'utf8'));",
  "",
].join("\n");

async function operandBuild(label, { check, scriptPath, step2Executor, source = CHECK_DATA_SCRIPT }) {
  const ctx = await newBuild(label, {
    files: { "fixtures/data.json": "{\"v\": 1}\n" },
    steps: [
      { n: 1, files: [scriptPath] },
      { n: 2, depends: [1], files: ["src/b.mjs"] },
    ],
    acs: [
      { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: check },
      { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
    ],
    pins: ["P-1.1 [AC-1.E1] the data reads", "P-2.1 [AC-2.E1] b exists"],
    contracts: [
      { ac: "AC-1", contract: { ensures: { E1: "the fixture data parses" } } },
      { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } },
    ],
  });
  const script = Buffer.from(source).toString("base64");
  const m1 = await landWave(ctx.run, [["T-1", `mkdir -p "$(dirname ${scriptPath})" && echo ${script} | base64 -d > ${scriptPath}`]]);
  await landWave(ctx.run, [["T-2", `mkdir -p src && echo b > src/b.mjs && ${step2Executor}`]]);
  editState(ctx.run, (st) => withoutRowsFor(st.waves[1].merge, check));
  return { ...ctx, m1, ob: obligation(await status(ctx.run), "AC-1.E1") };
}

test("P-5.8 a checker's explicit file operands join the dependency set", async () => {
  const rewriteData = "mkdir -p fixtures && echo '{\"v\": 2}' > fixtures/data.json";
  const file = await operandBuild("p58-file", {
    check: "node test/check-data.mjs fixtures/data.json",
    scriptPath: "test/check-data.mjs",
    step2Executor: rewriteData,
  });
  assert.ok(file.ob.dependency_set.includes("fixtures/data.json"));
  assert.equal(file.ob.status, "stale");
  assert.equal(file.ob.revision, file.m1.head_sha);
  assert.deepEqual(file.ob.invalidated_by, [{ wave: 2, paths: ["fixtures/data.json"] }]);

  const dirOperand = await operandBuild("p58-dir", {
    check: "node test/check-data.mjs ./fixtures",
    scriptPath: "test/check-data.mjs",
    step2Executor: rewriteData,
  });
  assert.ok(dirOperand.ob.dependency_set.includes("fixtures/"));
  assert.equal(dirOperand.ob.status, "stale");
  assert.deepEqual(dirOperand.ob.invalidated_by, [{ wave: 2, paths: ["fixtures/data.json"] }]);

  const untouched = await operandBuild("p58-docs", {
    check: "node test/check-data.mjs fixtures/data.json",
    scriptPath: "test/check-data.mjs",
    step2Executor: "mkdir -p docs && echo x > docs/x.md",
  });
  assert.equal(untouched.ob.status, "satisfied");
  assert.equal(untouched.ob.carried, true);
  assert.equal(untouched.ob.revision, untouched.m1.head_sha);

  const program = await operandBuild("p58-bin", {
    check: "node bin/check fixtures/data.json",
    scriptPath: "bin/check",
    step2Executor: "echo '// changed' >> bin/check",
  });
  assert.ok(program.ob.dependency_set.includes("bin/check"));
  assert.ok(program.ob.dependency_set.includes("bin/check/"));
  assert.equal(program.ob.status, "stale");
  assert.ok(program.ob.invalidated_by.some((e) => e.wave === 2 && e.paths.includes("bin/check")), JSON.stringify(program.ob.invalidated_by));
});

const CHECK_DATA_SCRIPT_CJS = [
  "const fs = require('node:fs');",
  "JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
  "",
].join("\n");

test("P-5.8 an extensionless node script operand goes stale when the file node resolves it to changes", async () => {
  const resolved = await operandBuild("p58-bin-js", {
    check: "node bin/check fixtures/data.json",
    scriptPath: "bin/check.js",
    source: CHECK_DATA_SCRIPT_CJS,
    step2Executor: "echo '// changed' >> bin/check.js",
  });
  for (const form of ["bin/check", "bin/check/", "bin/check.js", "bin/check.mjs", "bin/check.cjs", "bin/check.json", "bin/check.node", "bin/check/index.js", "bin/check/index.mjs", "bin/check/index.cjs", "bin/check/package.json"]) {
    assert.ok(resolved.ob.dependency_set.includes(form), `${form} in ${JSON.stringify(resolved.ob.dependency_set)}`);
  }
  assert.equal(resolved.ob.status, "stale");
  assert.equal(resolved.ob.revision, resolved.m1.head_sha);
  assert.equal(resolved.ob.carried, undefined);
  assert.ok(resolved.ob.invalidated_by.some((e) => e.wave === 2 && e.paths.includes("bin/check.js")), JSON.stringify(resolved.ob.invalidated_by));
});

const PROBE = { service: "web", argv: ["node", "scripts/probe.mjs", "fixtures/r.json"], expected: "probe: ok", observation: "the probe reads the fixture" };

async function receiptBuild(label, step2Executor) {
  const claims = ["AC-1", "AC-2", "P-1.1", "P-2.1"];
  const dir = freshDir(label);
  installFakeDocker(dir, { exec: [...execRules(claims), { when: "node scripts/probe.mjs fixtures/r.json", stdout: "probe: ok\n" }] });
  const repo = makeRepo(dir, "repo", { stateDir, files: { ...EXISTS_FILES, "fixtures/r.json": "{}\n" } });
  const plan = path.join(dir, "build.plan.md");
  write(
    plan,
    contractPlanText({
      steps: [
        { n: 1, files: ["scripts/probe.mjs"] },
        { n: 2, depends: [1], files: ["src/b.mjs"] },
      ],
      acs: [
        { ac: "AC-2", step: 1, tag: "[static_assertion] [new]", cmd: exists("scripts/probe.mjs") },
        { ac: "AC-1", step: 2, tag: "[static_assertion] [new]", cmd: exists("src/b.mjs") },
      ],
      pins: ["P-1.1 [AC-1.E1] b exists", "P-2.1 [AC-2.E1] the probe answers"],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      { ac: "AC-1", contract: { ensures: { E1: "src/b.mjs exists" } } },
      { ac: "AC-2", contract: { ensures: { E1: "the probe answers" } } },
    ]),
  );
  const runtime = runtimeFor(claims);
  runtime.checks["AC-2"] = PROBE;
  const run = await createNewRulesBuild(tools, dir, { repo, plan, runtime });
  const m1 = await landWave(run, [["T-1", "mkdir -p scripts && echo 'console.log(1)' > scripts/probe.mjs"]]);
  await landWave(run, [["T-2", `mkdir -p src && echo b > src/b.mjs && ${step2Executor}`]]);
  const receiptDir = path.join(stateDir, "orbstack", run.run_id);
  for (const r of receiptsOf(stateDir, run.run_id)) {
    if (r.claim === "AC-2" && String(r.target).startsWith("merge:2")) fs.rmSync(path.join(receiptDir, `${r.evidence_id}.json`));
  }
  return { run, m1, ob: obligation(await status(run), "AC-2.E1") };
}

test("P-5.9 a receipt from an older merge takes the head rule even when no later merge touched its operands", async () => {
  const { ob, m1 } = await receiptBuild("p59-receipt-docs", "mkdir -p docs && echo x > docs/x.md");
  assert.ok(ob.checker.includes("receipt:AC-2"));
  assert.ok(!ob.dependency_set.includes("fixtures/r.json"), JSON.stringify(ob.dependency_set));
  assert.equal(ob.status, "stale");
  assert.equal(ob.revision, m1.head_sha);
  assert.equal(ob.carried, undefined);
  assert.equal(ob.invalidated_by, undefined);
  assert.equal(ob.head_rule, "receipt evidence counts only at the head it was taken at");
});

test("P-5.9 a checker with a receipt stays stale under the head rule through impl_status, and complete is refused naming it", async () => {
  const { run, m1, ob: built } = await receiptBuild("p59-receipt-command", "mkdir -p docs && echo x > docs/x.md");
  const [command] = built.checker.filter((entry) => !entry.startsWith("receipt:"));
  assert.deepEqual(built.checker, [command, "receipt:AC-2"]);
  const st2 = editState(run, (st) => withoutRowsFor(st.waves[1].merge, command));
  assert.ok(
    !st2.waves[1].merge.changed_paths.some((p) => built.dependency_set.includes(p)),
    JSON.stringify([st2.waves[1].merge.changed_paths, built.dependency_set]),
  );

  const ob = obligation(await status(run), "AC-2.E1");
  assert.equal(ob.status, "stale");
  assert.equal(ob.revision, m1.head_sha);
  assert.notEqual(ob.carried, true);
  assert.equal(ob.head_rule, "receipt evidence counts only at the head it was taken at");

  const err = await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  assert.match(err, /contract obligations outstanding: /);
  assert.match(err, /AC-2\.E1 \(stale\)/);
});

function reviewBuild(label, { step2Files = ["src/a.mjs"], ac2Cmd = "grep -q two src/a.mjs" } = {}) {
  return newBuild(label, {
    files: EXISTS_FILES,
    steps: [
      { n: 1, files: ["src/a.mjs"] },
      { n: 2, depends: [1], files: step2Files },
    ],
    acs: [
      { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: exists("src/a.mjs") },
      { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: ac2Cmd },
    ],
    pins: ["P-1.1 [AC-1.E1] a exists", "P-1.2 [AC-1.E2] a reads well", "P-2.1 [AC-2.E1] step 2 holds"],
    contracts: [
      { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists", E2: "src/a.mjs reads well" }, verify: { E2: "review" } } },
      { ac: "AC-2", contract: { ensures: { E1: "step 2 holds" } } },
    ],
  });
}

async function staleReviewBuild(label) {
  const ctx = await reviewBuild(label);
  await call("route_wave", { run_id: ctx.run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await iterateOutside(ctx.run, "T-1", "mkdir -p src && echo one > src/a.mjs");
  await D.attest(ctx.run, it.lane.lane_id, "T-1", "FIXED");
  const beforeMerge = obligation(await status(ctx.run), "AC-1.E2");
  const m1 = await mergeOutside(ctx.run);
  D.gateOpen(ctx.run);
  const afterMerge = obligation(await status(ctx.run), "AC-1.E2");
  const m2 = await landWave(ctx.run, [["T-2", "echo two > src/a.mjs"]]);
  return { ...ctx, m1, m2, beforeMerge, afterMerge, afterWave2: await status(ctx.run) };
}

test("P-6.2 a review judgment takes the landing merge's head and goes stale when a later merge touches its dependencies", async () => {
  const ctx = await staleReviewBuild("p62");
  assert.equal(ctx.beforeMerge.status, "pending");
  assert.equal(ctx.beforeMerge.reason, "awaiting the merge that lands the attested lane");
  assert.equal(ctx.afterMerge.status, "satisfied");
  assert.equal(ctx.afterMerge.evidence_class, "reviewer_judgment");
  assert.equal(ctx.afterMerge.revision, ctx.m1.head_sha);

  const stale = obligation(ctx.afterWave2, "AC-1.E2");
  assert.equal(stale.status, "stale");
  assert.equal(stale.evidence_class, "reviewer_judgment");
  assert.equal(stale.revision, ctx.m1.head_sha);
  assert.deepEqual(stale.invalidated_by, [{ wave: 2, paths: ["src/a.mjs"] }]);
  assert.ok(
    ctx.afterWave2.next.some((h) => h.includes("review obligation AC-1.E2 is stale: route a new task for AC-1")),
    JSON.stringify(ctx.afterWave2.next),
  );
  assert.ok(!ctx.afterWave2.next_actions.some((a) => a.why.includes("review obligation AC-1.E2")));

  const other = await reviewBuild("p62-untouched", { step2Files: ["src/b.mjs"], ac2Cmd: "test -f src/b.mjs" });
  const m1 = await landWave(other.run, [["T-1", "mkdir -p src && echo one > src/a.mjs"]]);
  await landWave(other.run, [["T-2", "mkdir -p src && echo b > src/b.mjs"]]);
  const carried = obligation(await status(other.run), "AC-1.E2");
  assert.equal(carried.status, "satisfied");
  assert.equal(carried.evidence_class, "reviewer_judgment");
  assert.equal(carried.revision, m1.head_sha);
  assert.equal(carried.carried, true);
});

test("P-6.3 a review judgment over several tasks takes the latest landing, also through a verification retry", async () => {
  const ctx = await newBuild("p63", {
    steps: [
      { n: 1, files: ["src/a.mjs"] },
      { n: 2, depends: [1], files: ["src/b.mjs"] },
    ],
    acs: [
      { ac: "AC-1", steps: [1, 2], tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" },
      { ac: "AC-2", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs && test ! -f src/break.txt" },
      { ac: "AC-3", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
    ],
    pins: ["P-1.1 [AC-1.E1] a exists", "P-1.2 [AC-1.E2] the work reads well", "P-2.1 [AC-2.E1] nothing breaks", "P-3.1 [AC-3.E1] b exists"],
    contracts: [
      { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists", E2: "the work reads well" }, verify: { E2: "review" } } },
      { ac: "AC-2", contract: { ensures: { E1: "nothing breaks" } } },
      { ac: "AC-3", contract: { ensures: { E1: "src/b.mjs exists" } } },
    ],
  });
  await landWave(ctx.run, [["T-1", "mkdir -p src && echo a > src/a.mjs"]]);
  const m2 = await landWave(ctx.run, [["T-2", "mkdir -p src && echo b > src/b.mjs && echo x > src/break.txt"]], { gate: false });
  assert.equal(m2.all_checks_passed, false);

  const landed = obligation(await status(ctx.run), "AC-1.E2");
  assert.equal(landed.status, "satisfied");
  assert.equal(landed.revision, m2.head_sha);

  const retried = await retryVerificationOutside(ctx.run);
  assert.equal(retried.head_sha, m2.head_sha);
  const wave2 = read(ctx.run.state_file).waves[1];
  assert.deepEqual(wave2.merge.merged, []);
  assert.deepEqual(wave2.merge.already, []);
  assert.ok(wave2.verification_attempts[0].merge.merged.length > 0);
  const afterRetry = obligation(await status(ctx.run), "AC-1.E2");
  assert.equal(afterRetry.status, "satisfied");
  assert.equal(afterRetry.revision, m2.head_sha);
});

async function rejudge(ctx, executor, { stance = null } = {}) {
  const decision = { decision_ref: `re-judge ${ctx.run.run_id}`, reason: "AC-1.E2 went stale" };
  const proposal = { new: { title: "Re-judge AC-1", ac_refs: ["AC-1"], rationale: "Re-judge the review clause of AC-1 on the current head.", operator_decision: decision } };
  let routed = await call("route_wave", { run_id: ctx.run.run_id, candidates: [proposal] });
  const task = read(ctx.run.state_file).tasks.find((t) => t.title === "Re-judge AC-1");
  if (!routed.routed) routed = await call("route_wave", { run_id: ctx.run.run_id, candidates: [{ task_id: task.id }] });
  assert.equal(routed.routed, true, JSON.stringify(routed));
  const it = await iterateOutside(ctx.run, task.id, executor);
  if (stance) {
    await D.attest(ctx.run, it.lane.lane_id, task.id, stance);
    await call("reset_lane", { run_id: ctx.run.run_id, lane_id: it.lane.lane_id });
  }
  assert.equal(read(ctx.run.state_file).tasks.find((t) => t.id === task.id).status, "returned");
  await call("resolve_task", { run_id: ctx.run.run_id, task_id: task.id, resolution: "accepted", reason: "the clause still holds on the current head" });
  return { task, lane: it.lane.lane_id };
}

test("P-6.4 an operator-accepted re-judge lane gives the review obligation a new revision as operator_accepted, with or without a change", async () => {
  const ctx = await staleReviewBuild("p64");
  assert.equal(obligation(ctx.afterWave2, "AC-1.E2").status, "stale");
  const { lane } = await rejudge(ctx, "true");
  const merged = await outsideRunner(async () => {
    const st = read(ctx.run.state_file);
    if (st.waves.at(-1).merge) {
      const wave = await call("route_wave", { run_id: ctx.run.run_id, candidates: [] });
      assert.equal(wave.routed, true, JSON.stringify(wave));
    }
    return D.merge(ctx.run);
  });
  const wave = read(ctx.run.state_file).waves.at(-1);
  assert.ok(wave.merge.already.includes(lane), JSON.stringify(wave.merge));
  const rejudged = obligation(await status(ctx.run), "AC-1.E2");
  assert.equal(rejudged.status, "operator_accepted");
  assert.equal(rejudged.evidence_class, null);
  assert.equal(rejudged.revision, merged.head_sha);

  const changed = await staleReviewBuild("p64-changed");
  const { lane: changedLane } = await rejudge(changed, "echo again > src/a.mjs", { stance: "PARTIAL" });
  await outsideRunner(async () => {
    const st = read(changed.run.state_file);
    if (st.waves.at(-1).merge) await call("route_wave", { run_id: changed.run.run_id, candidates: [] });
    return D.merge(changed.run);
  });
  const changedMerge = read(changed.run.state_file).waves.at(-1).merge;
  assert.ok([...changedMerge.merged, ...changedMerge.already].includes(changedLane), JSON.stringify(changedMerge));
  const ruled = obligation(await status(changed.run), "AC-1.E2");
  assert.equal(ruled.status, "operator_accepted");
  assert.equal(ruled.evidence_class, null);
  assert.equal(ruled.revision, changedMerge.head_sha);
});

const OLD_HEAD = "1".repeat(40);
const NEW_HEAD = "2".repeat(40);

function storedRun({ obligations, waves, runtime = undefined, contract = { snapshot: {}, assumptions: {} } }) {
  return {
    run_id: "i-stored", kind: "implement", layout: 2, run8: "stored", status: "closed",
    repo: process.cwd(), wave: waves.length, integration_branch: "stored",
    tasks: [], lanes: [], acs: [], verification: [], merge_checks: [],
    ...(runtime ? { runtime } : {}),
    contract, contract_obligations: obligations, waves,
  };
}

async function storedStatus(state, { receipts = [] } = {}) {
  const stored = {};
  registerImplTools(stored, {
    loadRun: () => state, git: () => NEW_HEAD, nowIso: () => "2026-12-20T00:00:00Z",
    runtimeStore: { receipts: () => receipts },
  });
  return stored.impl_status.run({ run_id: state.run_id });
}

const twoWaves = (cmd, changed) => [
  { n: 1, task_ids: [], lanes: [], merge: { head_sha: OLD_HEAD, conflicts: [], local_checks: [{ cmd, exit: 0 }] } },
  { n: 2, task_ids: [], lanes: [], merge: { head_sha: NEW_HEAD, conflicts: [], changed_paths: changed } },
];

test("P-5.8 a checker the word rule cannot read safely falls back to the head rule", async () => {
  for (const cmd of [
    "node test/check-data.mjs < fixtures/data.json",
    "node test/check-data.mjs $FIXTURES/data.json",
    "node test/check-data.mjs `ls fixtures/`",
    "node test/check-data.mjs fixtures/{a,b}.json",
    "node test/check-data.mjs ../shared/data.json",
  ]) {
    const state = storedRun({
      obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["test/check-data.mjs"], checker: [cmd] }],
      waves: twoWaves(cmd, ["docs/guide.md"]),
    });
    const [ob] = (await storedStatus(state)).contract_obligations;
    assert.deepEqual([ob.status, ob.head_rule, ob.dependency_set], ["stale", "no dependency set", []], cmd);
  }
});

test("P-5.8 a quoted, escaped or compound checker falls back to the head rule", async () => {
  const cmd = "node test/check-data.mjs 'fixtures/a b.json' fixtures/c\\ d.json && true";
  const state = storedRun({
    obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["test/check-data.mjs"], checker: [cmd] }],
    waves: twoWaves(cmd, ["docs/guide.md"]),
  });
  const [ob] = (await storedStatus(state)).contract_obligations;
  assert.deepEqual([ob.status, ob.head_rule, ob.dependency_set], ["stale", "no dependency set", []]);
});

test("P-5.8 a checker outside the program and word allowlist takes the head rule after an unrelated merge", async () => {
  for (const cmd of [
    "npx vitest run test/a.test.mjs",
    "git -C fixtures ls-files --error-unmatch -- ./data.json",
    "env node test/check-data.mjs fixtures/data.json",
    "node --prefix fixtures test/check-data.mjs fixtures/data.json",
    "node test/check-data.mjs ./",
    "node check-data.mjs",
    "node --test",
    "test -f src/a.mjs",
  ]) {
    const state = storedRun({
      obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["test/check-data.mjs"], checker: [cmd] }],
      waves: twoWaves(cmd, ["docs/guide.md"]),
    });
    const [ob] = (await storedStatus(state)).contract_obligations;
    assert.deepEqual([ob.status, ob.revision, ob.head_rule, ob.dependency_set, ob.carried], ["stale", OLD_HEAD, "no dependency set", [], undefined], cmd);
  }
});

test("P-5.8 an allowlisted checker of root-relative literal words carries past an unrelated merge", async () => {
  for (const cmd of [
    "node test/check-data.mjs fixtures/data.json",
    "node --test test/a.test.mjs",
    "bin/check fixtures/data.json",
  ]) {
    const state = storedRun({
      obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["test/check-data.mjs"], checker: [cmd] }],
      waves: twoWaves(cmd, ["docs/guide.md"]),
    });
    const [ob] = (await storedStatus(state)).contract_obligations;
    assert.deepEqual([ob.status, ob.revision, ob.carried], ["satisfied", OLD_HEAD, true], cmd);
  }
});

test("P-5.8 node resolution forms join only the script operand, never --test files or data operands", async () => {
  const cases = [
    ["node bin/check fixtures/data.json", ["bin/check.js", "bin/check/package.json"], ["fixtures/data.json.js"]],
    ["node -- bin/check fixtures/data.json", ["bin/check.js", "bin/check/package.json"], ["fixtures/data.json.js"]],
    ["node --test test/a.test.mjs", ["test/a.test.mjs"], ["test/a.test.mjs.js"]],
  ];
  for (const [cmd, present, absent] of cases) {
    const state = storedRun({
      obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs"], checker: [cmd] }],
      waves: twoWaves(cmd, ["docs/guide.md"]),
    });
    const [ob] = (await storedStatus(state)).contract_obligations;
    for (const p of present) assert.ok(ob.dependency_set.includes(p), `${cmd}: ${p}`);
    for (const p of absent) assert.ok(!ob.dependency_set.includes(p), `${cmd}: ${p}`);
  }
});

test("P-5.9 a receipt adds no operands to the dependency set and takes the head rule", async () => {
  const procedure = { service: "web", argv: ["sh", "-c", "node scripts/probe.mjs fixtures/r.json"], expected: "probe: ok", observation: "the probe reads the fixture" };
  const state = storedRun({
    runtime: { checks: { "AC-1": procedure } },
    obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs"], checker: ["receipt:AC-1"] }],
    waves: [
      { n: 1, task_ids: [], lanes: [], merge: { head_sha: OLD_HEAD, conflicts: [] } },
      { n: 2, task_ids: [], lanes: [], merge: { head_sha: NEW_HEAD, conflicts: [], changed_paths: ["docs/guide.md"] } },
    ],
  });
  const receipt = { ...procedure, claim: "AC-1", evidence_id: "E-stored", target: "merge:1:-", source: { heads: { ".": OLD_HEAD } }, outcome: "verified", finished_at: "2026-12-20T00:00:00Z" };
  const [ob] = (await storedStatus(state, { receipts: [receipt] })).contract_obligations;
  assert.deepEqual([ob.status, ob.head_rule, ob.dependency_set], ["stale", "receipt evidence counts only at the head it was taken at", ["src/a.mjs"]]);
});

test("P-6.3 a same-head verification retry's own rows replace the archived attempt's rows", async () => {
  const cmd = "test -f src/a.mjs";
  const check = "test -f flag.txt";
  const archived = {
    head_sha: NEW_HEAD, conflicts: [], changed_paths: ["src/a.mjs"],
    local_checks: [{ cmd, exit: 1 }], assumption_checks: [{ assumption: "A-1", cmd: check, exit: 1 }],
  };
  const retried = {
    head_sha: NEW_HEAD, conflicts: [], changed_paths: ["src/a.mjs"],
    local_checks: [{ cmd, exit: 0 }], assumption_checks: [{ assumption: "A-1", cmd: check, exit: 0 }],
  };
  const state = storedRun({
    contract: { snapshot: { "AC-1": { assumes: ["A-1"] } }, assumptions: { "A-1": { claim: "flag exists", check } } },
    obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", assumptions: ["A-1"], dependencies: ["src/a.mjs"], checker: [cmd] }],
    waves: [
      { n: 1, task_ids: [], lanes: [], merge: { head_sha: OLD_HEAD, conflicts: [] } },
      { n: 2, task_ids: [], lanes: [], verification_attempts: [{ merge: archived }], merge: retried },
    ],
  });
  const st = await storedStatus(state);
  assert.deepEqual(
    [st.assumptions[0].status, st.assumptions[0].evidence],
    ["validated", [{ wave: 2, head_sha: NEW_HEAD, cmd: check, exit: 0 }]],
  );
  const [ob] = st.contract_obligations;
  assert.deepEqual([ob.status, ob.revision, ob.evidence], ["satisfied", NEW_HEAD, [{ wave: 2, head_sha: NEW_HEAD, cmd, exit: 0 }]]);
});

test("P-5.8 a flag word that carries a path falls back to the head rule", async () => {
  for (const cmd of ["node test/check-data.mjs --data=fixtures/data.json", "node test/check-data.mjs -Ifixtures/"]) {
    const state = storedRun({
      obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["test/check-data.mjs"], checker: [cmd] }],
      waves: twoWaves(cmd, ["docs/guide.md"]),
    });
    const [ob] = (await storedStatus(state)).contract_obligations;
    assert.deepEqual([ob.status, ob.head_rule, ob.dependency_set], ["stale", "no dependency set", []], cmd);
  }
});

test("P-5.8 a workspace check with no SR_REPO prefix resolves its operands from the workspace root", async () => {
  const oldHeads = { api: OLD_HEAD, web: OLD_HEAD };
  const heads = { api: OLD_HEAD, web: NEW_HEAD };
  const cmd = "node web/scripts/check.mjs web/fixtures/r.json";
  const state = {
    run_id: "i-stored", kind: "implement", layout: 3, status: "closed", wave: 2,
    workspace: "/nonexistent/ws", state_root: "/nonexistent/ws/.spec-ralph",
    repos: {
      api: { path: "/nonexistent/ws/api", rel: "api", integration_branch: "stored" },
      web: { path: "/nonexistent/ws/web", rel: "web", integration_branch: "stored" },
    },
    tasks: [{ id: "T-1", status: "done", repo: "api", ac_refs: ["AC-1"], files_line: ["src/a.mjs"], local_checks: [] }],
    lanes: [], acs: [], verification: [], merge_checks: [],
    contract: { snapshot: {}, assumptions: {} },
    contract_obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs"], checker: [cmd] }],
    waves: [
      { n: 1, task_ids: [], lanes: [], merge: { head_sha: headsSnapshot(oldHeads), conflicts: [], local_checks: [{ cmd, exit: 0 }] } },
      { n: 2, task_ids: [], lanes: [], merge: { head_sha: headsSnapshot(heads), conflicts: [], changed_paths: ["web:fixtures/r.json"] } },
    ],
  };
  const stored = {};
  registerImplTools(stored, {
    loadRun: () => state, git: (repo) => (repo.endsWith("/web") ? NEW_HEAD : OLD_HEAD), nowIso: () => "2026-12-20T00:00:00Z",
    runtimeStore: { receipts: () => [] },
  });
  const [ob] = (await stored.impl_status.run({ run_id: state.run_id })).contract_obligations;
  assert.ok(ob.dependency_set.includes("web:fixtures/r.json"), JSON.stringify(ob.dependency_set));
  assert.ok(ob.dependency_set.includes("web:scripts/check.mjs"), JSON.stringify(ob.dependency_set));
  assert.deepEqual(
    [ob.status, ob.revision, ob.invalidated_by],
    ["stale", headsSnapshot(oldHeads), [{ wave: 2, paths: ["web:fixtures/r.json"] }]],
  );
});

test("P-6.3 a same-head verification retry's changed_paths are the retry record's own, as stored", async () => {
  const cmd = exists("src/a.mjs");
  const archived = { head_sha: NEW_HEAD, conflicts: [] };
  const retried = { head_sha: NEW_HEAD, conflicts: [], changed_paths: ["docs/guide.md"] };
  const state = storedRun({
    obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs"], checker: [cmd] }],
    waves: [
      { n: 1, task_ids: [], lanes: [], merge: { head_sha: OLD_HEAD, conflicts: [], local_checks: [{ cmd, exit: 0 }] } },
      { n: 2, task_ids: [], lanes: [], verification_attempts: [{ merge: archived }], merge: retried },
    ],
  });
  const [ob] = (await storedStatus(state)).contract_obligations;
  assert.deepEqual([ob.status, ob.carried, ob.revision], ["satisfied", true, OLD_HEAD]);
});

test("P-5.8 a file test checker takes the head rule after an unrelated merge", async () => {
  const cmd = "test -f src/a.mjs";
  const state = storedRun({
    obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs"], checker: [cmd] }],
    waves: twoWaves(cmd, ["docs/guide.md"]),
  });
  const [ob] = (await storedStatus(state)).contract_obligations;
  assert.deepEqual([ob.status, ob.revision, ob.head_rule, ob.carried], ["stale", OLD_HEAD, "no dependency set", undefined]);
});

test("P-5.7 evidence recorded only at an archived verification attempt's head takes the head rule after the retry merge", async () => {
  const cmd = exists("src/a.mjs");
  const ARCHIVED_HEAD = "3".repeat(40);
  const state = storedRun({
    obligations: [{ id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs"], checker: [cmd] }],
    waves: [
      { n: 1, task_ids: [], lanes: [], merge: { head_sha: OLD_HEAD, conflicts: [], changed_paths: [] } },
      {
        n: 2, task_ids: [], lanes: [],
        verification_attempts: [{ merge: { head_sha: ARCHIVED_HEAD, conflicts: [], changed_paths: ["src/a.mjs"], local_checks: [{ cmd, exit: 0 }] } }],
        merge: { head_sha: NEW_HEAD, conflicts: [], changed_paths: ["docs/guide.md"] },
      },
    ],
  });
  const [ob] = (await storedStatus(state)).contract_obligations;
  assert.deepEqual(
    [ob.status, ob.revision, ob.carried, ob.invalidated_by, ob.head_rule],
    ["stale", ARCHIVED_HEAD, undefined, undefined, `revision ${ARCHIVED_HEAD} is not a final wave-merge head`],
  );
});
