import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  git,
  specText,
  contractPlanText,
  outsideRunner,
  writeFileCmd,
} from "./helpers/contract-fixture.mjs";
import { obligationStatuses } from "../server/obligations.mjs";
import { checkPassed, checkResult, oracleSnapshot } from "../bin/check-delta.mjs";

const { root, stateDir } = initContractEnv("rt-reference-oracle-credit-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

const FAST_CHECK = fileURLToPath(new URL("./node_modules/fast-check/lib/fast-check.js", import.meta.url));
const REF = "src/ref/price.mjs";
const PROD = "src/price.mjs";
const HARNESS_PATH = "test/oracle/price.oracle.mjs";
const CORPUS = "test/oracle/corpus/price/";
const CMD = `node ${HARNESS_PATH}`;
const CLAIMS = ["AC-4", "P-4.1", "T-2", "T-4"];
const HEAD_RULE = "reference oracle evidence counts only at the head it was taken at";
const ORACLE_BULLET =
  "- AC-4: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";

const harnessText = (numRuns) => `import fs from "node:fs";
import * as fc from ${JSON.stringify(FAST_CHECK)};
import { price as reference } from "../../src/ref/price.mjs";
import { price } from "../../src/price.mjs";

const corpus = ${JSON.stringify(CORPUS)};
let replayed = 0;
for (const name of fs.readdirSync(corpus).sort()) {
  const order = JSON.parse(fs.readFileSync(corpus + name, "utf8"));
  if (reference(order) !== price(order)) {
    console.log("REFERENCE AC-4: COUNTEREXAMPLE " + corpus + name);
    process.exit(1);
  }
  replayed++;
}
let cases = 0;
let shrunk = null;
const order = fc.record({ n: fc.integer({ min: 0, max: 100 }), qty: fc.integer({ min: 1, max: 10 }) });
try {
  fc.assert(fc.property(order, (o) => {
    cases++;
    const same = reference(o) === price(o);
    if (!same) shrunk = o;
    return same;
  }), { numRuns: ${numRuns}, seed: 42 });
} catch {
  const file = corpus + "cx-42.json";
  fs.writeFileSync(file, JSON.stringify(shrunk) + "\\n");
  console.log("REFERENCE AC-4: COUNTEREXAMPLE " + file);
  process.exit(1);
}
console.log("REFERENCE AC-4: cases=" + cases + " seed=42 corpus=" + replayed);
console.log("REFERENCE AC-4: holds");
`;

const writeFile = (file, text) => `mkdir -p ${path.posix.dirname(file)} && ${writeFileCmd(file, `${text}\n`)}`;
const referenceStep = (numRuns) => [
  writeFile(REF, "export const price = (o) => o.n * o.qty;"),
  writeFile(HARNESS_PATH, harnessText(numRuns)),
].join(" && ");
const PRODUCTION = writeFile(PROD, "export const price = (o) => o.qty * o.n;");
const BUGGY_PRODUCTION = writeFile(PROD, "export const price = (o) => o.qty * o.n + (o.n > 60 ? 1 : 0);");

function oraclePlan({ secondCheck = null } = {}) {
  return contractPlanText({
    steps: [
      { n: 2, files: secondCheck ? [REF, HARNESS_PATH, secondCheck.file] : [REF, HARNESS_PATH] },
      { n: 3, files: [PROD], depends: [2] },
      { n: 4, files: ["src/other.mjs"], depends: [2] },
    ],
    acs: [
      { ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd: CMD },
      ...(secondCheck ? [{ ac: "AC-4", step: 3, tag: "[static_assertion] [new]", cmd: secondCheck.cmd }] : []),
    ],
    pins: ["P-4.1 [AC-4.E1] price agrees with the reference on every generated order"],
    extra: ["## Reference oracles", "", secondCheck ? ORACLE_BULLET.replace(`\`${HARNESS_PATH}\`;`, `\`${HARNESS_PATH}\`, \`${secondCheck.file}\`;`) : ORACLE_BULLET, ""].join("\n"),
  });
}

let seq = 0;
async function build(label, { cap = 10, secondCheck = null } = {}) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", {
    stateDir,
    files: { [`${CORPUS}c1.json`]: '{"n": 3, "qty": 2}\n', [`${CORPUS}c2.json`]: '{"n": 30, "qty": 1}\n' },
  });
  const planFile = path.join(dir, "oracle.plan.md");
  write(planFile, oraclePlan({ secondCheck }));
  write(path.join(dir, "oracle.md"), specText([{ ac: "AC-4", contract: { ensures: { E1: "price agrees with the reference implementation" } } }]));
  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(CLAIMS),
    params: { executor: "claude", attester: "codex", lane_iter_cap: cap },
  });
  return { ...run, repo };
}

const state = (run) => read(run.state_file);
const iterate = (run, task, executor) => outsideRunner(() => D.iterate(run, task, executor));
const obligationsOf = async (run) => (await call("impl_status", { run_id: run.run_id })).contract_obligations;
const ac4 = async (run) => (await obligationsOf(run)).find((o) => o.id === "AC-4.E1");
const lastRow = (run, laneId) => {
  const lane = state(run).lanes.find((l) => l.id === laneId);
  return read(path.join(lane.out_dir, "result.json")).checks.find((c) => c.cmd === CMD);
};

async function landReferenceStep(run, numRuns = 200, extra = null) {
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it = await iterate(run, "T-2", extra ? `${referenceStep(numRuns)} && ${extra}` : referenceStep(numRuns));
  await D.attest(run, it.lane.lane_id, "T-2", "FIXED");
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
  assert.ok(state(run).reference_freeze["AC-4"], "the merge that lands T-2 freezes AC-4");
}

async function landProduction(run) {
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it = await iterate(run, "T-3", PRODUCTION);
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  await D.attest(run, it.lane.lane_id, "T-3", "FIXED");
  const merged = await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
  return { it, merged };
}

test("P-4.5 before the merge that lands the reference step, AC-4's obligations are pending as not landed", async () => {
  const run = await build("p45");
  const before = await ac4(run);
  assert.equal(before.oracle, "AC-4");
  assert.equal(before.status, "pending");
  assert.equal(before.reason, "reference oracle AC-4 not landed");

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it = await iterate(run, "T-2", referenceStep(200));
  await D.attest(run, it.lane.lane_id, "T-2", "FIXED");
  const attested = await ac4(run);
  assert.equal(attested.status, "pending");
  assert.equal(attested.reason, "reference oracle AC-4 not landed");
});

test("P-4.4 a real fast-check harness credits AC-4 as property tested at the head, and it is stale once the head moves without the check", async () => {
  const run = await build("p44");
  await landReferenceStep(run);
  const frozen = state(run).reference_freeze["AC-4"];

  const laneChecks = read(state(run).lanes.find((l) => l.task_id === "T-2").checks_file);
  assert.deepEqual(laneChecks, []);

  const { it, merged } = await landProduction(run);
  const t3Checks = read(state(run).lanes.find((l) => l.id === it.lane.lane_id).checks_file);
  assert.deepEqual(t3Checks.find((c) => c.cmd === CMD).oracle, {
    ac: "AC-4",
    files: [REF, HARNESS_PATH],
    corpus: CORPUS,
    min_cases: 200,
    frozen_files: frozen.files,
    frozen_digest: frozen.digest,
    approved_paths: [],
  });
  const manifest = read(state(run).waves.at(-1).merge_assigned.manifest_file);
  assert.deepEqual(manifest.checks.local.find((c) => c.cmd === CMD).oracle.frozen_digest, frozen.digest);

  const head = state(run).integration_head;
  assert.equal(merged.head_sha, head);
  const credited = await ac4(run);
  assert.equal(credited.status, "satisfied", credited.reason);
  assert.equal(credited.evidence_class, "machine");
  assert.equal(credited.evidence_method, "property_tested");
  assert.equal(credited.cases, 200);
  assert.equal(credited.seed, "42");
  assert.equal(credited.oracle_digest, frozen.digest);
  assert.equal(credited.revision, head);
  assert.equal(Object.hasOwn(credited, "carried"), false);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-4" }] });
  const t4 = await iterate(run, "T-4", writeFile("src/other.mjs", "export const other = 1;"));
  assert.equal(t4.rec.lane_status, "attesting", JSON.stringify(t4.rec));
  await D.attest(run, t4.lane.lane_id, "T-4", "FIXED");
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
  const later = state(run);
  assert.notEqual(later.integration_head, head);
  assert.equal((await ac4(run)).status, "satisfied");

  const merge = later.waves.at(-1).merge;
  for (const key of ["verification", "merge_checks", "local_checks"]) merge[key] = (merge[key] ?? []).filter((r) => r.cmd !== CMD);
  write(run.state_file, later);
  const stale = await ac4(run);
  assert.equal(stale.status, "stale");
  assert.match(stale.head_rule, /reference oracle evidence counts only at the head it was taken at/);
  assert.equal(Object.hasOwn(stale, "evidence_method"), false);
});

test("P-4.4 with the harness at numRuns 5 the iteration fails on the case count and complete is refused", async () => {
  const run = await build("p44-few", { cap: 1 });
  await landReferenceStep(run, 5);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it = await iterate(run, "T-3", PRODUCTION);
  const row = lastRow(run, it.lane.lane_id);
  assert.equal(row.exit, 0);
  assert.equal(row.acceptance_valid, false);
  assert.equal(row.acceptance_reason, "reference oracle AC-4: ran 5 cases, needs 200");
  assert.notEqual(it.rec.lane_status, "attesting");

  const err = await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  assert.match(err, /contract obligations outstanding: /);

});

test("P-4.4 a wave merge whose AC-4 row exits 0 with the harness at numRuns 5 records that row failing on the case count", async () => {
  const run = await build("p44-merge");
  await landReferenceStep(run);
  await landProduction(run);
  const frozen = state(run).reference_freeze["AC-4"];

  const s = state(run);
  await call("approve_protected_edit", {
    run_id: run.run_id,
    task_id: "T-4",
    expected_revision: s.revision,
    path: HARNESS_PATH,
    base_sha: git(run.repo, "rev-parse", s.integration_branch),
    reason: "the harness needs a different run count",
    decision_ref: "operator decision 1",
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-4" }] });
  const t4 = await iterate(run, "T-4", `${writeFile(HARNESS_PATH, harnessText(5))} && ${writeFile("src/other.mjs", "export const other = 1;")}`);
  assert.equal(t4.rec.lane_status, "attesting", JSON.stringify(t4.rec));
  await D.attest(run, t4.lane.lane_id, "T-4", "FIXED");

  const a = await outsideRunner(() => D.assignMerge(run));
  const local = read(a.manifest_file).checks.local.find((c) => c.cmd === CMD);
  assert.deepEqual(local.oracle.approved_paths, [HARNESS_PATH]);
  assert.equal(local.oracle.frozen_digest, frozen.digest);
  const result = read(a.result_path);
  const mergeRow = result.local_checks.find((c) => c.cmd === CMD);
  assert.equal(mergeRow.exit, 0);
  assert.equal(mergeRow.acceptance_reason, "reference oracle AC-4: ran 5 cases, needs 200");
  assert.equal(result.all_checks_passed, false);
});

test("P-4.4 a production price that differs from the reference fails the iteration on the shrunk counterexample", async () => {
  const run = await build("p44-cx");
  await landReferenceStep(run);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it = await iterate(run, "T-3", BUGGY_PRODUCTION);
  const row = lastRow(run, it.lane.lane_id);
  const file = `${CORPUS}cx-42.json`;
  assert.equal(row.acceptance_reason, `reference oracle AC-4: counterexample ${file}`);
  assert.deepEqual(row.oracle.counterexamples, [file]);
  assert.notEqual(it.rec.lane_status, "attesting");
  const shrunk = JSON.parse(row.oracle.counterexample_files[0].text);
  assert.ok(shrunk.n > 60, JSON.stringify(shrunk));
});

const DIGEST = "d1";
const HEAD = "h2";
test("every accepted check of an oracle AC carries the oracle and is judged by it: a second check exiting 0 with no holds line fails the lane", async () => {
  const second = { file: "test/oracle/boundary.oracle.mjs", cmd: "node test/oracle/boundary.oracle.mjs" };
  const run = await build("second-check", { secondCheck: second });
  await landReferenceStep(run, 200, writeFile(second.file, 'console.log("boundary ok");'));
  const frozen = state(run).reference_freeze["AC-4"];

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it = await iterate(run, "T-3", PRODUCTION);
  const lane = state(run).lanes.find((l) => l.id === it.lane.lane_id);
  const checks = read(path.join(path.dirname(lane.out_dir), "checks.json")).filter((c) => c.ac === "AC-4");
  assert.deepEqual(checks.map((c) => c.cmd).sort(), [CMD, second.cmd].sort());
  for (const check of checks) {
    assert.equal(check.oracle?.ac, "AC-4", check.cmd);
    assert.equal(check.oracle.min_cases, 200, check.cmd);
    assert.equal(check.oracle.frozen_digest, frozen.digest, check.cmd);
  }

  const rows = read(path.join(lane.out_dir, "result.json")).checks;
  const secondRow = rows.find((c) => c.cmd === second.cmd);
  assert.equal(secondRow.exit, 0);
  assert.equal(secondRow.oracle.pass, false);
  assert.equal(secondRow.acceptance_reason, "reference oracle AC-4: no holds line");
  assert.equal(rows.find((c) => c.cmd === CMD).oracle.pass, true);
  assert.notEqual(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
});

const oracleDef = (overrides = {}) => ({
  id: "AC-4.E1",
  acceptance_criterion: "AC-4",
  predicate: "price agrees with the reference implementation",
  dependencies: [PROD],
  checker: [CMD],
  assumptions: [],
  verify: "machine",
  pins: [],
  oracle: "AC-4",
  ...overrides,
});
const oracles = (frozen = true) => ({ "AC-4": { frozen, digest: frozen ? DIGEST : null, cmd: CMD } });
const facts = (overrides = {}) => ({
  ac: "AC-4", cases: 200, seed: "42", corpus_replayed: 2, corpus_files: 2, oracle_digest: DIGEST, frozen_digest: DIGEST,
  approved_paths: [], counterexamples: [], counterexample_files: [], head: HEAD, pass: true, ...overrides,
});
const mergeAt = (head_sha, rows, wave = 2) => ({ wave, head_sha, final: true, rows, changed_paths: [PROD] });
const statusOf = (def, merges, { frozen = true, currentHead = HEAD } = {}) =>
  obligationStatuses({ obligations: [def], merges, currentHead, oracles: oracles(frozen) })[0];

test("P-4.8 an oracle row at the head with matching oracle, digest and head satisfies; any mismatch blocks", () => {
  const ok = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0, oracle: facts() }])]);
  assert.equal(ok.status, "satisfied");
  assert.equal(ok.evidence_class, "machine");
  assert.equal(ok.evidence_method, "property_tested");
  assert.equal(ok.cases, 200);
  assert.equal(ok.seed, "42");
  assert.equal(ok.oracle_digest, DIGEST);
  assert.equal(ok.revision, HEAD);

  const other = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0, oracle: facts({ ac: "AC-6" }) }])]);
  assert.equal(other.status, "blocked");
  assert.equal(other.reason, "reference oracle AC-4: no row of this oracle at the frozen digest");

  const oldDigest = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0, oracle: facts({ oracle_digest: "d0" }) }])]);
  assert.equal(oldDigest.status, "blocked");
  assert.equal(oldDigest.reason, "reference oracle AC-4: no row of this oracle at the frozen digest");

  const elsewhere = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0, oracle: facts({ head: "h1" }) }])]);
  assert.equal(elsewhere.status, "blocked");
  assert.equal(elsewhere.reason, "reference oracle AC-4: row ran at h1, not at h2");
  assert.equal(Object.hasOwn(elsewhere, "evidence_method"), false);

  const pin = "node --test test/price.test.mjs";
  const cited = statusOf(oracleDef({ checker: [CMD, pin] }), [mergeAt(HEAD, [
    { cmd: CMD, exit: 0, oracle: facts() },
    { cmd: pin, exit: 0 },
  ])]);
  assert.equal(cited.status, "satisfied", cited.reason);
  assert.equal(cited.evidence_method, "property_tested");
});

test("P-4.6 a passing oracle-command row with no oracle facts blocks the obligation", () => {
  const out = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0 }])]);
  assert.equal(out.status, "blocked");
  assert.equal(out.reason, "reference oracle AC-4: check row has no oracle facts");
  assert.equal(Object.hasOwn(out, "evidence_method"), false);
});

test("crediting by exit code alone is refused: a passing row whose oracle facts did not pass is not satisfied", () => {
  const out = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0, oracle: facts({ pass: false }) }])]);
  assert.notEqual(out.status, "satisfied");
  assert.equal(Object.hasOwn(out, "evidence_method"), false);
});

test("an oracle obligation is pending as not landed before the freeze, whatever its rows", () => {
  const out = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0, oracle: facts() }])], { frozen: false });
  assert.equal(out.status, "pending");
  assert.equal(out.reason, "reference oracle AC-4 not landed");
});

test("a failed oracle row is violated with its acceptance reason", () => {
  const reason = "reference oracle AC-4: ran 5 cases, needs 200";
  const out = statusOf(oracleDef(), [mergeAt(HEAD, [{ cmd: CMD, exit: 0, acceptance_valid: false, acceptance_reason: reason, oracle: facts({ cases: 5, pass: false }) }])]);
  assert.equal(out.status, "violated");
  assert.equal(out.reason, `${CMD}: ${reason}`);
});

test("oracle evidence never carries: a later merge that did not run the check leaves it stale under the head rule", () => {
  const merges = [
    mergeAt("h1", [{ cmd: CMD, exit: 0, oracle: facts({ head: "h1" }) }], 1),
    { wave: 2, head_sha: HEAD, final: true, rows: [], changed_paths: ["README.md"] },
  ];
  const out = statusOf(oracleDef({ dependency_set: [PROD] }), merges);
  assert.equal(out.status, "stale");
  assert.equal(out.head_rule, HEAD_RULE);
  assert.equal(Object.hasOwn(out, "carried"), false);

  const plain = statusOf(oracleDef({ oracle: undefined, dependency_set: [PROD] }), merges);
  assert.equal(plain.status, "satisfied");
  assert.equal(plain.carried, true);
});

test("a row of another check of the oracle AC is judged by the oracle rules: no oracle facts blocks, qualifying facts satisfy", () => {
  const second = "node test/boundary.check.mjs";
  const def = oracleDef({ checker: [CMD, second] });
  const bare = statusOf(def, [mergeAt(HEAD, [
    { ac: "AC-4", cmd: CMD, exit: 0, oracle: facts() },
    { ac: "AC-4", cmd: second, exit: 0 },
  ])]);
  assert.equal(bare.status, "blocked");
  assert.equal(bare.reason, "reference oracle AC-4: check row has no oracle facts");
  assert.equal(Object.hasOwn(bare, "evidence_method"), false);

  const judged = statusOf(def, [mergeAt(HEAD, [
    { ac: "AC-4", cmd: CMD, exit: 0, oracle: facts() },
    { ac: "AC-4", cmd: second, exit: 0, oracle: facts({ seed: "7" }) },
  ])]);
  assert.equal(judged.status, "satisfied", judged.reason);
  assert.equal(judged.evidence_method, "property_tested");
  assert.equal(judged.seed, "42");

  const earlier = statusOf(def, [
    mergeAt("h1", [{ ac: "AC-4", cmd: second, exit: 0, oracle: facts({ head: "h1" }) }], 1),
    { wave: 2, head_sha: HEAD, final: true, changed_paths: ["README.md"], rows: [{ ac: "AC-4", cmd: CMD, exit: 0, oracle: facts() }] },
  ]);
  assert.equal(earlier.status, "stale");
  assert.equal(earlier.head_rule, HEAD_RULE);
});

test("a pin cited from another AC keeps the dependency carry rule beside fresh oracle evidence", () => {
  const pin = "node --test test/pin.test.mjs";
  const def = oracleDef({ checker: [CMD, pin], dependency_set: [PROD] });
  const oracleAtHead = { wave: 2, head_sha: HEAD, final: true, rows: [{ ac: "AC-4", cmd: CMD, exit: 0, oracle: facts() }] };
  const pinAtH1 = { wave: 1, head_sha: "h1", final: true, changed_paths: [], rows: [{ ac: "AC-1", cmd: pin, exit: 0 }] };

  const carried = statusOf(def, [pinAtH1, { ...oracleAtHead, changed_paths: ["README.md"] }]);
  assert.equal(carried.status, "satisfied", carried.reason);
  assert.equal(carried.revision, HEAD);
  assert.equal(carried.evidence_method, "property_tested");

  const invalidated = statusOf(def, [pinAtH1, { ...oracleAtHead, changed_paths: [PROD] }]);
  assert.equal(invalidated.status, "stale");
  assert.deepEqual(invalidated.invalidated_by, [{ wave: 2, paths: [PROD] }]);
  assert.equal(Object.hasOwn(invalidated, "head_rule"), false);
  assert.equal(Object.hasOwn(invalidated, "evidence_method"), false);
});

test("P-4.7 a definition without oracle is computed as before and carries no oracle fields", () => {
  const def = oracleDef();
  delete def.oracle;
  const merges = [mergeAt(HEAD, [{ cmd: CMD, exit: 0 }])];
  const withOracles = obligationStatuses({ obligations: [def], merges, currentHead: HEAD, oracles: oracles() })[0];
  const without = obligationStatuses({ obligations: [def], merges, currentHead: HEAD })[0];
  assert.deepEqual(withOracles, without);
  assert.equal(without.status, "satisfied");
  for (const key of ["evidence_method", "cases", "seed", "oracle_digest", "oracle"]) assert.equal(Object.hasOwn(without, key), false, key);
});

test("P-4.7 a build whose plan has no oracle gives obligations with no oracle fields", async () => {
  const dir = path.join(root, `plain-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(["AC-1", "P-1.1"]) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "plain.plan.md");
  const check = "node src/a.mjs";
  write(planFile, contractPlanText({
    steps: [{ n: 1, files: ["src/a.mjs"] }],
    acs: [{ ac: "AC-1", step: 1, cmd: check }],
    pins: ["P-1.1 [AC-1.E1] a prints its test report"],
  }));
  write(path.join(dir, "plain.md"), specText([{ ac: "AC-1", contract: { ensures: { E1: "a passes" } } }]));
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(["AC-1", "P-1.1"]), params: { executor: "claude", attester: "codex" } });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await iterate(run, "T-1", writeFile("src/a.mjs", String.raw`console.log("ok 1 - a\n1..1\n# tests 1\n# pass 1\n# fail 0");`));
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  assert.equal(Object.hasOwn(read(state(run).lanes[0].checks_file)[0], "oracle"), false);
  await D.attest(run, it.lane.lane_id, "T-1", "FIXED");
  await outsideRunner(() => D.merge(run));
  const obligations = await obligationsOf(run);
  assert.equal(obligations.find((o) => o.id === "AC-1.E1").status, "satisfied");
  for (const o of obligations) {
    for (const key of ["evidence_method", "cases", "seed", "oracle_digest", "oracle"]) assert.equal(Object.hasOwn(o, key), false, `${o.id} ${key}`);
  }
  assert.equal(git(repo, "rev-parse", state(run).integration_branch), state(run).integration_head);
});

const RUNNER_LOG = "REFERENCE AC-4: cases=200 seed=42 corpus=2\nREFERENCE AC-4: holds\nREFERENCE AC-5: COUNTEREXAMPLE x.json\n";
const GIT_IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false"];
const gitAt = (cwd, ...args) => execFileSync("git", [...GIT_IDENTITY, ...args], { cwd, encoding: "utf8" }).trim();
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const sortedDigest = (files) => sha256([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => `${f.path}\u0000${f.sha256}\n`).join(""));

function tempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(repo, rel, text) {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
}

function commitIn(repo) {
  gitAt(repo, "add", "-A");
  gitAt(repo, "commit", "-q", "-m", "change");
}

function oracleRepo(t) {
  const repo = path.join(tempDir(t, "rt-oracle-credit-runner-"), "repo");
  fs.mkdirSync(repo);
  gitAt(repo, "init", "-q", "-b", "main");
  put(repo, ".gitignore", "node_modules/\n*.tmp\n");
  put(repo, REF, "export const price = (o) => o.qty * o.unit;\n");
  put(repo, HARNESS_PATH, `console.log(${JSON.stringify(RUNNER_LOG)});\n`);
  put(repo, PROD, "export const price = (o) => o.unit * o.qty;\n");
  put(repo, `${CORPUS}c1.json`, '{"qty":1,"unit":2}\n');
  put(repo, `${CORPUS}c2.json`, '{"qty":0,"unit":9}\n');
  commitIn(repo);
  return repo;
}

function frozenOf(repo) {
  const files = [REF, HARNESS_PATH].map((p) => ({ path: p, sha256: sha256(fs.readFileSync(path.join(repo, p))) }));
  return { files, digest: sortedDigest(files) };
}

function runnerCheck(repo, over = {}) {
  const f = frozenOf(repo);
  return {
    ac: "AC-4",
    cmd: CMD,
    ...over,
    oracle: { ac: "AC-4", files: [REF, HARNESS_PATH], corpus: CORPUS, min_cases: 200, frozen_files: f.files, frozen_digest: f.digest, approved_paths: [] },
  };
}

function judgeRow(repo, check, { log = RUNNER_LOG, exit = 0, start = oracleSnapshot(check, repo), between = () => {} } = {}) {
  between();
  return checkResult(check, { exit, timed_out: false, log: null }, { cwd: repo, output: log, oracle_start: start });
}

test("P-4.3 a passing oracle check stores the oracle facts on the row and passes", (t) => {
  const repo = oracleRepo(t);
  const result = judgeRow(repo, runnerCheck(repo));
  assert.equal(checkPassed(result), true, result.acceptance_reason);
  const digest = frozenOf(repo).digest;
  assert.deepEqual(result.oracle, {
    ac: "AC-4", cases: 200, seed: "42", corpus_replayed: 2, corpus_files: 2, oracle_digest: digest, frozen_digest: digest,
    approved_paths: [], counterexamples: [], counterexample_files: [], head: gitAt(repo, "rev-parse", "HEAD"), pass: true,
  });
});

test("P-4.3 a reference file changed after the frozen digest was taken fails on the digest", (t) => {
  const repo = oracleRepo(t);
  const check = runnerCheck(repo);
  put(repo, REF, "export const price = () => 0;\n");
  commitIn(repo);
  const result = judgeRow(repo, check);
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: reference digest differs from the frozen one");
});

test("P-4.3 a reference file that is a symlink is refused", (t) => {
  const repo = oracleRepo(t);
  const check = runnerCheck(repo);
  put(repo, "elsewhere/price.mjs", fs.readFileSync(path.join(repo, REF), "utf8"));
  fs.rmSync(path.join(repo, REF));
  fs.symlinkSync("../../elsewhere/price.mjs", path.join(repo, REF));
  commitIn(repo);
  const result = judgeRow(repo, check);
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: reference file src/ref/price.mjs is a symlink");
});

test("P-4.3 a harness written after the pre-run snapshot fails as changed during the check", (t) => {
  const repo = oracleRepo(t);
  const result = judgeRow(repo, runnerCheck(repo), { between: () => fs.appendFileSync(path.join(repo, HARNESS_PATH), "// edited\n") });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: reference files changed during the check");
});

test("P-4.3 without a pre-run snapshot the row fails", (t) => {
  const repo = oracleRepo(t);
  const result = checkResult(runnerCheck(repo), { exit: 0, timed_out: false, log: null }, { cwd: repo, output: RUNNER_LOG });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: no pre-run snapshot");
});

test("P-4.3 an untracked, ignored or ignored-directory corpus file, or a corpus under an ignored parent, differs from the head", (t) => {
  const reason = "reference oracle AC-4: reference or corpus file differs from the checked-out head";
  const cases = {
    "untracked corpus file": (repo) => put(repo, `${CORPUS}c3.json`, "{}\n"),
    "ignored corpus file": (repo) => put(repo, `${CORPUS}c3.tmp`, "{}\n"),
    "file under an ignored corpus subdirectory": (repo) => { put(repo, ".git/info/exclude", `${CORPUS}extra/\n`); put(repo, `${CORPUS}extra/c4.json`, "{}\n"); },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const repo = oracleRepo(t);
    const check = runnerCheck(repo);
    mutate(repo);
    assert.equal(oracleSnapshot(check, repo).problem, reason, name);
  }

  const repo = oracleRepo(t);
  put(repo, ".gitignore", "node_modules/\nfixtures/\n");
  put(repo, "fixtures/corpus/c1.json", "{}\n");
  commitIn(repo);
  const check = runnerCheck(repo);
  check.oracle.corpus = "fixtures/corpus/";
  assert.equal(oracleSnapshot(check, repo).problem, reason);
});

test("P-4.3 an uncommitted edit to a tracked production file is refused; untracked node_modules is not", (t) => {
  const repo = oracleRepo(t);
  const check = runnerCheck(repo);
  put(repo, "node_modules/x.js", "module.exports = 1;\n");
  assert.equal(oracleSnapshot(check, repo).problem, null);
  put(repo, PROD, "export const price = () => 0;\n");
  assert.equal(oracleSnapshot(check, repo).problem, "reference oracle AC-4: tracked files differ from the checked-out head");
});

test("P-4.3 a corpus of c1.json and a tracked .boundary.json counts 2", (t) => {
  const repo = oracleRepo(t);
  fs.rmSync(path.join(repo, `${CORPUS}c2.json`));
  put(repo, `${CORPUS}.boundary.json`, "{}\n");
  commitIn(repo);
  assert.equal(oracleSnapshot(runnerCheck(repo), repo).corpus_files, 2);
});

test("P-4.3 a working directory that is not a git repository gives a git failure", (t) => {
  const dir = tempDir(t, "rt-oracle-credit-nogit-");
  for (const rel of [REF, HARNESS_PATH]) put(dir, rel, "x\n");
  const saved = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = path.dirname(dir);
  try {
    const check = { ac: "AC-4", cmd: CMD, oracle: { ac: "AC-4", files: [REF, HARNESS_PATH], corpus: CORPUS, min_cases: 200, frozen_files: null, frozen_digest: null, approved_paths: [] } };
    const problem = oracleSnapshot(check, dir).problem;
    assert.ok(problem?.startsWith("reference oracle AC-4: git failed: "), problem);
  } finally {
    if (saved === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = saved;
  }
});

test("P-4.3 a behavioral_test oracle check reports the reference-oracle runner with its case count", (t) => {
  const repo = oracleRepo(t);
  const result = judgeRow(repo, runnerCheck(repo, { check_kind: "behavioral_test" }));
  assert.equal(checkPassed(result), true, result.acceptance_reason);
  assert.equal(result.runner_adapter, "reference-oracle");
  assert.equal(result.executed_count, 200);
  assert.equal(result.execution_status, "ran");
  assert.equal(Object.hasOwn(result, "non_run"), false);
});

test("P-4.3 a counterexample line with its file written carries the file's bytes", (t) => {
  const repo = oracleRepo(t);
  const check = runnerCheck(repo);
  const c3 = `${CORPUS}c3.json`;
  const text = '{"qty":7}\n';
  put(repo, c3, text);
  assert.equal(Buffer.byteLength(text), 10);
  const start = oracleSnapshot(check, repo);
  const result = judgeRow(repo, check, { start, exit: 1, log: `REFERENCE AC-4: COUNTEREXAMPLE ${c3}\n` });
  assert.equal(checkPassed(result), false);
  assert.deepEqual(result.oracle.counterexample_files, [{ path: c3, sha256: sha256(text), text }]);
});

test("P-4.3 a check without oracle has no oracle key and the same fields as before", (t) => {
  const repo = oracleRepo(t);
  const plain = { ac: "AC-1", cmd: "node --test x.test.mjs", check_kind: "behavioral_test" };
  const output = "ℹ tests 3\nℹ pass 3\nℹ fail 0\n";
  const without = checkResult(plain, { exit: 0, timed_out: false, log: null }, { cwd: repo, output });
  const withStart = checkResult(plain, { exit: 0, timed_out: false, log: null }, { cwd: repo, output, oracle_start: { files: [] } });
  assert.equal(Object.hasOwn(without, "oracle"), false);
  assert.deepEqual(withStart, without);
  assert.equal(without.runner_adapter, "node-tap");
});

test("a row's oracle role comes from its own oracle facts: ordinary rows on the oracle command neither mask, replace nor block oracle evidence", () => {
  const def = oracleDef({ dependency_set: [PROD] });
  const ordinary = { cmd: CMD, exit: 0 };
  const beside = statusOf(def, [mergeAt(HEAD, [ordinary, { ac: "AC-1", cmd: CMD, exit: 0 }, { ac: "AC-4", cmd: CMD, exit: 0, oracle: facts() }])]);
  assert.equal(beside.status, "satisfied", beside.reason);
  assert.equal(beside.evidence_method, "property_tested");

  const rerun = statusOf(def, [
    mergeAt("h1", [{ ac: "AC-4", cmd: CMD, exit: 0, oracle: facts({ head: "h1" }) }], 1),
    { wave: 2, head_sha: HEAD, final: true, changed_paths: ["README.md"], rows: [ordinary] },
  ]);
  assert.equal(rerun.status, "stale");
  assert.equal(rerun.head_rule, HEAD_RULE);
  assert.equal(Object.hasOwn(rerun, "evidence_method"), false);

  const failedOrdinary = statusOf(def, [mergeAt(HEAD, [{ cmd: CMD, exit: 1 }, { ac: "AC-4", cmd: CMD, exit: 0, oracle: facts() }])]);
  assert.equal(failedOrdinary.status, "satisfied", failedOrdinary.reason);
});

test("every check command of the oracle AC named in oracles is judged by the oracle rules even before any of its rows names the AC", () => {
  const second = "node test/boundary.check.mjs";
  const out = obligationStatuses({
    obligations: [oracleDef({ checker: [CMD, second] })],
    merges: [mergeAt(HEAD, [{ ac: "AC-4", cmd: CMD, exit: 0, oracle: facts() }, { cmd: second, exit: 0 }])],
    currentHead: HEAD,
    oracles: { "AC-4": { frozen: true, digest: DIGEST, cmd: CMD, cmds: [CMD, second] } },
  })[0];
  assert.equal(out.status, "blocked");
  assert.equal(out.reason, "reference oracle AC-4: check row has no oracle facts");
});
