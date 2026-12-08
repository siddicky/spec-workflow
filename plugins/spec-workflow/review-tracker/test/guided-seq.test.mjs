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

test("P-2.2 seeded and guided runs share the budget and first two sequences, then guidance mutates", async (t) => {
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

test("P-5.3 a child without a summary cannot become a clean run", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-infra-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, "bad.mjs");
  fs.writeFileSync(script, 'console.log("early exit");\n');
  const response = await guidedRun({ ...args(root), "impl-seq": script });
  assert.equal(response.exit, 3);
  assert.match(response.result.infra.reason, /SUMMARY/);
  assert.equal(response.result.detection, null);
});

test("P-5.2 a tuning mutant is detected and its counterexample replays independently", async (t) => {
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
  const env = { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "replay-state"), SPEC_RALPH_SERVER_ROOT: path.join(here, "..") };
  delete env.NODE_TEST_CONTEXT;
  const replay = spawnSync(process.execPath, [path.join(here, "impl-seq.mjs"), "--server", copiedServer, "--work", path.join(root, "replay"),
    "--mode", "inproc", "--gen", "2", "--tape", response.result.counterexample, "--no-shrink"], { env, encoding: "utf8", timeout: 10000 });
  assert.equal(replay.status, 1, replay.stdout + replay.stderr);
  assert.match(replay.stdout, /a paused run accepted/);
});
