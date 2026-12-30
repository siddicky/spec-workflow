import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { runMutations } from "../bin/mutation-run.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-named-base-suite-");
putRealGitFirstOnPath();

test("a title in another suite does not make a new test an existing test", async () => {
  const check = `import { test } from "node:test";
import assert from "node:assert/strict";
import { on } from "../src/value.mjs";
test("exports on", () => assert.equal(typeof on, "function"));
`;
  const existing = `import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { on } from "../src/value.mjs";
describe("record", () => {
  test("exports on", () => assert.equal(typeof on, "function"));
});
describe("status", () => {
  test("is off", () => assert.equal(false, false));
});
`;
  const added = '  test("is off", () => assert.equal(on(), false));\n';
  const repo = initGitRepo(path.join(env.root, "repo"), {
    "src/value.mjs": "export const on = () => null;\n",
    "test/smoke.test.mjs": check,
    "test/record.test.mjs": existing,
  });
  const base = repo.head();
  fs.writeFileSync(path.join(repo.dir, "src/value.mjs"), "export const on = () => false;\n");
  fs.writeFileSync(path.join(repo.dir, "test/record.test.mjs"), existing.replace(
    '});\ndescribe("status"', `${added}});\ndescribe("status"`,
  ));
  repo.git("add", ".");
  repo.git("commit", "-qm", "set the default and add a record test");
  const worktree = path.join(env.root, "lane");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);

  const result = await runMutations({
    repo: repo.dir, worktree, base, headSha: repo.head(), testLifecycle: true,
    outDir: path.join(env.root, "out"), pathEnv: process.env.PATH,
    checkTimeoutSec: 60, setupTimeoutSec: 60,
    checks: [{ ac: "AC-1", cmd: "node --test test/smoke.test.mjs", check_kind: "behavioral_test" }],
    claims: [{
      file: "src/value.mjs", change: "boolean@1:25",
      caught_by: { command: "node --test test/record.test.mjs", test: "record > is off" },
    }],
  });
  assert.equal(result.ran, true, result.why);
  const row = result.rows.find(({ id }) => id === "boolean@1:25");
  assert.ok(row, "the false-to-true change was judged");
  assert.equal(row.outcome, "survived", row.reason);
  assert.ok(row.reason.trim());
});
