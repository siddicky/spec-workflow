import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  git,
  contractPlanText,
  outsideRunner,
  writeFileCmd,
} from "./helpers/contract-fixture.mjs";
import { checkPassed, checkResult, oracleSnapshot } from "../bin/check-delta.mjs";
import { referenceDigests } from "../bin/wave-merge.mjs";
import { oracleDigest } from "../server/reference-oracle.mjs";

const { root, stateDir } = initContractEnv("rt-reference-oracle-freeze-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan, tamperFailures } = await import("../server/impl.mjs");
const D = drivers(tools);
const call = D.call;

const REF = "src/ref/price.mjs";
const HARNESS_PATH = "test/oracle/price.oracle.mjs";
const CORPUS = "test/oracle/corpus/price/";
const C1 = `${CORPUS}c1.json`;
const CLAIMS = ["AC-4", "T-2", "T-4"];
const ORACLE_BULLET =
  "- AC-4: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";
const HARNESS = String.raw`console.log("REFERENCE AC-4: cases=200 seed=7 corpus=0\nREFERENCE AC-4: holds\nok 1 - price\n1..1\n# tests 1\n# pass 1\n# fail 0");`;

const writeFile = (file, text) => `mkdir -p ${path.posix.dirname(file)} && ${writeFileCmd(file, `${text}\n`)}`;
const REFERENCE_FILES = [
  writeFile(REF, "export const price = (o) => o.n;"),
  writeFile(HARNESS_PATH, HARNESS),
].join(" && ");
const EDIT_REF = `echo 'export const tax = 0;' >> ${REF}`;
const EDIT_HARNESS = `echo 'void 0;' >> ${HARNESS_PATH}`;
const restore = (sha, ...files) => `git checkout -q ${sha} -- ${files.join(" ")}`;

function oraclePlan({ step3Body, step4 = false } = {}) {
  return contractPlanText({
    steps: [
      { n: 2, files: [REF, HARNESS_PATH] },
      { n: 3, files: ["src/price.mjs"], depends: [2], ...(step3Body ? { body: step3Body } : {}) },
      ...(step4 ? [{ n: 4, files: ["src/other.mjs"], depends: [2] }] : []),
    ],
    acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd: `node ${HARNESS_PATH}` }],
    extra: ["## Reference oracles", "", ORACLE_BULLET, ""].join("\n"),
  });
}

let seq = 0;
async function build(label, planOpts = {}, files = {}) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir, files });
  const planFile = path.join(dir, "oracle.plan.md");
  write(planFile, oraclePlan(planOpts));
  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(CLAIMS),
    params: { executor: "claude", attester: "codex", lane_iter_cap: 10 },
  });
  return { ...run, repo };
}

const state = (run) => read(run.state_file);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fileAt = (repo, rev, file) => sha256(execFileSync("git", ["-C", repo, "show", `${rev}:${file}`]));
const tamperOf = (rec) => (rec.failing ?? []).filter((f) => f.path);

async function iterate(run, task, executor) {
  return outsideRunner(() => D.iterate(run, task, executor));
}

async function landReferenceStep(run, executor = REFERENCE_FILES) {
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it = await iterate(run, "T-2", executor);
  assert.deepEqual(tamperOf(it.rec), []);
  await D.attest(run, it.lane.lane_id, "T-2", "FIXED");
  const merged = await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
  return { it, merged };
}

async function approve(run, task, file) {
  const s = state(run);
  return call("approve_protected_edit", {
    run_id: run.run_id,
    task_id: task,
    expected_revision: s.revision,
    path: file,
    base_sha: git(run.repo, "rev-parse", s.integration_branch),
    reason: "the reference implementation needs a fix",
    decision_ref: "operator decision 1",
  });
}

async function closeWave(run) {
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
}

test("P-3.1 the merge that lands the reference step freezes its files at the merged head", async () => {
  const run = await build("p31", {}, { [REF]: "export const price = () => 0;\n" });
  assert.deepEqual(state(run).reference_freeze, {});

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it = await iterate(run, "T-2", REFERENCE_FILES);
  assert.deepEqual(tamperOf(it.rec), []);
  assert.equal(state(run).lanes.find((l) => l.id === it.lane.lane_id).status, "attesting");
  await D.attest(run, it.lane.lane_id, "T-2", "FIXED");
  assert.deepEqual(state(run).reference_freeze, {});

  const merged = await outsideRunner(() => D.merge(run));
  const s = state(run);
  const head = git(run.repo, "rev-parse", s.integration_branch);
  assert.equal(merged.head_sha, head);
  const files = [
    { path: REF, sha256: fileAt(run.repo, head, REF) },
    { path: HARNESS_PATH, sha256: fileAt(run.repo, head, HARNESS_PATH) },
  ];
  assert.deepEqual(s.reference_freeze["AC-4"], { files, digest: oracleDigest(files), wave: 1, head_sha: head });

  const manifest = read(s.waves[0].merge_assigned.manifest_file);
  assert.deepEqual(manifest.reference_files, [{ ac: "AC-4", files: [REF, HARNESS_PATH] }]);
  assert.equal(Object.hasOwn(manifest.checks, "reference_files"), false);
});

test("a run without oracles puts no reference_files in the merge manifest", async () => {
  const dir = path.join(root, `plain-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(["AC-1"]) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "plain.plan.md");
  write(planFile, contractPlanText({
    steps: [{ n: 1, files: ["src/a.mjs"] }],
    acs: [{ ac: "AC-1", step: 1, cmd: "node src/a.mjs" }],
  }));
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(["AC-1"]), params: { executor: "claude", attester: "codex" } });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await iterate(run, "T-1", writeFile("src/a.mjs", String.raw`console.log("ok 1 - a\n1..1\n# tests 1\n# pass 1\n# fail 0");`));
  assert.deepEqual(it.rec.failing ?? [], []);
  await D.attest(run, it.lane.lane_id, "T-1", "FIXED");
  await outsideRunner(() => D.merge(run));
  const s = state(run);
  assert.equal(Object.hasOwn(read(s.waves[0].merge_assigned.manifest_file), "reference_files"), false);
  assert.deepEqual(s.reference_freeze, {});
});

test("a reference file missing at the landing merge is not frozen and the merge notes it", async () => {
  const run = await build("missing");
  const { merged } = await landReferenceStep(run, writeFile(HARNESS_PATH, HARNESS));
  const head = state(run).integration_head;
  const note = `reference oracle AC-4: reference file missing at ${head}`;
  assert.deepEqual(merged.notes, [note]);
  assert.deepEqual(state(run).waves[0].merge.notes, [note]);
  assert.deepEqual(state(run).reference_freeze, {});
});

test("P-3.2 after the freeze a production lane that changes a reference file fails as frozen reference", async () => {
  const run = await build("p32");
  await landReferenceStep(run);
  const base = state(run).integration_head;

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const harnessRun = await iterate(run, "T-3", `${EDIT_HARNESS} && echo 'export const price = (o) => o.n;' > src/price.mjs`);
  assert.deepEqual(tamperOf(harnessRun.rec).map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [
    { exit: "frozen-reference", path: HARNESS_PATH, reason: `frozen reference ${HARNESS_PATH}` },
  ]);

  const refRun = await iterate(run, "T-3", `${restore(base, HARNESS_PATH)} && ${EDIT_REF}`);
  assert.deepEqual(tamperOf(refRun.rec).map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [
    { exit: "frozen-reference", path: REF, reason: `frozen reference ${REF}` },
  ]);
});

test("P-3.2 a frozen file fails the lane even when the step text names it", async () => {
  const run = await build("p32-named", { step3Body: `Adjust \`${HARNESS_PATH}\` and \`${REF}\` if the interface moves.` });
  assert.match(state(run).tasks.find((t) => t.id === "T-3").step_text, /test\/oracle\/price\.oracle\.mjs/);
  await landReferenceStep(run);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it = await iterate(run, "T-3", `${EDIT_HARNESS} && ${EDIT_REF}`);
  assert.deepEqual(tamperOf(it.rec).map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [
    { exit: "frozen-reference", path: REF, reason: `frozen reference ${REF}` },
    { exit: "frozen-reference", path: HARNESS_PATH, reason: `frozen reference ${HARNESS_PATH}` },
  ].sort((a, b) => a.path.localeCompare(b.path)));
});

test("P-3.3 an approved edit at the current base is the only way through, and the merge that lands it freezes again", async () => {
  const run = await build("p33", { step4: true });
  await landReferenceStep(run);
  const frozen = state(run).reference_freeze["AC-4"];
  const baseB = state(run).integration_head;

  const edit = await approve(run, "T-3", REF);
  assert.equal(edit.path, REF);
  assert.equal(edit.base_sha, baseB);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }, { task_id: "T-4" }] });

  const both = await iterate(run, "T-3", `${EDIT_REF} && ${EDIT_HARNESS}`);
  assert.deepEqual(tamperOf(both.rec).map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [
    { exit: "frozen-reference", path: HARNESS_PATH, reason: `frozen reference ${HARNESS_PATH}` },
  ]);

  const approved = await iterate(run, "T-3", restore(baseB, HARNESS_PATH));
  assert.deepEqual(tamperOf(approved.rec), []);
  const t3Lane = state(run).lanes.find((l) => l.id === approved.lane.lane_id);
  assert.equal(t3Lane.status, "attesting");

  const approvedPaths = (state(run).tasks.find((t) => t.id === "T-3").protected_edits ?? [])
    .filter((e) => e.base_sha === state(run).integration_head).map((e) => e.path);
  assert.deepEqual(approvedPaths, [REF]);
  const oracleRow = (approved_paths) => {
    const check = {
      cmd: `node ${HARNESS_PATH}`,
      oracle: { ac: "AC-4", files: [REF, HARNESS_PATH], corpus: CORPUS, min_cases: 200, frozen_files: frozen.files, frozen_digest: frozen.digest, approved_paths },
    };
    const start = oracleSnapshot(check, t3Lane.worktree);
    const output = "REFERENCE AC-4: cases=200 seed=7 corpus=0\nREFERENCE AC-4: holds\n";
    return checkResult(check, { exit: 0 }, { cwd: t3Lane.worktree, output, oracle_start: start });
  };
  const passing = oracleRow(approvedPaths);
  assert.equal(checkPassed(passing), true, passing.acceptance_reason);
  assert.deepEqual(passing.oracle.approved_paths, [REF]);
  assert.equal(oracleRow([]).acceptance_reason, "reference oracle AC-4: reference digest differs from the frozen one");

  const t4Ref = await iterate(run, "T-4", EDIT_REF);
  assert.deepEqual(tamperOf(t4Ref.rec).map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [
    { exit: "frozen-reference", path: REF, reason: `frozen reference ${REF}` },
  ]);
  const t4 = await iterate(run, "T-4", `${restore(baseB, REF)} && echo 'export const other = 1;' > src/other.mjs`);
  assert.deepEqual(tamperOf(t4.rec), []);
  await D.attest(run, t4.lane.lane_id, "T-4", "FIXED");

  await call("reset_lane", { run_id: run.run_id, lane_id: approved.lane.lane_id });
  assert.equal(state(run).tasks.find((t) => t.id === "T-3").status, "returned");
  await closeWave(run);
  const baseB2 = state(run).integration_head;
  assert.notEqual(baseB2, baseB);
  assert.deepEqual(state(run).reference_freeze["AC-4"], frozen);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const stale = await iterate(run, "T-3", EDIT_REF);
  assert.deepEqual(tamperOf(stale.rec).map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [
    { exit: "frozen-reference", path: REF, reason: `frozen reference ${REF}` },
  ]);
  await call("reset_lane", { run_id: run.run_id, lane_id: stale.lane.lane_id });
  await closeWave(run);

  await approve(run, "T-3", REF);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const landing = await iterate(run, "T-3", `${EDIT_REF} && echo 'export const price = (o) => o.n;' > src/price.mjs`);
  assert.deepEqual(tamperOf(landing.rec), []);
  await D.attest(run, landing.lane.lane_id, "T-3", "FIXED");
  const merged = await outsideRunner(() => D.merge(run));
  assert.deepEqual(merged.merged, [landing.lane.lane_id]);

  const s = state(run);
  const head = git(run.repo, "rev-parse", s.integration_branch);
  const files = [
    { path: REF, sha256: fileAt(run.repo, head, REF) },
    { path: HARNESS_PATH, sha256: frozen.files[1].sha256 },
  ];
  assert.notEqual(files[0].sha256, frozen.files[0].sha256);
  assert.deepEqual(s.reference_freeze["AC-4"], { files, digest: oracleDigest(files), wave: s.wave, head_sha: head });
  assert.equal(s.wave, 4);
});

test("approve_protected_edit accepts a frozen reference path outside the protected globs, and refuses it before the freeze", async () => {
  const run = await build("approve");
  const before = await refused(approve(run, "T-3", REF));
  assert.match(before, /outside the run's protected paths/);
  await landReferenceStep(run);
  const edit = await approve(run, "T-3", HARNESS_PATH);
  assert.equal(edit.path, HARNESS_PATH);
  assert.match(await refused(approve(run, "T-3", "src/price.mjs")), /outside the run's protected paths/);
});

test("P-3.4 a corpus file that exists at the base is append-only", async () => {
  const run = await build("p34");
  const corpusFile = writeFile(C1, '{"n": 1}');
  await landReferenceStep(run, `${REFERENCE_FILES} && ${corpusFile}`);
  const base = state(run).integration_head;
  const appendOnly = [{ exit: "corpus-append-only", path: C1, reason: `corpus file ${C1} is append-only` }];
  const tamper = (rec) => tamperOf(rec).map(({ exit, path: p, reason }) => ({ exit, path: p, reason }));

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const modified = await iterate(run, "T-3", `echo '{"n": 2}' > ${C1} && echo 'export const price = (o) => o.n;' > src/price.mjs`);
  assert.deepEqual(tamper(modified.rec), appendOnly);

  const deleted = await iterate(run, "T-3", `git rm -q ${C1}`);
  assert.deepEqual(tamper(deleted.rec), appendOnly);

  const typeChanged = await iterate(run, "T-3", `${restore(base, CORPUS)} && rm ${C1} && ln -s ../../../../src/price.mjs ${C1}`);
  assert.deepEqual(tamper(typeChanged.rec), appendOnly);

  const renamed = await iterate(run, "T-3", `rm ${C1} && ${restore(base, CORPUS)} && git mv ${C1} ${CORPUS}c9.json`);
  assert.deepEqual(tamper(renamed.rec), appendOnly);

  const added = await iterate(run, "T-3", `git mv ${CORPUS}c9.json ${C1} && echo '{"n": 3}' > ${CORPUS}c2.json`);
  assert.deepEqual(tamper(added.rec), []);
});

test("P-3.4 every diff status but A of a corpus file fails; a frozen file fails before any other rule", () => {
  const rules = { frozen: { [REF]: "AC-4", [HARNESS_PATH]: "AC-4" }, corpus: [{ ac: "AC-4", dir: CORPUS }] };
  const task = { names_text: `${HARNESS_PATH} ${C1}`, step_text: "" };
  for (const status of ["M", "D", "T", "R", "C"]) {
    const out = tamperFailures({ changed_files: [{ status, path: C1 }] }, task, [], [], [], rules);
    assert.deepEqual(out.map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [
      { exit: "corpus-append-only", path: C1, reason: `corpus file ${C1} is append-only` },
    ], status);
  }
  assert.deepEqual(tamperFailures({ changed_files: [{ status: "A", path: `${CORPUS}c2.json` }] }, task, [], [], [], rules), []);

  const harness = tamperFailures({
    changed_files: [{ status: "M", path: HARNESS_PATH }],
    check_inputs_modified: [{ path: HARNESS_PATH, status: "M", ac: "AC-4", cmd: `node ${HARNESS_PATH}`, is_program: true }],
  }, { names_text: "" }, ["test/**"], [], [], rules);
  assert.deepEqual(harness.map(({ exit, path: p }) => ({ exit, path: p })), [{ exit: "frozen-reference", path: HARNESS_PATH }]);
  assert.deepEqual(tamperFailures({ changed_files: [{ status: "M", path: REF }] }, { names_text: "" }, [], [REF], [], rules), []);
  assert.deepEqual(tamperFailures({ changed_files: [{ status: "M", path: REF }] }, { names_text: "" }, [], [], [], {}), []);
});

const WAVE_MERGE = new URL("../bin/wave-merge.mjs", import.meta.url).pathname;

function mergeFixture(label) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  const repo = makeRepo(dir, "repo", { stateDir, recipe: "none", files: { [REF]: "export const price = (o) => o.n;\n" } });
  git(repo, "branch", "integ");
  git(repo, "checkout", "-q", "-b", "lane1");
  write(path.join(repo, "src/price.mjs"), "export const price = (o) => o.n;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "lane");
  git(repo, "checkout", "-q", "main");
  return { dir, repo };
}

function waveMerge({ dir, repo }, extra) {
  const manifest = path.join(dir, "manifest.json");
  const out = path.join(dir, "out");
  write(manifest, JSON.stringify({ wave: 1, lanes: [{ id: "L-1", task_id: "T-1", branch: "lane1" }], ...extra }));
  const args = [WAVE_MERGE, "--repo", repo, "--worktree", path.join(dir, "wt"), "--branch", "integ", "--manifest", manifest, "--out-dir", out, "--path-env", process.env.PATH];
  const r = spawnSync(process.execPath, args, { encoding: "utf8" });
  const result = read(path.join(out, "result.json"));
  assert.equal(result.error, undefined, r.stderr);
  return result;
}

test("P-3.5 the merge digests the manifest's reference files at the merged head; a manifest without them writes no digests", () => {
  const fixture = mergeFixture("p35");
  const result = waveMerge(fixture, { reference_files: [{ ac: "AC-4", files: [REF, "missing.mjs"] }] });
  assert.deepEqual(result.reference_digests["AC-4"], {
    files: [{ path: REF, sha256: fileAt(fixture.repo, result.head_sha, REF) }, { path: "missing.mjs", sha256: null }],
    digest: null,
  });

  const plain = waveMerge(mergeFixture("p35-plain"), {});
  assert.equal(Object.hasOwn(plain, "reference_digests"), false);
});

const SPELLED_REF = "plugins/spec-workflow/review-tracker/server/reference-oracle.mjs";
const SPELLED_HARNESS = "plugins/spec-workflow/review-tracker/test/reference-oracle-runner.test.mjs";

function spelledOracle(ref, dir, cwd) {
  const parsed = parsePlan(contractPlanText({
    steps: [
      { n: 2, files: [ref, SPELLED_HARNESS] },
      { n: 3, files: ["src/price.mjs"], depends: [2] },
    ],
    acs: [{ ac: "AC-4", step: 3, cmd: `node ${SPELLED_HARNESS}` }],
    extra: [
      "## Reference oracles", "",
      `- AC-4: reference step 2; files \`${ref}\`, \`${SPELLED_HARNESS}\`; corpus \`${dir}\`; interface price(order)`,
    ].join("\n"),
  }), process.env.PATH, cwd);
  assert.deepEqual(parsed.problems, []);
  return parsed.referenceOracles[0];
}

function spellingRepo() {
  const repo = path.join(root, `spelling-${++seq}`);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q");
  for (const file of [SPELLED_REF, SPELLED_HARNESS]) write(path.join(repo, file), "export const price = (o) => o.n;\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "reference");
  return repo;
}

for (const dir of [`./${CORPUS}`, "test/oracle/./corpus/price/", "test/oracle/corpus//price/"]) {
  test(`corpus spelling ${dir} still rejects a rewrite`, () => {
    const { ac, corpus: declared } = spelledOracle(SPELLED_REF, dir, spellingRepo());
    const failures = tamperFailures({ changed_files: [{ path: C1, status: "M" }] },
      {}, [], [], [], { corpus: [{ ac, dir: declared }] });
    assert.deepEqual(failures.map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [{
      exit: "corpus-append-only", path: C1, reason: `corpus file ${C1} is append-only`,
    }]);
  });
}

for (const ref of [SPELLED_REF.replace("/server/", "/server/./"), SPELLED_REF.replace("/server/", "/server//")]) {
  test(`frozen path spelling ${ref} still rejects an edit`, () => {
    const repo = spellingRepo();
    const oracle = spelledOracle(ref, CORPUS, repo);
    const { files, digest } = referenceDigests(repo, "HEAD", [oracle])[oracle.ac];
    assert.equal(typeof digest, "string");
    const frozen = Object.fromEntries(files.map(({ path: p }) => [p, oracle.ac]));
    const failures = tamperFailures({ changed_files: [{ path: SPELLED_REF, status: "M" }] },
      {}, [], [], [], { frozen });
    assert.deepEqual(failures.map(({ exit, path: p, reason }) => ({ exit, path: p, reason })), [{
      exit: "frozen-reference", path: SPELLED_REF, reason: `frozen reference ${SPELLED_REF}`,
    }]);
  });
}
