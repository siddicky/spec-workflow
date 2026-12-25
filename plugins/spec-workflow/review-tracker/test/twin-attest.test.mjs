import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-twin-attest-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2", "AC-2", "P-2.1"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const VALUES = (four, six) => `export const four = () => ${four};\nexport const six = () => ${six};\n`;
const TESTS = `import test from "node:test";
import assert from "node:assert/strict";
import { four, six } from "../src/value.mjs";
test("gives 4", () => assert.equal(four(), 4));
test("gives 6", () => assert.equal(six(), 6));
`;
const twinOf = (before, after) => ({ edits: [{ file: "src/value.mjs", before, after }] });
const TWINS = { "P-1.1": twinOf("four = () => 4;", "four = () => 5;"), "P-1.2": twinOf("six = () => 6;", "six = () => 7;") };
const CHECK = "node --test test/value.test.mjs";

const PLAN = `# Return two values
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return both values.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none
2. **Never return 0.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |
| AC-2 | 2 | [behavioral_test] [new] \`${CHECK}\` |

## Pins

- P-1.1 the first value is 4
  Wrong answer: returns 5 for the first value
- P-1.2 the second value is 6
  Wrong answer: returns 7 for the second value
- P-2.1 the first value is not 0
  Wrong answer: returns 0 for the first value
`;

const twinsDirOf = (lane) => path.join(path.dirname(lane.qa_dir), "twins");
const laneOf = (run) => read(run.state_file).lanes.find((lane) => lane.id === "L-1");
const taskOf = (run) => read(run.state_file).tasks.find((task) => task.id === "T-1");
const sectionOf = (file, heading) => fs.readFileSync(file, "utf8").split(/^(?=## )/m).find((part) => part.startsWith(`## ${heading}`)) ?? "";
const assign = (run) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });

/** One iteration of T-1 whose executor writes `files` in the worktree and `twins` in the lane's twins folder. */
async function iterate(run, { files = {}, twins = {} } = {}) {
  const lane = await assign(run);
  const written = { ...files, ...Object.fromEntries(Object.entries(twins).map(([pin, twin]) => [path.join(twinsDirOf(lane), `${pin}.json`), JSON.stringify(twin)])) };
  const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
for (const [file, text] of Object.entries(${JSON.stringify(written)})) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
`);
  fs.chmodSync(executor, 0o755);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  return { lane, rec: await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: "L-1" }) };
}

/** A build whose only lane has two rejected twins and waits for its attester; `reset` brings it back there, with changes. */
async function attestingBuild(name) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": VALUES(0, 0) } });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, PLAN);
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS) });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const { lane, rec } = await iterate(run, { files: { "src/value.mjs": VALUES(4, 6), "test/value.test.mjs": TESTS }, twins: TWINS });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  const state = read(run.state_file);
  const reset = (change = () => {}) => {
    const next = structuredClone(state);
    change(next);
    write(run.state_file, next);
    for (const [pin, twin] of Object.entries(TWINS)) fs.writeFileSync(path.join(twinsDirOf(lane), `${pin}.json`), JSON.stringify(twin));
  };
  return { ...run, lane, reset };
}

const build = await attestingBuild("two-twins");
console.log(Object.fromEntries(Object.entries(read(build.state_file)).filter(([k, v]) => typeof v !== "object" || k === "repro_container")));
test("P-6.1 x", async () => {
  const at = await D.call("assign_lane_attest", { run_id: build.run_id, lane_id: "L-1" });
  console.log(sectionOf(at.prompt_file, "Must-fail twins"), fs.readFileSync(at.prompt_file, "utf8").slice(-900));
});
