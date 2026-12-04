import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  coverageState,
  driftReport,
} from "../../skills/spec-guard/scripts/guard-maintain.mjs";

const repo = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-replay-alias-type-"));
after(() => fs.rmSync(repo, { recursive: true, force: true }));
const git = (...args) => execFileSync("git", [
  "-c", "user.name=Test", "-c", "user.email=test@example.com",
  "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
], { cwd: repo, encoding: "utf8" }).trim();

const fixture = "fixture/covered.rc";
let synced;
try {
  git("init", "--quiet", "--object-format=sha1");
  fs.mkdirSync(path.join(repo, "fixture"));
  fs.writeFileSync(path.join(repo, fixture), "0\n");
  git("add", "--", fixture);
  git("commit", "--quiet", "-m", "Add covered fixture");
  synced = git("rev-parse", "HEAD");
} catch (error) {
  // A top-level throw stops the after() hook from running, so remove the fixture here.
  fs.rmSync(repo, { recursive: true, force: true });
  throw error;
}

const coverage = {
  schema_version: 1,
  repos: { repo: { synced } },
  items: [{
    repo: "repo",
    path: fixture,
    symbol: "fixture",
    definition: "^0$",
    lines: [1, 1],
  }],
};

for (const check of [coverageState, driftReport]) {
  test(`${check.name} returns a reason for an invalid replay repository alias`, () => {
    assert.equal(check(coverage, { repo }).reason, undefined);
    const invalid = {
      ...coverage,
      replay: { repo: { toString: null }, argv: ["true"] },
    };
    assert.match(check(invalid, { repo }).reason, /^Coverage\.json /);
  });
}
