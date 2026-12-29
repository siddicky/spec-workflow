import assert from "node:assert/strict";
import path from "node:path";
import { after, test } from "node:test";
import { judgeDefectFiles } from "../server/defect-files.mjs";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";

let env;
// Register before setupTestEnv deletes NODE_TEST_CONTEXT.
after(() => env.cleanup());
env = setupTestEnv("rt-relative-test-");
const repo = initGitRepo(path.join(env.root, "repo"), {
  "test/value.test.mjs": "// test\n",
});

for (const file of ["test/value.test.mjs", "./test/value.test.mjs"]) {
  test(`${file} names the tracked test`, () => {
    const result = judgeDefectFiles({
      scan: `DEFECT-FILES: \`${file}\``,
      repo: repo.dir,
      worktree: repo.dir,
      commit: repo.head(),
    });
    assert.equal(result.accepted, true, result.why);
  });
}
