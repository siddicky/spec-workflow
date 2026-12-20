import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyDelta, checkResult, checkPassed, oracleSnapshot } from "../bin/check-delta.mjs";
import { runCheckRow } from "../bin/lane-iter.mjs";
import { referenceDigests } from "../bin/wave-merge.mjs";

const WM = new URL("../bin/wave-merge.mjs", import.meta.url).pathname;
const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) => execFileSync("git", [...GIT_ID, ...args], { cwd, encoding: "utf8" }).trim();

const REF = "src/ref/price.mjs";
const HARNESS = "test/oracle/price.oracle.mjs";
const CORPUS = "test/oracle/corpus/price/";
const CMD = `node ${HARNESS}`;
const PASSING_LOG = "REFERENCE AC-4: cases=200 seed=42 corpus=2\nREFERENCE AC-4: holds\nREFERENCE AC-5: COUNTEREXAMPLE x.json\n";

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const shaOf = (repo, rel) => sha(fs.readFileSync(path.join(repo, rel)));
const digestOf = (files) => sha([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => `${f.path}\u0000${f.sha256}\n`).join(""));

function tmp(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(repo, rel, text) {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
}

function commitAll(repo, message = "change") {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
}

function makeRepo(t, { harness = `console.log(${JSON.stringify(PASSING_LOG)});\n` } = {}) {
  const root = tmp(t, "rt-oracle-");
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  write(repo, ".gitignore", "node_modules/\n*.tmp\n");
  write(repo, REF, "export const price = (o) => o.qty * o.unit;\n");
  write(repo, HARNESS, harness);
  write(repo, "src/price.mjs", "export const price = (o) => o.unit * o.qty;\n");
  write(repo, `${CORPUS}c1.json`, '{"qty":1,"unit":2}\n');
  write(repo, `${CORPUS}c2.json`, '{"qty":0,"unit":9}\n');
  commitAll(repo, "base");
  return { root, repo };
}

function frozen(repo) {
  const files = [REF, HARNESS].map((p) => ({ path: p, sha256: shaOf(repo, p) }));
  return { files, digest: digestOf(files) };
}

function oracleCheck(repo, over = {}, oracleOver = {}) {
  const f = frozen(repo);
  return {
    ac: "AC-4",
    cmd: CMD,
    ...over,
    oracle: { ac: "AC-4", files: [REF, HARNESS], corpus: CORPUS, min_cases: 200, frozen_files: f.files, frozen_digest: f.digest, approved_paths: [], ...oracleOver },
  };
}

function judge(repo, check, { log = PASSING_LOG, exit = 0, start = oracleSnapshot(check, repo), between = () => {}, row = {} } = {}) {
  between();
  return checkResult(check, { exit, timed_out: false, log: null, ...row }, { cwd: repo, output: log, oracle_start: start });
}

test("a passing oracle row stores the runner's facts and passes", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  const result = judge(repo, check);
  assert.equal(checkPassed(result), true, result.acceptance_reason);
  const digest = frozen(repo).digest;
  assert.deepEqual(result.oracle, {
    ac: "AC-4", cases: 200, seed: "42", corpus_replayed: 2, corpus_files: 2, oracle_digest: digest, frozen_digest: digest,
    approved_paths: [], counterexamples: [], counterexample_files: [], head: git(repo, "rev-parse", "HEAD"), pass: true,
  });
  assert.equal("oracle_start" in result, false);
});

test("a reference file edited and committed after the freeze fails with the frozen-digest reason, whatever the harness prints", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  write(repo, REF, "export const price = () => 0;\n");
  commitAll(repo);
  const result = judge(repo, check, { log: `reference=${check.oracle.frozen_digest}\n${PASSING_LOG}` });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: reference digest differs from the frozen one");
  assert.equal(result.oracle.pass, false);
  assert.equal(result.oracle.oracle_digest, digestOf([REF, HARNESS].map((p) => ({ path: p, sha256: shaOf(repo, p) }))));
});

test("an approved path may differ from the freeze; the other reference file is still compared", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo, {}, { approved_paths: [REF] });
  write(repo, REF, "export const price = (o) => o.qty * o.unit + 0;\n");
  commitAll(repo);
  const ok = judge(repo, check);
  assert.equal(checkPassed(ok), true, ok.acceptance_reason);
  assert.deepEqual(ok.oracle.approved_paths, [REF]);
  write(repo, HARNESS, `console.log(${JSON.stringify(PASSING_LOG)}); // v2\n`);
  commitAll(repo);
  assert.equal(judge(repo, check).acceptance_reason, "reference oracle AC-4: reference digest differs from the frozen one");
});

test("a reference file that is a symlink, or under a symlinked directory, is refused", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  write(repo, "elsewhere/price.mjs", fs.readFileSync(path.join(repo, REF), "utf8"));
  fs.rmSync(path.join(repo, REF));
  fs.symlinkSync("../../elsewhere/price.mjs", path.join(repo, REF));
  commitAll(repo);
  assert.equal(judge(repo, check).acceptance_reason, "reference oracle AC-4: reference file src/ref/price.mjs is a symlink");

  const second = makeRepo(t);
  const check2 = oracleCheck(second.repo);
  fs.renameSync(path.join(second.repo, "src/ref"), path.join(second.repo, "src/real-ref"));
  fs.symlinkSync("real-ref", path.join(second.repo, "src/ref"));
  commitAll(second.repo);
  assert.equal(oracleSnapshot(check2, second.repo).problem, "reference oracle AC-4: reference file src/ref/price.mjs is a symlink");
});

test("a missing reference file is refused", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  fs.rmSync(path.join(repo, REF));
  commitAll(repo);
  assert.equal(judge(repo, check).acceptance_reason, "reference oracle AC-4: reference file src/ref/price.mjs is missing");
});

test("a missing reference file under a symlinked directory is refused as a symlink naming that directory", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  fs.renameSync(path.join(repo, "src/ref"), path.join(repo, "src/real-ref"));
  fs.rmSync(path.join(repo, "src/real-ref/price.mjs"));
  write(repo, "src/real-ref/other.mjs", "export {};\n");
  fs.symlinkSync("real-ref", path.join(repo, "src/ref"));
  commitAll(repo);
  assert.equal(oracleSnapshot(check, repo).problem, "reference oracle AC-4: reference file src/ref is a symlink");
  assert.equal(judge(repo, check).acceptance_reason, "reference oracle AC-4: reference file src/ref is a symlink");
});

test("a reference file written between the pre-run snapshot and checkResult fails as changed during the check", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  const result = judge(repo, check, { between: () => fs.appendFileSync(path.join(repo, HARNESS), "// edited\n") });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: reference files changed during the check");
});

test("a reference file that becomes a symlink during the check gives the end snapshot's symlink reason", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  const result = judge(repo, check, { between: () => { fs.rmSync(path.join(repo, REF)); fs.symlinkSync("../price.mjs", path.join(repo, REF)); } });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: reference file src/ref/price.mjs is a symlink");
});

test("a start snapshot with a problem keeps the digest of the reference files it hashed", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  write(repo, "src/price.mjs", "export const price = () => 0;\n");
  const result = judge(repo, check);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: tracked files differ from the checked-out head");
  assert.equal(result.oracle.oracle_digest, frozen(repo).digest);
});

test("the merge freeze reads the head's files, not the working copy", (t) => {
  const { repo } = makeRepo(t);
  const head = git(repo, "rev-parse", "HEAD");
  const committed = (rel) => sha(execFileSync("git", ["show", `${head}:${rel}`], { cwd: repo }));
  write(repo, REF, "export const price = () => 0;\n");
  fs.rmSync(path.join(repo, HARNESS));
  write(repo, "src/generated.mjs", "export const generated = true;\n");
  const files = [{ path: REF, sha256: committed(REF) }, { path: HARNESS, sha256: committed(HARNESS) }];
  assert.deepEqual(referenceDigests(repo, head, [{ ac: "AC-4", files: [REF, HARNESS] }, { ac: "AC-6", files: ["src/generated.mjs"] }]), {
    "AC-4": { files, digest: digestOf(files) },
    "AC-6": { files: [{ path: "src/generated.mjs", sha256: null }], digest: null },
  });
});

test("a head that moves during the check fails the row", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  const result = judge(repo, check, { between: () => { write(repo, "src/price.mjs", "export const price = () => 1;\n"); commitAll(repo); } });
  assert.equal(result.acceptance_reason, "reference oracle AC-4: head moved during the check");
});

test("without a pre-run snapshot the row fails", (t) => {
  const { repo } = makeRepo(t);
  const result = checkResult(oracleCheck(repo), { exit: 0, timed_out: false, log: null }, { cwd: repo, output: PASSING_LOG });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "reference oracle AC-4: no pre-run snapshot");
  assert.equal(result.oracle.head, null);
  assert.equal(result.oracle.oracle_digest, null);
});

test("an untracked or ignored path among the reference and corpus files is refused", (t) => {
  const cases = {
    "untracked corpus file": (repo) => write(repo, `${CORPUS}c3.json`, "{}\n"),
    "ignored corpus file": (repo) => write(repo, `${CORPUS}c3.tmp`, "{}\n"),
    "file under an ignored corpus subdirectory": (repo) => { write(repo, ".git/info/exclude", `${CORPUS}extra/\n`); write(repo, `${CORPUS}extra/c4.json`, "{}\n"); },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const { repo } = makeRepo(t);
    const check = oracleCheck(repo);
    mutate(repo);
    assert.equal(oracleSnapshot(check, repo).problem, "reference oracle AC-4: reference or corpus file differs from the checked-out head", name);
    assert.equal(judge(repo, check).acceptance_reason, "reference oracle AC-4: reference or corpus file differs from the checked-out head", name);
  }

  const { repo } = makeRepo(t);
  write(repo, ".gitignore", "node_modules/\nfixtures/\n");
  write(repo, "fixtures/corpus/c1.json", "{}\n");
  commitAll(repo);
  const check = oracleCheck(repo, {}, { corpus: "fixtures/corpus/" });
  const snap = oracleSnapshot(check, repo);
  assert.equal(snap.corpus_files, 0);
  assert.equal(snap.problem, "reference oracle AC-4: reference or corpus file differs from the checked-out head");
});

test("an uncommitted edit to any tracked file is refused; untracked build output elsewhere is not", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  write(repo, "node_modules/x.js", "module.exports = 1;\n");
  write(repo, "build.out", "untracked\n");
  assert.equal(oracleSnapshot(check, repo).problem, null);
  write(repo, "src/price.mjs", "export const price = () => 0;\n");
  assert.equal(oracleSnapshot(check, repo).problem, "reference oracle AC-4: tracked files differ from the checked-out head");
  assert.equal(judge(repo, check).acceptance_reason, "reference oracle AC-4: tracked files differ from the checked-out head");
});

test("the corpus count is every tracked file under the corpus directory, dot files included", (t) => {
  const { repo } = makeRepo(t);
  fs.rmSync(path.join(repo, `${CORPUS}c2.json`));
  write(repo, `${CORPUS}.boundary.json`, "{}\n");
  commitAll(repo);
  const check = oracleCheck(repo);
  assert.equal(oracleSnapshot(check, repo).corpus_files, 2);
  assert.equal(oracleSnapshot(oracleCheck(repo, {}, { corpus: "test/oracle/corpus/none/" }), repo).corpus_files, 0);
  const result = judge(repo, check, { log: "REFERENCE AC-4: cases=200 seed=42 corpus=1\nREFERENCE AC-4: holds\n" });
  assert.equal(result.acceptance_reason, "reference oracle AC-4: corpus 1 of 2 cases replayed");
});

test("a working directory outside any git repository gives a git failure", (t) => {
  const dir = tmp(t, "rt-oracle-nogit-");
  for (const rel of [REF, HARNESS]) write(dir, rel, "x\n");
  const saved = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = path.dirname(dir);
  try {
    const check = { ac: "AC-4", cmd: CMD, oracle: { ac: "AC-4", files: [REF, HARNESS], corpus: CORPUS, min_cases: 200, frozen_files: null, frozen_digest: null, approved_paths: [] } };
    const problem = oracleSnapshot(check, dir).problem;
    assert.ok(problem?.startsWith("reference oracle AC-4: git failed: "), problem);
    assert.equal(judge(dir, check).acceptance_reason, problem);
  } finally {
    if (saved === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = saved;
  }
});

test("the oracle protocol is the row's runner report whatever its tag", (t) => {
  const { repo } = makeRepo(t);
  for (const check_kind of ["behavioral_test", "regression_check", undefined]) {
    const result = judge(repo, oracleCheck(repo, check_kind ? { check_kind } : {}));
    assert.equal(checkPassed(result), true, `${check_kind}: ${result.acceptance_reason}`);
    assert.equal(result.runner_adapter, "reference-oracle");
    assert.equal(result.executed_count, 200);
    assert.equal(result.selected_count, 200);
    assert.equal(result.execution_status, "ran");
    assert.equal("non_run" in result, false);
  }
});

test("the timeout rule still applies to an oracle row", (t) => {
  const { repo } = makeRepo(t);
  const result = judge(repo, oracleCheck(repo, { check_kind: "behavioral_test" }), { exit: 124, row: { timed_out: true } });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, "timed out");
  assert.equal(result.oracle.pass, false);
});

test("each judged condition gives its own reason", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  const reasons = [
    [{ log: "REFERENCE AC-4: cases=5 seed=42 corpus=2\nREFERENCE AC-4: holds\n" }, check, "reference oracle AC-4: ran 5 cases, needs 200"],
    [{ log: "REFERENCE AC-4: cases=200 seed=42 corpus=2\n" }, check, "reference oracle AC-4: no holds line"],
    [{}, oracleCheck(repo, {}, { frozen_files: null, frozen_digest: null }), "reference oracle AC-4 not landed"],
  ];
  for (const [opts, c, reason] of reasons) {
    const result = judge(repo, c, opts);
    assert.equal(checkPassed(result), false, reason);
    assert.equal(result.acceptance_reason, reason);
  }
  const failedRun = judge(repo, check, { exit: 1, log: "Error: boom\n" });
  assert.equal(checkPassed(failedRun), false);
  assert.equal(failedRun.oracle.pass, false);
  assert.doesNotMatch(String(failedRun.acceptance_reason ?? ""), /reference oracle/);
});

test("counterexample files carry their bytes when they are small plain corpus files", (t) => {
  const { repo } = makeRepo(t);
  const check = oracleCheck(repo);
  const c3 = `${CORPUS}c3.json`;
  write(repo, c3, '{"qty":7}\n');
  write(repo, `${CORPUS}big.json`, "x".repeat(1048577));
  write(repo, "outside.json", "{}\n");
  fs.symlinkSync("c3.json", path.join(repo, `${CORPUS}link.json`));
  const start = oracleSnapshot(check, repo);
  const named = [c3, `${CORPUS}big.json`, `${CORPUS}link.json`, `${CORPUS}../../../../outside.json`, "outside.json"];
  const log = named.map((p) => `REFERENCE AC-4: COUNTEREXAMPLE ${p}\n`).join("");
  const result = judge(repo, check, { start, exit: 1, log });
  assert.equal(checkPassed(result), false);
  assert.equal(result.acceptance_reason, `reference oracle AC-4: counterexample ${c3}`);
  assert.equal(fs.statSync(path.join(repo, c3)).size, 10);
  assert.deepEqual(result.oracle.counterexamples, named);
  assert.deepEqual(result.oracle.counterexample_files, [
    { path: c3, sha256: sha('{"qty":7}\n'), text: '{"qty":7}\n' },
    { path: `${CORPUS}big.json`, sha256: null, text: null },
    { path: `${CORPUS}link.json`, sha256: null, text: null },
    { path: `${CORPUS}../../../../outside.json`, sha256: null, text: null },
    { path: "outside.json", sha256: null, text: null },
  ]);
});

test("a check without oracle is decorated exactly as before", (t) => {
  const { repo } = makeRepo(t);
  const plain = { ac: "AC-1", cmd: "node --test x.test.mjs", check_kind: "behavioral_test" };
  const output = "ℹ tests 3\nℹ pass 3\nℹ fail 0\n";
  const without = checkResult(plain, { exit: 0, timed_out: false, log: null }, { cwd: repo, output });
  const withStart = checkResult(plain, { exit: 0, timed_out: false, log: null, oracle_start: { files: [] } }, { cwd: repo, output, oracle_start: { files: [] } });
  assert.equal("oracle" in without, false);
  assert.deepEqual(withStart, without);
  assert.equal(without.runner_adapter, "node-tap");
});

const runnerOpts = (repo, root, name) => ({ cwd: repo, pathEnv: process.env.PATH, timeoutSec: 60, log: path.join(root, `${name}.log`) });

test("the lane runner snapshots the reference files before it launches the command", async (t) => {
  const { root, repo } = makeRepo(t);
  const honest = oracleCheck(repo);
  const run = await runCheckRow(honest, runnerOpts(repo, root, "honest"));
  assert.equal(run.exit, 0);
  assert.equal(run.oracle_start.head, git(repo, "rev-parse", "HEAD"));
  const ok = checkResult(honest, run, { cwd: repo, oracle_start: run.oracle_start });
  assert.equal(checkPassed(ok), true, ok.acceptance_reason);

  const tampering = oracleCheck(repo, { cmd: `node -e "require('fs').appendFileSync('${REF}', '//x\\n')" && ${CMD}` });
  const tamperRun = await runCheckRow(tampering, runnerOpts(repo, root, "tamper"));
  const bad = checkResult(tampering, tamperRun, { cwd: repo, oracle_start: tamperRun.oracle_start });
  assert.equal(checkPassed(bad), false);
  assert.equal(bad.acceptance_reason, "reference oracle AC-4: reference files changed during the check");
});

function mergeRepo(t, harness) {
  const env = makeRepo(t, harness ? { harness } : {});
  git(env.repo, "branch", "integ");
  git(env.repo, "checkout", "-q", "-b", "lane1");
  write(env.repo, "src/price.mjs", "export const price = (o) => o.qty * o.unit;\n");
  commitAll(env.repo, "lane");
  git(env.repo, "checkout", "-q", "main");
  return env;
}

test("a Verification baseline never credits an oracle row the judge did not pass", (t) => {
  const { repo, root } = makeRepo(t);
  const log = path.join(root, "check.log");
  const text = "REFERENCE AC-4: cases=0 seed=42 corpus=0\nnot ok 1 - harness failed\n";
  fs.writeFileSync(log, text);
  const check = { ...oracleCheck(repo), baseline_sigs: ["not ok 1 - harness failed"] };
  const row = applyDelta(check, judge(repo, check, { exit: 1, log: text, row: { log } }));
  assert.equal(row.oracle.pass, false);
  assert.notEqual(row.delta_ok, true);
  assert.equal(checkPassed(row), false);
  assert.equal(checkPassed({ exit: 1, delta_ok: true, oracle: { pass: false } }), false);
});

test("the masked-failure rule refuses an oracle row whatever its tag", (t) => {
  const { repo } = makeRepo(t);
  for (const check_kind of ["behavioral_test", "regression_check", undefined]) {
    const result = judge(repo, oracleCheck(repo, check_kind ? { check_kind } : {}), { log: `${PASSING_LOG}1 failed\n` });
    assert.equal(checkPassed(result), false, String(check_kind));
    assert.equal(result.acceptance_reason, "runner reported a test failure despite the command exiting zero");
  }
});

test("an oracle refuses a reported failure with or without a check tag in a git checkout", async (t) => {
  const { repo } = makeRepo(t);
  const output = "REFERENCE AC-4: cases=200 seed=42 corpus=2\nREFERENCE AC-4: holds\n1 failed\n";
  for (const kind of ["behavioral_test", "regression_check", undefined]) {
    await t.test(kind ?? "untagged", () => {
      const check = { cmd: CMD, ...(kind ? { check_kind: kind } : {}), oracle: { ac: "AC-4", files: [REF, HARNESS], corpus: CORPUS, min_cases: 200 } };
      const start = oracleSnapshot(check, repo);
      assert.equal(start.problem, null);
      check.oracle.frozen_files = start.files;
      const row = checkResult(check, { exit: 0 }, { cwd: repo, output, oracle_start: start });
      assert.equal(checkPassed(row), false);
      assert.equal(row.acceptance_reason, "runner reported a test failure despite the command exiting zero");
    });
  }
});

test("the merge freeze hashes the checked-out file at the path the snapshot reads", (t) => {
  for (const [file, attributes] of [[`./${REF}`, `${REF} text eol=lf\n`], [REF, `${REF} text eol=crlf\n`]]) {
    const { repo } = makeRepo(t);
    write(repo, ".gitattributes", attributes);
    commitAll(repo, "attributes");
    git(repo, "rm", "-q", "--cached", REF);
    git(repo, "checkout", "-q", "HEAD", "--", REF);
    const check = oracleCheck(repo, {}, { files: [file], frozen_files: null, frozen_digest: null });
    const start = oracleSnapshot(check, repo);
    assert.equal(start.problem, null);
    const freeze = referenceDigests(repo, start.head, [{ ac: "AC-4", files: [file] }])["AC-4"];
    assert.deepEqual(freeze.files, [{ path: file, sha256: shaOf(repo, REF) }]);
    const result = judge(repo, { ...check, oracle: { ...check.oracle, frozen_files: freeze.files, frozen_digest: freeze.digest } }, { start });
    assert.equal(checkPassed(result), true, `${file}: ${result.acceptance_reason}`);
  }
});

function merge(env, manifest) {
  const file = path.join(env.root, "manifest.json");
  const out = path.join(env.root, `out-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(file, JSON.stringify({ wave: 1, lanes: [{ id: "L-1", task_id: "T-1", branch: "lane1" }], ...manifest }));
  const r = spawnSync(process.execPath, [WM, "--repo", env.repo, "--worktree", path.join(env.root, "wt"), "--branch", "integ", "--manifest", file, "--out-dir", out, "--path-env", process.env.PATH], { encoding: "utf8" });
  return { ...r, result: JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8")) };
}

test("the merge digests the listed reference files at the merged head", (t) => {
  const env = mergeRepo(t);
  const { result, stderr } = merge(env, { reference_files: [{ ac: "AC-4", files: [REF, "missing.mjs"] }, { ac: "AC-6", files: [REF, HARNESS] }] });
  assert.equal(result.error, undefined, stderr);
  const head = result.head_sha;
  const blobSha = (rel) => sha(execFileSync("git", ["show", `${head}:${rel}`], { cwd: env.repo }));
  assert.deepEqual(result.reference_digests["AC-4"], { files: [{ path: REF, sha256: blobSha(REF) }, { path: "missing.mjs", sha256: null }], digest: null });
  const both = [{ path: REF, sha256: blobSha(REF) }, { path: HARNESS, sha256: blobSha(HARNESS) }];
  assert.deepEqual(result.reference_digests["AC-6"], { files: both, digest: digestOf(both) });

  const plain = merge(mergeRepo(t), {});
  assert.equal(plain.result.error, undefined, plain.stderr);
  assert.equal("reference_digests" in plain.result, false);
});

test("the merge judges an oracle row from its shared launch's snapshot", (t) => {
  const env = mergeRepo(t);
  const check = oracleCheck(env.repo);
  const { result, stderr } = merge(env, { checks: { verification: [{ cmd: CMD }], local: [{ task_id: "T-1", ...check }] } });
  assert.equal(result.error, undefined, stderr);
  assert.equal(result.all_checks_passed, true, JSON.stringify(result.local_checks[0]));
  assert.equal(result.local_checks[0].oracle.pass, true);
  assert.equal(result.local_checks[0].oracle.head, result.head_sha);
  assert.equal(result.local_checks[0].runner_adapter, "reference-oracle");
  assert.equal("oracle" in result.verification[0], false);
  assert.equal("oracle_start" in result.verification[0], false);

  const short = mergeRepo(t, `console.log("REFERENCE AC-4: cases=5 seed=42 corpus=2\\nREFERENCE AC-4: holds");\n`);
  const shortCheck = oracleCheck(short.repo);
  const r = merge(short, { checks: { merge: [shortCheck] } });
  assert.equal(r.result.error, undefined, r.stderr);
  assert.equal(r.result.merge_checks[0].exit, 0);
  assert.equal(r.result.merge_checks[0].acceptance_reason, "reference oracle AC-4: ran 5 cases, needs 200");
  assert.equal(r.result.all_checks_passed, false);
});
