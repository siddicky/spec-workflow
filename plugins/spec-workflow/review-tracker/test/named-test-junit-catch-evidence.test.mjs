import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { runMutations } from "../bin/mutation-run.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-named-junit-evidence-");
putRealGitFirstOnPath();

test("JUnit evidence must identify the eligible file and an assertion-only failure", async (t) => {
  const original = "test/value.test.mjs";
  const added = "test/value.test.mjs-copy.test.mjs";
  const check = `import { test } from "node:test";
import { on } from "../src/value.mjs";
test("loads", () => on());
`;
  const repo = initGitRepo(path.join(env.root, "repo"), {
    "src/value.mjs": "export const on = () => null;\n",
    "test/smoke.test.mjs": check,
    [original]: "// existing test file\n",
  });
  const base = repo.head();
  fs.writeFileSync(path.join(repo.dir, "src/value.mjs"), "export const on = () => false;\n");
  fs.writeFileSync(path.join(repo.dir, added), "// test file added by this lane\n");
  repo.git("add", ".");
  repo.git("commit", "-qm", "set the default and add a test file");
  const worktree = path.join(env.root, "lane");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);

  const bin = path.join(env.root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const runner = path.join(bin, "vitest");
  fs.writeFileSync(runner, `#!${process.execPath}
const fs = require("node:fs");
const changed = fs.readFileSync("src/value.mjs", "utf8").includes("true");
const mixed = process.argv.includes("--mode=mixed");
const file = mixed ? ${JSON.stringify(original)} : ${JSON.stringify(added)};
const assertion = '<failure type="AssertionError" message="expected false"/>';
const error = '<error type="TypeError" message="teardown failed"/>';
const xml = '<testsuites><testsuite name="' + file + '"><testcase classname="' + file
  + '" name="is off">' + (changed ? assertion + (mixed ? error : "") : "")
  + '</testcase></testsuite></testsuites>';
const output = process.argv.find((arg) => arg.startsWith("--outputFile.junit=")).split("=")[1];
fs.writeFileSync(output, xml);
process.stdout.write(changed ? " Test Files  1 failed (1)\\n      Tests  1 failed (1)\\n"
  : " Test Files  1 passed (1)\\n      Tests  1 passed (1)\\n");
process.exitCode = changed ? 1 : 0;
`, { mode: 0o755 });

  for (const [label, options] of [["foreign-file", ""], ["teardown-error", "--mode=mixed "]]) {
    await t.test(label, async () => {
      const result = await runMutations({
        repo: repo.dir, worktree, base, headSha: repo.head(), testLifecycle: true,
        outDir: path.join(env.root, label), pathEnv: [bin, process.env.PATH].join(path.delimiter),
        checkTimeoutSec: 60, setupTimeoutSec: 60,
        checks: [{ ac: "AC-1", cmd: "node --test test/smoke.test.mjs", check_kind: "behavioral_test" }],
        claims: [{
          file: "src/value.mjs", change: "boolean@1:25",
          caught_by: { command: `vitest run ${options}${original}`, test: "is off" },
        }],
      });
      assert.equal(result.ran, true, result.why);
      const row = result.rows.find(({ id }) => id === "boolean@1:25");
      assert.ok(row, "the false-to-true change was judged");
      assert.equal(row.outcome, "survived", row.reason);
      assert.ok(row.reason.trim());
    });
  }
});
