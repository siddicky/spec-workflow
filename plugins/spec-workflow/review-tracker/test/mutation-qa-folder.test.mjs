import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { runMutations } from "../bin/mutation-run.mjs";

const T = setupTestEnv("rt-mutation-qa-folder-");
after(T.cleanup);

// The test leaves a receipt that depends on `a`, and fails when it finds the bad one of an earlier run. By itself no change fails it.
const RECEIPT_TEST = `import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { a } from "../src/on.mjs";
test("the receipt", () => {
  const file = process.env.SPEC_RALPH_QA_DIR + "/receipt";
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "ok";
  fs.writeFileSync(file, a ? "ok" : "bad");
  assert.equal(old, "ok");
});
`;

test("a receipt that one change left does not make the next change caught", async () => {
  const repo = initGitRepo(path.join(T.root, "repo"), { "test/receipt.test.mjs": RECEIPT_TEST });
  const base = repo.head();
  fs.mkdirSync(path.join(repo.dir, "src"));
  fs.writeFileSync(path.join(repo.dir, "src/on.mjs"), ["a", "b", "c", "d"].map((name) => `export const ${name} = true;\n`).join(""));
  repo.git("add", "-A");
  repo.git("commit", "-qm", "the step");
  const worktree = path.join(T.root, "L-1");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);
  const result = await runMutations({
    repo: repo.dir, worktree, base, headSha: repo.head(), outDir: path.join(T.root, "out"),
    checks: [{ ac: "AC-1", check_kind: "behavioral_test", cmd: "node --test test/receipt.test.mjs" }],
    pathEnv: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter), checkTimeoutSec: 60, setupTimeoutSec: 60,
  });
  assert.equal(result.ran, true, result.why);
  assert.equal(result.unproven, null);
  assert.deepEqual(result.rows.map(({ outcome }) => outcome), ["survived", "survived", "survived", "survived"]);
});

test("every run of a check finds an empty QA folder of its own, also the second run after a time limit", async () => {
  const limitSec = 6;
  const root = path.join(T.root, "again");
  const seen = path.join(root, "seen");
  const leavesReceipt = (blockMs) => `import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { a } from "../src/on.mjs";
test("the folder is empty", () => {
  const dir = process.env.SPEC_RALPH_QA_DIR;
  const left = fs.readdirSync(dir);
  fs.appendFileSync(${JSON.stringify(seen)}, dir + "\\n");
  fs.writeFileSync(dir + "/receipt", "");
  if (!a) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${blockMs});
  assert.deepEqual(left, []);
});
`;
  const repo = initGitRepo(path.join(root, "repo"), { "test/slow.test.mjs": leavesReceipt(limitSec * 1400), "test/quick.test.mjs": leavesReceipt(0) });
  const base = repo.head();
  fs.mkdirSync(path.join(repo.dir, "src"));
  fs.writeFileSync(path.join(repo.dir, "src/on.mjs"), "export const a = true;\n");
  repo.git("add", "-A");
  repo.git("commit", "-qm", "the step");
  const worktree = path.join(root, "L-1");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);
  const outDir = path.join(root, "out");
  const result = await runMutations({
    repo: repo.dir, worktree, base, headSha: repo.head(), outDir,
    checks: ["slow", "quick"].map((name, i) => ({ ac: `AC-${i + 1}`, check_kind: "behavioral_test", cmd: `node --test test/${name}.test.mjs` })),
    pathEnv: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter), checkTimeoutSec: limitSec, setupTimeoutSec: 60,
  });
  assert.equal(result.ran, true, result.why);
  assert.equal(result.unproven, null);
  assert.deepEqual(result.rows.map(({ outcome, runs }) => [outcome, runs.map(({ ac, timed_out }) => [ac, timed_out])]),
    [["survived", [["AC-1", true], ["AC-1", false], ["AC-2", false]]]]);
  const folders = fs.readFileSync(seen, "utf8").trim().split("\n");
  assert.equal(folders.length, 7);
  assert.equal(new Set(folders).size, 7);
  for (const folder of folders) assert.ok(folder.startsWith(path.join(outDir, "mutation-runs") + path.sep), folder);
});
