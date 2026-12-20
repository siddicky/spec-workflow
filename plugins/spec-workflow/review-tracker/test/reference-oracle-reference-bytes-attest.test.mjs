import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkPassed, checkResult, oracleSnapshot } from "../bin/check-delta.mjs";
import { referenceDigests } from "../bin/wave-merge.mjs";

for (const timing of ["before launch", "during the command"]) {
  test(`refuses a line-ending rewrite ${timing}`, (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-reference-bytes-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.test",
      "-c", "commit.gpgsign=false", ...args,
    ], { cwd, encoding: "utf8" }).trim();
    const ref = path.join(cwd, "reference.txt");
    git("init", "-q");
    fs.writeFileSync(path.join(cwd, ".gitattributes"), "reference.txt text eol=crlf\n");
    fs.writeFileSync(ref, "reference\r\n");
    fs.writeFileSync(path.join(cwd, "harness.mjs"), [
      'import fs from "node:fs";',
      'if (process.env.REWRITE_REFERENCE === "1") fs.writeFileSync("reference.txt", "reference\\n");',
      'const expected = fs.readFileSync("reference.txt", "utf8");',
      'for (let i = 0; i < 200; i++) {',
      '  if (expected + i !== "reference\\n" + i) throw new Error("result differs from reference");',
      '}',
      'console.log("REFERENCE AC-4: cases=200 seed=42 corpus=0\\nREFERENCE AC-4: holds");',
    ].join("\n"));
    git("add", ".");
    git("commit", "-qm", "freeze reference");
    const ac = "AC-4";
    const files = ["reference.txt", "harness.mjs"];
    const freeze = referenceDigests(cwd, git("rev-parse", "HEAD"), [{ ac, files }])[ac];
    const check = {
      cmd: "node harness.mjs",
      oracle: { ac, files, corpus: "corpus/", min_cases: 200, frozen_files: freeze.files },
    };

    if (timing === "before launch") fs.writeFileSync(ref, "reference\n");
    const start = oracleSnapshot(check, cwd);
    const output = execFileSync(process.execPath, ["harness.mjs"], {
      cwd, encoding: "utf8",
      env: { ...process.env, REWRITE_REFERENCE: timing === "during the command" ? "1" : "0" },
    });
    const row = checkResult(check, { exit: 0 }, { cwd, output, oracle_start: start });
    assert.equal(checkPassed(row), false, JSON.stringify(row.oracle));
    if (timing === "during the command") {
      assert.equal(row.acceptance_reason, "reference oracle AC-4: reference files changed during the check");
    }
  });
}
