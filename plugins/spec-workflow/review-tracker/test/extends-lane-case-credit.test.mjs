import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read,
  runtimeFor, write,
} from "./helpers/realign.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-extends-credit-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const driver = drivers(tools);
const claims = ["AC-1", "P-1.1"];
installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claims),
});

const existing = "test/value.test.mjs";
const newFile = "test/extra.test.mjs";
const ordinary = `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/value.mjs";
test("four", () => assert.equal(value(4), 4));
`;
const table = ordinary.replace(
  'test("four", () => assert.equal(value(4), 4));',
  'for (const number of [4]) {\n'
    + '  test(`value ${number}`, () => assert.equal(value(number), number));\n}',
);

async function laneRow(name, command, existingBody, edits, wrongAnswer) {
  const repo = makeRepo(env.root, name, {
    stateDir: env.stateDir,
    files: {
      "src/value.mjs": "export const value = (number) => number;\n",
      [existing]: existingBody,
    },
  });
  const plan = path.join(env.root, `${name}.plan.md`);
  write(plan, `# Extend values
> Status: APPROVED by user on 2026-12-29

## Steps

1. **Extend the value test.**
   Files: \`src/value.mjs\`, \`${existing}\`, \`${newFile}\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [extends] \`${command}\` |

## Pins

- P-1.1 value returns its input
  Wrong answer: returns 0 for input ${wrongAnswer}
`);
  const run = await createNewRulesBuild(tools, env.root, {
    name, repo, plan, runtime: runtimeFor(claims), params: { test_lifecycle: true },
  });
  await driver.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const lane = await driver.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  write(path.join(path.dirname(lane.qa_dir), "twins", "P-1.1.json"), {
    edits: [{
      file: "src/value.mjs",
      before: "=> number;",
      after: `=> number === ${wrongAnswer} ? 0 : number;`,
    }],
  });
  const executor = path.join(env.root, `${name}-executor.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
for (const [file, body] of ${JSON.stringify(Object.entries(edits))}) fs.writeFileSync(file, body);
`);
  fs.chmodSync(executor, 0o755);
  await driver.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  return read(path.join(lane.out_dir, "result.json"));
}

test("credit only cases actually added to and run in the base file", async (t) => {
  await t.test("adding a table row runs a new case and rejects its twin", async () => {
    const result = await laneRow("table-row", `node --test ${existing}`, table, {
      [existing]: table.replace("[4]", "[4, 6]"),
    }, 6);
    assert.equal(result.checks[0].exit, 0);
    assert.equal(result.checks[0].acceptance_valid, true);
    assert.equal(result.twins[0].outcome, "rejected");
  });

  await t.test("a filtered-out case earns no credit", async () => {
    const result = await laneRow(
      "filtered", `node --test --test-name-pattern '^four$' ${existing}`, ordinary,
      { [existing]: ordinary + 'test("six", () => assert.equal(value(6), 6));\n' }, 4,
    );
    assert.equal(result.checks[0].exit, 0);
    assert.equal(result.checks[0].acceptance_valid, false);
  });

  await t.test("a newly created file does not extend the untouched base file", async () => {
    const result = await laneRow("new-file", `node --test ${existing} ${newFile}`, ordinary, {
      [newFile]: ordinary.replaceAll("four", "six").replaceAll("4", "6"),
    }, 4);
    assert.equal(result.checks[0].exit, 0);
    assert.equal(result.checks[0].acceptance_valid, false);
  });
});
