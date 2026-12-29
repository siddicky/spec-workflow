import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  createNewRulesBuild, drivers, execRules, installFakeDocker,
  makeRepo, read, runtimeFor, write,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-survivor-prompt-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const { TEST_DISCIPLINE } = await import("../server/prompts.mjs");
const driver = drivers(tools);
const claims = ["AC-1", "P-1.1"];
const check = "node --test test/value.test.mjs";
const file = "src/value.mjs";
const testFile = "test/value.test.mjs";
const prefix = 'export const unit = "years";\n';
const capped = `${prefix}export const value = (n) => (n > 10 ? 10 : n);\n`;
const planText = [
  "# Cap the value",
  "> Status: APPROVED by user on 2026-12-26",
  "",
  "## Steps",
  "",
  "1. **Cap the value.**",
  "   Files: `src/value.mjs`, `test/value.test.mjs`.",
  "   Depends on: none",
  "",
  "## AC trace table",
  "",
  "| AC | Delivering step | Verified by |",
  "|---|---|---|",
  `| AC-1 | 1 | [behavioral_test] [new] \`${check}\` |`,
  "",
  "## Pins",
  "",
  "- P-1.1 the function caps the value",
  "  no twin: this fixture exercises mutation",
  "",
].join("\n");

installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claims),
});

const cases = [
  { name: "replacement-lane", cap: 1, claim: false, status: "returned" },
  { name: "mixed-claims", cap: 2, claim: true, status: "checking" },
];

for (const { name, cap, claim, status } of cases) {
  test(`P-4.2 the next prompt lists both survivors in ${name}`, async () => {
    const repo = makeRepo(env.root, name, {
      stateDir: env.stateDir,
      files: { [file]: `${prefix}export const value = (n) => n;\n` },
    });
    const plan = path.join(env.root, `${name}.md`);
    write(plan, planText);
    const run = await createNewRulesBuild(tools, env.root, {
      name, repo, plan, runtime: runtimeFor(claims),
      params: {
        lane_iter_cap: cap,
        executor: "claude", executor_model: "claude-sonnet-5-6",
        attester: "codex", attester_model: "gpt-6.2-sol",
      },
    });
    await driver.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
    const assign = () => driver.call("assign_lane_iteration", {
      run_id: run.run_id, task_id: "T-1",
    });
    const lane = await assign();
    const files = {
      [file]: capped,
      [testFile]: `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/value.mjs";
test("caps larger inputs", () => {
  assert.equal(value(20), 10);
  assert.equal(value(10.5), 10);
});
`,
    };
    if (claim) {
      files[path.join(path.dirname(lane.qa_dir), "mutation", "claims.json")] =
        JSON.stringify({ claims: [{
          file, change: "comparison@2:32",
          reason: "At the boundary the capped value and the input are both 10.",
        }] });
    }
    const executor = path.join(env.root, `${name}-exec.mjs`);
    write(executor, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
for (const [file, text] of Object.entries(${JSON.stringify(files)})) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
`);
    fs.chmodSync(executor, 0o755);
    await driver.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });

    const result = read(path.join(lane.out_dir, "result.json"));
    const rows = result.mutation.rows.filter(({ outcome }) => outcome === "survived");
    assert.equal(result.all_passed, true);
    assert.equal(rows.length, 2);
    assert.equal(rows.filter((row) => row.claim?.reason).length, Number(claim));
    const record = await driver.call("record_lane_iteration", {
      run_id: run.run_id, lane_id: lane.lane_id,
    });
    assert.equal(record.lane_status, status);

    const next = await assign();
    assert.equal(next.lane_id === lane.lane_id, cap > 1);
    const prompt = fs.readFileSync(next.prompt_file, "utf8");
    assert.ok(prompt.includes(`\n${TEST_DISCIPLINE.join("\n")}\n`), "every try gets the test discipline");
    const section = prompt.split(/^(?=## )/m)
      .find((part) => part.startsWith("## Changes no test noticed\n"));
    assert.ok(section, "the next executor needs the survivor section");
    const items = section.split(/^(?=\d+\. )/m).slice(1);
    for (const row of rows) {
      const item = items.find((part) => part.split("\n")[0].includes(`\`${row.id}\``));
      assert.ok(item, `the next executor needs a numbered entry for ${row.id}`);
      for (const expected of [`${file}:${row.line}`, row.before, row.after, check]) {
        assert.ok(item.includes(expected), `the entry for ${row.id} lacks ${expected}`);
      }
    }
  });
}
