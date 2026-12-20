import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkPassed, checkResult, oracleSnapshot } from "../bin/check-delta.mjs";
import { referenceDigests } from "../bin/wave-merge.mjs";

for (const { name, file, attributes } of [
  { name: "dot-prefixed reference", file: "./ref.mjs", attributes: "ref.mjs text eol=lf\n" },
  { name: "CRLF reference checkout", file: "ref.mjs", attributes: "ref.mjs text eol=crlf\n" },
]) {
  test(`a clean oracle passes its merge freeze with ${name}`, (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-freeze-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", [
      "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...args,
    ], { cwd, encoding: "utf8" }).trim();

    git("init", "-q");
    fs.writeFileSync(path.join(cwd, ".gitattributes"), attributes);
    fs.writeFileSync(path.join(cwd, "ref.mjs"), "export const value = 42;\n");
    git("add", "-A");
    git("commit", "-qm", "reference");
    fs.rmSync(path.join(cwd, "ref.mjs"));
    git("checkout-index", "--force", "--all", "-u");

    const files = [file];
    const check = {
      cmd: "node harness.mjs",
      oracle: { ac: "AC-4", files, corpus: "corpus/", min_cases: 200 },
    };
    const start = oracleSnapshot(check, cwd);
    assert.equal(start.problem, null);
    const freeze = referenceDigests(cwd, start.head, [{ ac: "AC-4", files }])["AC-4"];
    check.oracle.frozen_files = freeze.files;
    check.oracle.frozen_digest = freeze.digest;
    const output = "REFERENCE AC-4: cases=200 seed=42 corpus=0\nREFERENCE AC-4: holds\n";
    const row = checkResult(check, { exit: 0 }, { cwd, output, oracle_start: start });
    assert.equal(checkPassed(row), true, row.acceptance_reason);
  });
}
