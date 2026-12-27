import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-twin-compat-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const VALUE = (n) => `export const four = () => ${n};\n`;
const WEAK = `import test from "node:test";
import assert from "node:assert/strict";
import { four } from "../src/value.mjs";
test("is not 0", () => assert.notEqual(four(), 0));
test("is a number", () => assert.equal(typeof four(), "number"));
`;
const WRONG = "  Wrong answer: returns 5\n";
const NO_TWIN = "  no twin: absence, nothing runs\n";

const planText = (first, second) => `# Return four
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return four.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`node --test test/value.test.mjs\` |

## Pins

- P-1.1 the function gives 4
${first}- P-1.2 nothing is printed
${second}`;

async function startBuild(name, first, second) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": VALUE(0) } });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText(first, second));
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS), params: { mutation: false } });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { ...run, repo, plan };
}

const executorWriting = (name, value) => {
  const file = path.join(T.root, `${name}.mjs`);
  write(file, `#!${process.execPath}
import fs from "node:fs";
fs.mkdirSync("test", { recursive: true });
fs.writeFileSync("src/value.mjs", ${JSON.stringify(VALUE(value))});
fs.writeFileSync("test/value.test.mjs", ${JSON.stringify(WEAK)});
`);
  fs.chmodSync(file, 0o755);
  return file;
};

const promptsOf = (run) => fs.readdirSync(path.dirname(run.state_file), { recursive: true })
  .filter((file) => !file.startsWith("worktrees") && /(?:prompt|gate-[^/]*)\.md$/.test(file)).map((file) => fs.readFileSync(path.join(path.dirname(run.state_file), file), "utf8"));

const ASKS_FOR_TWINS = /^## (?:Wrong answers|Must-fail twins)|\bTWIN\b/m;

function assertNoTwinAsked(run, lane) {
  const prompts = promptsOf(run);
  assert.ok(prompts.length >= 2, "the lane's and the attester's prompt were read");
  for (const prompt of prompts) assert.doesNotMatch(prompt, ASKS_FOR_TWINS);
  assert.ok(!lane.command.includes("--twins-file"));
  assert.equal(fs.existsSync(path.join(path.dirname(lane.qa_dir), "twins")), false);
  assert.equal(read(path.join(lane.out_dir, "result.json")).twins, undefined);
  for (const { history } of read(run.state_file).lanes) for (const row of history) assert.equal(row.twins, undefined);
}

async function attestAndMerge(run, lane) {
  const attested = await D.attest(run, lane.lane_id, "T-1");
  assert.equal(attested.task_status, "done", JSON.stringify(attested));
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
}

async function closeComplete(run) {
  const closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  assert.equal(closed.outcome, "complete");
}

test("P-8.1 a build of a plan without wrong answers has no twins anywhere and closes complete", async () => {
  const run = await startBuild("old-plan", "", "");
  assert.ok(!("twins" in run));
  const { lane, rec } = await D.iterate(run, "T-1", executorWriting("old-plan-executor", 4));
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await attestAndMerge(run, lane);
  await D.gateReview(run);
  assertNoTwinAsked(run, lane);
  assert.ok(!("twins" in read(run.state_file)));
  await closeComplete(run);
});

test("P-8.2 a build that was open before the update runs its next iteration, attestation, merge and gate without twins or the cheat list", async () => {
  const run = await startBuild("open-build", WRONG, NO_TWIN);
  const state = read(run.state_file);
  assert.equal(state.twins, true);
  delete state.twins;
  delete state.cheat_list;
  write(run.state_file, state);

  const resumed = await D.call("create_impl_run", { plan_path: run.plan, repo: run.repo, path_env: process.env.PATH });
  assert.equal(resumed.resumed, true);
  assert.ok(!("twins" in resumed));
  assert.ok(!("twins" in read(run.state_file)));

  const first = await D.iterate(run, "T-1", executorWriting("open-build-red", 0));
  assert.equal(first.rec.lane_status, "checking", JSON.stringify(first.rec));
  assert.deepEqual(first.rec.failing.map((f) => f.ac), ["AC-1"]);
  const { lane, rec } = await D.iterate(run, "T-1", executorWriting("open-build-green", 4));
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await attestAndMerge(run, lane);

  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  const placeholders = (skeleton) => [...new Set([...skeleton.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((m) => m[1]))];
  const gatePrompts = [];
  for (const { lane: reviewer, prompt_skeleton } of gate.gate_lanes) {
    const names = placeholders(prompt_skeleton);
    assert.ok(!names.includes("CHEAT_LIST"));
    const assigned = await D.call("assign_task", { run_id: gate.gate_run_id, lane: reviewer, prompt_values: Object.fromEntries(names.map((name) => [name, "fixture"])) });
    gatePrompts.push(fs.readFileSync(assigned.prompt_file, "utf8"));
  }
  assert.ok(gatePrompts.length > 0);
  for (const prompt of [...promptsOf(run), ...gatePrompts]) assert.doesNotMatch(prompt, /Known ways a check passes falsely/);
  assertNoTwinAsked(run, lane);
  assert.ok(!("twins" in read(run.state_file)));
});

test("P-8.3 a build whose pins all say no twin asks for none and closes complete", async () => {
  const run = await startBuild("no-twin", NO_TWIN, NO_TWIN);
  assert.equal(read(run.state_file).twins, true);
  const { lane, rec } = await D.iterate(run, "T-1", executorWriting("no-twin-executor", 4));
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await attestAndMerge(run, lane);
  await D.gateReview(run);
  assertNoTwinAsked(run, lane);
  await closeComplete(run);
});
