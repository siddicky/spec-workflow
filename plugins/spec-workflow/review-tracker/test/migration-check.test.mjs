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

test("P-9.1 P-9.3 P-9.5 the repo, branches and folders that were named are the ones read", async (t) => {
  const named = ["--dir", "db", "--base", "main"];
  const repoWithFeature = () => {
    const repos = makeRepo();
    branchFrom(repos.work, "main", "feature", ["db/0042_b.sql"]);
    return repos;
  };
  const rows = [
    ["P-9.3 a tag is not a branch", 2, /branch release cannot be read/, () => {
      const { work } = repoWithFeature();
      git(work, "tag", "release", "main");
      return check(work, ...named, "--branch", "release");
    }],
    ["P-9.1 a branch that only the local repo has is compared", 1, /0042_a\.sql on release/, () => {
      const { work } = repoWithFeature();
      branchFrom(work, "main", "release", ["db/0042_a.sql"]);
      return check(work, ...named, "--branch", "release", "--head", "feature");
    }],
    ["P-9.1 a branch is compared also when a tag has its name", 1, /0042_a\.sql on release/, () => {
      const { work } = repoWithFeature();
      git(work, "tag", "release", "main");
      branchFrom(work, "main", "release", ["db/0042_a.sql"]);
      return check(work, ...named, "--branch", "release", "--head", "feature");
    }],
    ["P-9.3 HEAD is not a branch name", 2, /--base "HEAD" is not a branch name/, () => check(repoWithFeature().work, "--dir", "db", "--base", "HEAD")],
    ["P-9.3 an empty folder is refused", 2, /--dir "" is empty/, () => check(repoWithFeature().work, ...named, "--dir", "")],
    ["P-9.3 a folder inside the checkout is not the repo", 2, /is not the root of a checkout/, () => check(path.join(repoWithFeature().work, "db"), ...named)],
    ["P-9.3 an inherited GIT_DIR does not choose the repo", 1, /0042_b\.sql \(new\) and 0042_a\.sql/, () => {
      const { origin, work } = repoWithFeature();
      commit(origin, ["db/0042_a.sql"]);
      git(work, "fetch", "-q", "origin");
      gitEnv.GIT_DIR = path.join(origin, ".git");
      try {
        return check(work, ...named);
      } finally {
        delete gitEnv.GIT_DIR;
      }
    }],
    ["P-9.1 migrations in the repo root are compared", 1, /7_b\.sql \(new\) and 7_a\.sql/, () => {
      const { origin, work } = makeRepo();
      branchFrom(work, "main", "feature", ["7_b.sql"]);
      commit(origin, ["7_a.sql"]);
      git(work, "fetch", "-q", "origin");
      return check(work, "--dir", ".", "--base", "main");
    }],
    ["P-9.5 a fetch leaves FETCH_HEAD", 0, /no clash/, () => {
      const { origin, work } = repoWithFeature();
      git(work, "fetch", "-q", "origin", "main");
      const fetchHead = () => fs.readFileSync(path.join(work, ".git/FETCH_HEAD"), "utf8");
      const before = fetchHead();
      commit(origin, ["db/0002_main.sql"]);
      const result = check(work, ...named, "--fetch");
      assert.equal(git(work, "rev-parse", "refs/remotes/origin/main"), git(origin, "rev-parse", "main"));
      assert.equal(fetchHead(), before);
      return result;
    }],
    ["P-9.5 a fetch leaves the HEAD reflog when maintenance is due", 0, /no clash/, () => {
      gitEnv.GIT_AUTHOR_DATE = gitEnv.GIT_COMMITTER_DATE = "2000-01-01T00:00:00Z";
      try {
        const { origin, work } = makeRepo();
        git(work, "repack", "-adq");
        branchFrom(work, "main", "feature", ["db/0002_b.sql"]);
        git(work, "repack", "-dq");
        commit(origin, ["db/0003_main.sql"]);
        for (const setting of ["maintenance.strategy=gc", "maintenance.autoDetach=false", "gc.autoDetach=false", "gc.autoPackLimit=1", "gc.reflogExpire=2001-01-01T00:00:00Z"]) {
          git(work, "config", ...setting.split("="));
        }
        const reflog = () => git(work, "reflog", "show", "--format=%H %gs", "HEAD");
        const before = reflog();
        assert.match(before, /0002_b\.sql/);
        assert.ok(fs.readdirSync(path.join(work, ".git/objects/pack")).filter((file) => file.endsWith(".pack")).length > 1);
        const result = check(work, ...named, "--fetch");
        assert.equal(git(work, "rev-parse", "refs/remotes/origin/main"), git(origin, "rev-parse", "main"));
        assert.equal(reflog(), before);
        return result;
      } finally {
        delete gitEnv.GIT_AUTHOR_DATE;
        delete gitEnv.GIT_COMMITTER_DATE;
      }
    }],
  ];
  for (const [name, status, said, run] of rows) {
    await t.test(name, () => {
      const result = run();
      assert.equal(result.status, status, result.out);
      assert.match(result.out, said);
    });
  }
});
