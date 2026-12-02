// The import reads every input once, decides from that one snapshot, and only then writes; any outcome other than a clean
// success or a clean "does not exist" (ENOENT, or the "not found" exit git documents for that query) is a refusal.
// One test per git or fs call reachable from importEnvironment that used to read a failure as a negative answer, or read an
// input again after the decision.
import { test } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

const RECIPE = ".spec-ralph/environment.json";

function fixture(t, recipe = recipeFor()) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".import-snapshot-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  write(path.join(source, RECIPE), recipe);
  git(root, "clone", "-q", source, target);
  const exclude = path.join(target, ".git", "info", "exclude");
  return { root, source, target, exclude, before: fs.readFileSync(exclude) };
}

function run(f) {
  let out = "";
  let err = "";
  const code = importEnvironment({
    argv: [f.target, "--from", f.source],
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
    env: { REVIEW_TRACKER_STATE_DIR: path.join(f.root, "state") },
  });
  return { code, out, err };
}

// a git query in the target that exits 128 with this stderr, every other call real
function failGit(t, f, match) {
  const spawn = cp.spawnSync;
  t.mock.method(cp, "spawnSync", (command, args, options) => {
    if (command === "git" && args[1] === f.target && match(args.slice(2))) {
      return { status: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: simulated git failure\n") };
    }
    return spawn(command, args, options);
  });
}

function assertRefusedUnchanged(f, r) {
  assert.equal(r.code, 1, r.err);
  assert.equal(fs.existsSync(path.join(f.target, RECIPE)), false, "no recipe installed");
  assert.equal(fs.existsSync(path.join(f.target, ".spec-ralph")), false, "no recipe directory left behind");
  assert.deepEqual(fs.readFileSync(f.exclude), f.before, "the exclude file is unchanged");
}

test("rev-parse --git-dir exiting 128 in the target refuses with git's stderr (not read as 'not a linked worktree')", (t) => {
  const f = fixture(t);
  failGit(t, f, (a) => a[0] === "rev-parse" && a.includes("--git-dir"));
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /simulated git failure/);
});

test("rev-parse --git-common-dir exiting 128 in the target refuses with git's stderr", (t) => {
  const f = fixture(t);
  failGit(t, f, (a) => a[0] === "rev-parse" && a.includes("--git-common-dir"));
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /simulated git failure/);
});

test("symbolic-ref --short exiting 128 refuses with git's stderr, not as a detached HEAD", (t) => {
  const f = fixture(t);
  failGit(t, f, (a) => a[0] === "symbolic-ref" && a.includes("--short"));
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /simulated git failure/);
  assert.doesNotMatch(r.err, /detached HEAD/);
});

test("the full symbolic-ref exiting 128 refuses with git's stderr", (t) => {
  const f = fixture(t);
  failGit(t, f, (a) => a[0] === "symbolic-ref" && !a.includes("--short"));
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /simulated git failure/);
});

test("rev-list --max-parents=0 exiting 128 refuses with git's stderr, not as unrelated checkouts", (t) => {
  const f = fixture(t);
  failGit(t, f, (a) => a[0] === "rev-list");
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /simulated git failure/);
  assert.doesNotMatch(r.err, /share no root commit/);
});

test("check-ignore exiting 128 refuses before writing (not read as 'not ignored' or 'ignored')", (t) => {
  const f = fixture(t);
  failGit(t, f, (a) => a[0] === "check-ignore");
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /simulated git failure/);
});

test("rev-parse --git-path info/exclude exiting 128 refuses before writing (not read as 'no exclude file')", (t) => {
  const f = fixture(t);
  failGit(t, f, (a) => a[0] === "rev-parse" && a.includes("--git-path"));
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /simulated git failure/);
});

test("a successful import reads the exclude file once, before the recipe is linked, and writes the rule after its bytes", (t) => {
  const f = fixture(t);
  const before = Buffer.from("/local-only/");
  fs.writeFileSync(f.exclude, before);
  const events = [];
  const read = fs.readFileSync;
  const link = fs.linkSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === f.exclude) events.push("read-exclude");
    return read(file, ...args);
  });
  t.mock.method(fs, "linkSync", (from, to) => {
    if (to === path.join(f.target, RECIPE)) events.push("link-recipe");
    return link(from, to);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(events, ["read-exclude", "link-recipe"]);
  assert.deepEqual(fs.readFileSync(f.exclude), Buffer.from("/local-only/\n/.spec-ralph/\n"));
});

test("an lstat error other than ENOENT on a target secret file refuses before writing (not reported as missing)", (t) => {
  const f = fixture(t, recipeFor({ secret_files: [".env"] }));
  const secret = path.join(f.target, ".env");
  const lstat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (p, ...args) => {
    if (p === secret) throw Object.assign(new Error("lstat failed"), { code: "EIO" });
    return lstat(p, ...args);
  });
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.match(r.err, /EIO/);
});

test("an lstat error other than ENOENT on the target's .spec-ralph directory refuses before writing", (t) => {
  const f = fixture(t);
  const dir = path.join(f.target, ".spec-ralph");
  const lstat = fs.lstatSync;
  const writes = [];
  t.mock.method(fs, "lstatSync", (p, ...args) => {
    if (p === dir) throw Object.assign(new Error("lstat failed"), { code: "EIO" });
    return lstat(p, ...args);
  });
  const mkdir = fs.mkdirSync;
  t.mock.method(fs, "mkdirSync", (p, ...args) => { writes.push(p); return mkdir(p, ...args); });
  const r = run(f);
  t.mock.restoreAll();
  assertRefusedUnchanged(f, r);
  assert.deepEqual(writes, []);
  assert.match(r.err, /EIO/);
});

test("an exclude write that fails and a recipe removal that fails is reported as not removed, never as removed", (t) => {
  const f = fixture(t);
  const final = path.join(f.target, RECIPE);
  const rename = fs.renameSync;
  const unlink = fs.unlinkSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === f.exclude) throw Object.assign(new Error("rename failed"), { code: "EIO" });
    return rename(from, to);
  });
  t.mock.method(fs, "unlinkSync", (p) => {
    if (p === final) throw Object.assign(new Error("unlink failed"), { code: "EPERM" });
    return unlink(p);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.equal(r.code, 1, r.err);
  assert.equal(fs.existsSync(final), true, "the simulated unlink failure left the recipe");
  assert.match(r.err, /could not be removed \(EPERM\)/);
  assert.doesNotMatch(r.err, /the recipe written was removed/);
  assert.deepEqual(fs.readFileSync(f.exclude), f.before, "the exclude file is unchanged");
});
