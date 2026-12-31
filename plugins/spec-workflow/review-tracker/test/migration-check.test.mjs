import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../bin/migration-check.mjs", import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-migration-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_SYSTEM: os.devNull,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

function git(repo, ...args) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: gitEnv });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(repo, files) {
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), `${file}\n`);
  }
  git(repo, "add", "--", ...files);
  git(repo, "commit", "-q", "-m", files.join(" "));
}

function branchFrom(repo, from, name, files) {
  git(repo, "checkout", "-q", "-b", name, from);
  if (files.length) commit(repo, files);
}

function makeRepo(baseFiles = ["db/0001_init.sql"]) {
  const dir = fs.mkdtempSync(path.join(root, "case-"));
  const origin = path.join(dir, "origin");
  const work = path.join(dir, "work");
  fs.mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  commit(origin, baseFiles);
  git(dir, "clone", "-q", origin, work);
  return { origin, work };
}

function check(work, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, "--repo", work, ...args], { encoding: "utf8", env: gitEnv });
  return { status: r.status, out: r.stdout + r.stderr };
}

function assertClash(result, ...named) {
  assert.equal(result.status, 1, result.out);
  const line = result.out.split("\n").find((l) => named.every((part) => l.includes(part)));
  assert.ok(line, `no line names ${named.join(", ")}:\n${result.out}`);
}

function checkPair(onMain, added) {
  const { origin, work } = makeRepo();
  git(work, "checkout", "-q", "-b", "feature");
  commit(work, added.map((name) => `db/${name}`));
  if (onMain.length) commit(origin, onMain.map((name) => `db/${name}`));
  git(work, "fetch", "-q", "origin");
  return check(work, "--dir", "db", "--base", "main");
}

test("P-9.1 a new number used on the default branch is a clash", () => {
  assertClash(checkPair(["0042_a.sql"], ["0042_b.sql"]), "0042_b.sql", "0042_a.sql", "main");
});

test("P-9.1 a clash on the second long-lived branch is found, and only --fetch brings it", () => {
  const { origin, work } = makeRepo();
  branchFrom(origin, "main", "staging", []);
  branchFrom(origin, "main", "release", []);
  git(work, "fetch", "-q", "origin");
  git(work, "branch", "-q", "release", "origin/release");
  branchFrom(work, "main", "feature", ["db/0042_b.sql"]);
  commit(origin, ["db/0042_a.sql"]);
  const args = ["--dir", "db", "--base", "main", "--branch", "staging", "--branch", "release"];

  const stale = check(work, ...args);
  assert.equal(stale.status, 0, stale.out);
  assertClash(check(work, ...args, "--fetch"), "0042_b.sql", "0042_a.sql", "release");
});

test("P-9.1 two entries of the built branch with one number are a clash on the head ref", () => {
  assertClash(checkPair([], ["0042_b.sql", "0042_c.sql"]), "0042_b.sql", "0042_c.sql", "HEAD");

  const { origin, work } = makeRepo(["db/0042_a.sql"]);
  git(work, "checkout", "-q", "-b", "feature");
  commit(work, ["db/0042_b.sql"]);
  git(origin, "rm", "-q", "db/0042_a.sql");
  commit(origin, ["db/0043_z.sql"]);
  git(work, "fetch", "-q", "origin");
  assertClash(check(work, "--dir", "db", "--base", "main"), "0042_b.sql", "0042_a.sql", "HEAD");
});

test("P-9.1 a clash only in the second folder is found", () => {
  const { origin, work } = makeRepo(["db/0001_init.sql", "jobs/0001_init.sql"]);
  branchFrom(work, "main", "feature", ["db/0002_b.sql", "jobs/0042_b.sql"]);
  commit(origin, ["jobs/0042_a.sql"]);
  git(work, "fetch", "-q", "origin");
  assertClash(check(work, "--dir", "db", "--dir", "jobs", "--base", "main"), "0042_b.sql", "0042_a.sql", "main");
});

test("P-9.2 free numbers, shared entries and up/down pairs are no clash", () => {
  const cases = [
    [[], ["0042_b.sql"]],
    [["0042_a.sql"], ["0042_a.sql"]],
    [["2026_01_01_120000_a.php"], ["2026_02_01_120000_b.php"]],
    [["V1.2__a.sql"], ["V1.3__b.sql"]],
    [[], ["7_x.up.sql", "7_x.down.sql"]],
    [["0042_a.sql"], ["../notes.txt"]],
  ];
  for (const [onMain, added] of cases) {
    const result = checkPair(onMain, added);
    assert.equal(result.status, 0, `${added}: ${result.out}`);
  }
});

test("P-9.3 an input that cannot be read is exit 2 with the reason", () => {
  const { work } = makeRepo();
  branchFrom(work, "main", "feature", ["db/0002_b.sql"]);
  const ok = ["--dir", "db", "--base", "main"];
  const control = check(work, ...ok);
  assert.equal(control.status, 0, control.out);

  const broken = [
    [["--dir", "db", "--base", "nosuchbase"], "branch nosuchbase cannot be read"],
    [[...ok, "--branch", "nosuchbranch"], "branch nosuchbranch cannot be read"],
    [["--dir", "nosuchfolder", "--base", "main"], "folder nosuchfolder is on none of the compared commits"],
    [[...ok, "--dir", "nosuchfolder"], "folder nosuchfolder is on none of the compared commits"],
  ];
  for (const [args, reason] of broken) {
    const result = check(work, ...args);
    assert.equal(result.status, 2, `${args.join(" ")}: ${result.out}`);
    assert.ok(result.out.includes(reason), result.out);
    assert.ok(!result.out.includes("no clash"), result.out);
  }

  git(work, "remote", "set-url", "origin", path.join(root, "gone"));
  const unfetched = check(work, ...ok, "--fetch");
  assert.equal(unfetched.status, 2, unfetched.out);
  assert.match(unfetched.out, /fetch of main from origin failed/);

  const unnumbered = checkPair([], ["add_table.sql"]);
  assert.equal(unnumbered.status, 2, unnumbered.out);
  assert.ok(unnumbered.out.includes("no new entry of db has a readable number: add_table.sql"), unnumbered.out);
});

test("P-9.4 leading zeros and a date with its time give the same number", () => {
  assertClash(checkPair(["0042_a.sql"], ["42_b.sql"]), "42_b.sql", "0042_a.sql", "main");
  assertClash(
    checkPair(["2026_01_01_120000_a.php"], ["2026_01_01_120000_b.php"]),
    "2026_01_01_120000_b.php",
    "2026_01_01_120000_a.php",
    "main",
  );
});

test("P-9.5 no run changes a working file, the index or a local branch", () => {
  const { origin, work } = makeRepo();
  branchFrom(origin, "main", "release", ["db/0002_a.sql"]);
  git(work, "fetch", "-q", "origin");
  branchFrom(work, "main", "feature", ["db/0002_b.sql"]);
  fs.writeFileSync(path.join(work, "db/0001_init.sql"), "edited\n");
  fs.writeFileSync(path.join(work, "untracked.txt"), "untracked\n");

  const state = () => ({
    edited: fs.readFileSync(path.join(work, "db/0001_init.sql"), "utf8"),
    untracked: fs.readFileSync(path.join(work, "untracked.txt"), "utf8"),
    head: fs.readFileSync(path.join(work, ".git/HEAD"), "utf8"),
    reflog: fs.readFileSync(path.join(work, ".git/logs/HEAD"), "utf8"),
    index: fs.readFileSync(path.join(work, ".git/index"), "base64"),
    branches: git(work, "for-each-ref", "refs/heads"),
  });
  const before = state();
  const run = (...args) => check(work, "--dir", "db", "--base", "main", "--fetch", ...args).status;

  for (const [args, status] of [[[], 0], [["--branch", "release"], 1], [["--branch", "nosuchbranch"], 2]]) {
    assert.equal(run(...args), status);
    assert.deepEqual(state(), before);
  }
});

test("P-9.7 --head names the commit that is checked, not the checkout", () => {
  const { origin, work } = makeRepo();
  branchFrom(work, "main", "integration", ["db/0042_b.sql"]);
  const head = git(work, "rev-parse", "HEAD");
  git(work, "checkout", "-q", "main");
  commit(origin, ["db/0042_a.sql"]);
  git(work, "fetch", "-q", "origin");
  assertClash(check(work, "--dir", "db", "--base", "main", "--head", head), "0042_b.sql", "0042_a.sql", "main");
});
