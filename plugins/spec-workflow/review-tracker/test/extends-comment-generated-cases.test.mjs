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
env = setupTestEnv("rt-extends-comment-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const driver = drivers(tools);
const claims = ["AC-1", "P-1.1"];
installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claims),
});

test("a larger report does not credit a comment-only test edit", async () => {
  const file = "test/value.test.mjs";
  const module = "src/value.mjs";
  const product = "export const cases = [4];\nexport const value = (n) => n;\n";
  const tests = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { cases, value } from "../src/value.mjs";',
    'for (const n of cases) test(`value ${n}`, () => assert.equal(value(n), n));',
    "",
  ].join("\n");
  const repo = makeRepo(env.root, "comment", {
    stateDir: env.stateDir,
    files: { [file]: tests, [module]: product },
  });
  const plan = path.join(env.root, "comment.plan.md");
  write(plan, [
    "# Extend values",
    "> Status: APPROVED by user on 2026-12-29",
    "",
    "## Steps",
    "",
    "1. **Add another supported value and extend its test.**",
    `   Files: \`${module}\`, \`${file}\`.`,
    "   Depends on: none",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    `| AC-1 | 1 | [behavioral_test] [extends] \`node --test ${file}\` |`,
    "",
    "## Pins",
    "",
    "- P-1.1 value returns 6 for input 6",
    "  Wrong answer: returns 0 for input 6",
    "",
  ].join("\n"));
  const run = await createNewRulesBuild(tools, env.root, {
    name: "comment", repo, plan, runtime: runtimeFor(claims),
    params: { test_lifecycle: true },
  });
  await driver.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const lane = await driver.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
  write(path.join(path.dirname(lane.qa_dir), "twins", "P-1.1.json"), {
    edits: [{ file: module, before: "=> n;", after: "=> n === 6 ? 0 : n;" }],
  });
  const executor = path.join(env.root, "comment-executor.mjs");
  const edits = [
    [file, tests + "// The values come from the product.\n"],
    [module, product.replace("[4]", "[4, 6]")],
  ];
  write(executor, `#!${process.execPath}
import fs from "node:fs";
for (const [file, body] of ${JSON.stringify(edits)}) fs.writeFileSync(file, body);
`);
  fs.chmodSync(executor, 0o755);
  await driver.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const { checks: [row] } = read(path.join(lane.out_dir, "result.json"));
  assert.deepEqual(
    [row.exit, row.acceptance_valid, row.acceptance_reason],
    [0, false, `the check extends ${file}, and this step added or changed no test in it`],
  );
});
