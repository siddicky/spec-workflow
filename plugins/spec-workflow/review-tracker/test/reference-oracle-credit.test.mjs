import assert from "node:assert/strict";
import fs from "node:fs";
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

function oraclePlan() {
  return contractPlanText({
    steps: [
      { n: 2, files: [REF, HARNESS_PATH] },
      { n: 3, files: [PROD], depends: [2] },
      { n: 4, files: ["src/other.mjs"], depends: [2] },
    ],
    acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd: CMD }],
    pins: ["P-4.1 [AC-4.E1] price agrees with the reference on every generated order"],
    extra: ["## Reference oracles", "", ORACLE_BULLET, ""].join("\n"),
  });
}

let seq = 0;
async function build(label, { cap = 10 } = {}) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", {
    stateDir,
    files: { [`${CORPUS}c1.json`]: '{"n": 3, "qty": 2}\n', [`${CORPUS}c2.json`]: '{"n": 30, "qty": 1}\n' },
  });
  const planFile = path.join(dir, "oracle.plan.md");
  write(planFile, oraclePlan());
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

async function landReferenceStep(run, numRuns = 200) {
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it = await iterate(run, "T-2", referenceStep(numRuns));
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
