import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { guidedRun } from "./guided-seq.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.join(here, "../server");
const args = (work) => ({ work, server, "clean-server": server, seed: "1", "budget-calls": "220", initial: "2", "shrink-candidates": "8" });

test("P-3.2 seeded and guided runs share the budget and first two sequences, then guidance mutates", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-guided-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const seeded = await guidedRun({ ...args(path.join(root, "seeded")), arm: "seeded" });
  const guided = await guidedRun(args(path.join(root, "guided")));
  assert.equal(seeded.exit, 0, JSON.stringify(seeded.result.infra));
  assert.equal(guided.exit, 0, JSON.stringify(guided.result.infra));
  const hashes = (result) => result.coverage.rounds.slice(0, 2).map((row) => row.tape_sha256);
  assert.deepEqual(hashes(seeded.result), hashes(guided.result));
  for (const { result } of [seeded, guided]) {
    assert.ok(result.spent_calls >= result.budget);
    assert.ok(result.spent_calls - result.children.at(-1).calls < result.budget);
  }
  assert.ok(guided.result.coverage.rounds.some((row) => row.phase === "mutation" && row.parent !== null));
  assert.ok(seeded.result.coverage.rounds.every((row) => row.phase === "seed"));
});

test("P-8.5 a child without a summary cannot become a clean run", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-infra-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, "bad.mjs");
  fs.writeFileSync(script, 'console.log("early exit");\n');
  const response = await guidedRun({ ...args(root), "impl-seq": script });
  assert.equal(response.exit, 3);
  assert.match(response.result.infra.reason, /SUMMARY/);
  assert.equal(response.result.detection, null);
});

test("P-5.1 a tuning mutant is detected and its counterexample replays independently", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-tuning-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const copy = path.join(root, "tracker");
  const mutant = JSON.parse(fs.readFileSync(path.join(here, "mutants/impl-no-pause-off.json"), "utf8"));
  const copiedServer = path.join(copy, "server");
  fs.cpSync(server, copiedServer, { recursive: true, filter: (file) => path.basename(file) !== "node_modules" });
  fs.symlinkSync(path.join(server, "node_modules"), path.join(copiedServer, "node_modules"));
  fs.symlinkSync(path.join(here, "../bin"), path.join(copy, "bin"));
  const target = path.join(copy, mutant.file);
  const source = fs.readFileSync(target, "utf8");
  assert.equal(source.split(mutant.find).length, 2);
  fs.writeFileSync(target, source.replace(mutant.find, mutant.replace));
  const response = await guidedRun({ ...args(path.join(root, "output")), server: copiedServer, seed: "0" });
  assert.equal(response.exit, 1, JSON.stringify(response.result.infra));
  assert.match(response.result.detection?.message ?? "", /a paused run accepted/);
  const counterexample = JSON.parse(fs.readFileSync(response.result.counterexample, "utf8"));
  assert.equal(counterexample.gen, 2);
  assert.equal(counterexample.class, response.result.detection.class);
  assert.ok(counterexample.tape.length > 0);
  // the fake router answers locally, as in every guided-seq child that recorded this tape; without it each routing request is a live call
  const env = { ...process.env, REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: path.join(root, "replay-state"), SPEC_RALPH_SERVER_ROOT: path.join(here, "..") };
  delete env.NODE_TEST_CONTEXT;
  const replay = spawnSync(process.execPath, [path.join(here, "impl-seq.mjs"), "--server", copiedServer, "--work", path.join(root, "replay"),
    "--mode", "inproc", "--gen", "2", "--tape", response.result.counterexample, "--no-shrink"], { env, encoding: "utf8", timeout: 60000 });
  assert.equal(replay.status, 1, replay.stdout + replay.stderr);
  assert.match(replay.stdout, /a paused run accepted/);
});

test("P-2.2 real replay output reports transitions and non-probe call classes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-classes-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { result, exit } = await guidedRun({ ...args(root), "budget-calls": "1" });
  assert.equal(exit, 0);
  assert.ok(Object.keys(result.coverage.transitions).length > 0);
  assert.ok(Object.keys(result.coverage.classes.calls).some((key) => key.startsWith("impl_status ")));
  assert.equal(Object.values(result.coverage.classes.calls).reduce((a, b) => a + b, 0), result.spent_calls);
});

test("P-5.2 deterministic clean rounds preserve tape digests, decisions and child call counts", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-repeat-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = await guidedRun(args(path.join(root, "one")));
  const second = await guidedRun(args(path.join(root, "two")));
  const stable = (run) => ({
    rounds: run.result.coverage.rounds.map((row) => [row.phase, row.tape_sha256, row.parent, row.op]),
    children: run.result.children.map((row) => [row.phase, row.calls, row.exit]),
    pool: run.result.pool_sha256,
  });
  assert.equal(first.exit, 0);
  assert.equal(second.exit, 0);
  assert.deepEqual(stable(first), stable(second));
});

test("P-5.3 each saved corpus entry independently replays on the clean server", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-corpus-proof-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const corpus = JSON.parse(fs.readFileSync(path.join(here, "corpus/impl-seq-guided/pool-seed-1.json"), "utf8"));
  assert.equal(corpus.gen, 2);
  assert.equal(corpus.seed, 1);
  assert.equal(corpus.budget, 1500);
  assert.ok(corpus.tapes.length > 0);
  for (const [i, { tape }] of corpus.tapes.entries()) {
    assert.ok(tape.length && tape.every((draw) => Number.isInteger(draw) && draw >= 0 && draw <= 0xffffffff));
    const file = path.join(root, `tape-${i}.json`);
    fs.writeFileSync(file, JSON.stringify({ gen: 2, seed: 1, tape }));
    // fake router: the corpus was recorded with it, and a live routing call per request costs ~350 ms (24 per tape, 16 tapes)
    const env = { ...process.env, REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: path.join(root, `state-${i}`), SPEC_RALPH_SERVER_ROOT: path.join(here, "..") };
    delete env.NODE_TEST_CONTEXT;
    const replay = spawnSync(process.execPath, [path.join(here, "impl-seq.mjs"), "--server", server, "--work", path.join(root, `work-${i}`),
      "--mode", "inproc", "--gen", "2", "--tape", file, "--no-shrink"], { env, encoding: "utf8", timeout: 60000 });
    assert.equal(replay.status, 0, replay.stdout + replay.stderr);
  }
});


test("unexpected and timed-out children never become budget-complete outcomes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-child-outcomes-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, "child.mjs");
  for (const [name, source, reason] of [
    ["unexpected", "process.exit(2);", /unexpected exit 2/],
    ["timeout", "await new Promise(resolve => setTimeout(resolve, 10000));", /timeout/],
  ]) {
    fs.writeFileSync(script, source);
    const { result, exit } = await guidedRun({ ...args(path.join(root, name)), "impl-seq": script, "seq-timeout-sec": "1" });
    assert.equal(exit, 3);
    assert.match(result.infra.reason, reason);
    assert.equal(result.detection, null);
  }
});
