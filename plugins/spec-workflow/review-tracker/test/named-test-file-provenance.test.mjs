import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { runMutations } from "../bin/mutation-run.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-named-file-provenance-");
putRealGitFirstOnPath();

test("the catching test must come from the eligible file", async () => {
  const repo = initGitRepo(path.join(env.root, "repo"), {
    "src/value.mjs": "export const on = () => null;\n",
    "test/existing.test.mjs": `
import test from "node:test";
import assert from "node:assert/strict";
import { on } from "../src/value.mjs";
test("exports the switch", () => assert.equal(typeof on, "function"));
`,
  });
  const base = repo.head();
  fs.writeFileSync(path.join(repo.dir, "src/value.mjs"), "export const on = () => false;\n");
  fs.mkdirSync(path.join(repo.dir, "test/added"));
  fs.writeFileSync(path.join(repo.dir, "test/added/value.test.mjs"), `
import test from "node:test";
import assert from "node:assert/strict";
import { on } from "../../src/value.mjs";
test("the switch is off", () => assert.equal(on(), false));
`);
  repo.git("add", ".");
  repo.git("commit", "-qm", "set the default and add a test");
  const worktree = path.join(env.root, "lane");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);

  const result = await runMutations({
    repo: repo.dir, worktree, base, headSha: repo.head(), testLifecycle: true,
    outDir: path.join(env.root, "out"), pathEnv: process.env.PATH,
    checkTimeoutSec: 60, setupTimeoutSec: 60,
    checks: [{ ac: "AC-1", cmd: "node --test test/existing.test.mjs", check_kind: "behavioral_test" }],
    claims: [{
      file: "src/value.mjs", change: "boolean@1:25",
      caught_by: {
        command: "node --test test/existing.test.mjs test/added/*.test.mjs",
        test: "the switch is off",
      },
    }],
  });
  assert.equal(result.ran, true, result.why);
  const row = result.rows.find(({ id }) => id === "boolean@1:25");
  assert.ok(row, "the false-to-true change was judged");
  assert.equal(row.outcome, "survived", row.reason);
  assert.ok(row.reason.trim());
});
