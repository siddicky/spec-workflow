import assert from "node:assert/strict";
import path from "node:path";
import { after, test } from "node:test";
import { judgeDefectFiles } from "../server/defect-files.mjs";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";

let env;
// Register before setupTestEnv deletes NODE_TEST_CONTEXT.
after(() => env.cleanup());
env = setupTestEnv("rt-marked-suffix-");
const repo = initGitRepo(path.join(env.root, "repo"), {
  "app/src/value.mjs": "export const value = 4;\n",
  "test/value.test.mjs": "// test\n",
  "test/value.mjs-backup": "// test fixture\n",
});
const judge = (plan, evidence) => judgeDefectFiles({
  repo: repo.dir,
  worktree: repo.dir,
  commit: repo.head(),
  scan: [
    `PLAN: DEVIATES — ${plan}`,
    "DEFECT-FILES: `test/value.test.mjs`",
    `ATTEST T-1: FIXED — ${evidence}`,
  ].join("\n"),
});

for (const mention of ["“/src/value.mjs:3”", "{/src/value.mjs:3}", "«/value.mjs:3»"]) {
  for (const field of ["PLAN", "ATTEST"]) {
    test(`${field} recognizes the product suffix ${mention}`, () => {
      const result = field === "PLAN" ? judge(mention, "verified") : judge("fixture change", mention);
      assert.equal(result.accepted, false);
      assert.match(result.why, /app\/src\/value\.mjs/);
    });
  }
}

test("a longer test fixture name does not name the product file", () => {
  assert.equal(judge("fixture change", "verified `value.mjs-backup`").accepted, true);
});
