import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { runMutations } from "../bin/mutation-run.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-named-multiple-reported-files-");
putRealGitFirstOnPath();

test("a filename filter that runs two files leaves the change open", async () => {
  const existing = "test/value.test.mjs";
  const added = "test/value.test.mjs-copy.test.mjs";
  const subject = "src/value.mjs";
  const repo = initGitRepo(path.join(env.root, "repo"), {
    [subject]: "export const on = () => null;\n",
    [existing]: "export const title = 'is off';\n",
    "test/smoke.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { on } from "../${subject}";
test("loads", () => assert.equal(typeof on, "function"));
`,
  });
  const base = repo.head();
  fs.writeFileSync(path.join(repo.dir, subject), "export const on = () => false;\n");
  fs.writeFileSync(path.join(repo.dir, added), "export const title = 'copy';\n");
  repo.git("add", ".");
  repo.git("commit", "-qm", "set the default and add a test file");
  const worktree = path.join(env.root, "lane");
  repo.git("worktree", "add", "-q", "-b", "lane", worktree);

  const bin = path.join(env.root, "bin");
  fs.mkdirSync(bin);
  // Model Vitest's path-substring selection and report both selected files.
  fs.writeFileSync(path.join(bin, "vitest"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const candidates = fs.readdirSync("test").map((file) => "test/" + file);
const selected = candidates.filter((file) => file.includes(args[1]));
const changed = fs.readFileSync(${JSON.stringify(subject)}, "utf8").includes("true");
const original = ${JSON.stringify(existing)};
const copy = ${JSON.stringify(added)};
const fails = changed && selected.includes(original) && selected.includes(copy);
const suites = selected.map((file) => {
  const title = file === original ? "is off" : "copy";
  const failure = file === original && fails
    ? '<failure type="AssertionError" message="expected false"/>' : "";
  return '<testsuite name="' + file + '"><testcase classname="' + file
    + '" name="' + title + '">' + failure + '</testcase></testsuite>';
});
const output = args.find((arg) => arg.startsWith("--outputFile.junit=")).split("=")[1];
fs.writeFileSync(output, "<testsuites>" + suites.join("") + "</testsuites>");
process.stdout.write(fails
  ? " Test Files  1 failed | 1 passed (2)\\n      Tests  1 failed | 1 passed (2)\\n"
  : " Test Files  2 passed (2)\\n      Tests  2 passed (2)\\n");
process.exitCode = fails ? 1 : 0;
`, { mode: 0o755 });

  const result = await runMutations({
    repo: repo.dir, worktree, base, headSha: repo.head(), testLifecycle: true,
    outDir: path.join(env.root, "out"), pathEnv: [bin, process.env.PATH].join(path.delimiter),
    checkTimeoutSec: 60, setupTimeoutSec: 60,
    checks: [{
      ac: "AC-1", cmd: "node --test test/smoke.test.mjs", check_kind: "behavioral_test",
    }],
    claims: [{
      file: subject, change: "boolean@1:25",
      caught_by: { command: `vitest run ${existing}`, test: "is off" },
    }],
  });
  assert.equal(result.ran, true, result.why);
  const row = result.rows.find(({ file, id }) => file === subject && id === "boolean@1:25");
  assert.ok(row);
  assert.equal(row.outcome, "survived", row.reason);
  assert.ok(row.reason.trim());
});
