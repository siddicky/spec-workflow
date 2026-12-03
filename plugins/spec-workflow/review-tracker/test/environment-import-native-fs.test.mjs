// One test per call site of server/native-fs.mjs (nativePath, readIfExists) in the import: the rule is that the import
// decides everything before it changes anything, resolves every path the way the OS does, and fails closed on any error
// other than "does not exist" (ENOENT).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { approvalFile, excludeRecipeDir, recipeRoot, recordApproval, stateDirFor } from "../server/environment.mjs";
import { nativePath, readIfExists } from "../server/native-fs.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

const RECIPE = path.join(".spec-ralph", "environment.json");
const sink = () => {
  const chunks = [];
  return { write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join("") };
};
const eacces = (what) => Object.assign(new Error(`${what}: permission denied`), { code: "EACCES" });

function fixture(t, prefix) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), prefix)));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE), recipeFor());
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  return { root, source, target, stateDir: path.join(root, "state"), exclude: path.join(target, ".git", "info", "exclude") };
}
const run = (f, env = { REVIEW_TRACKER_STATE_DIR: f.stateDir }) => {
  const out = sink();
  const err = sink();
  const code = importEnvironment({ argv: [f.target, "--from", f.source], stdout: out, stderr: err, env });
  return { code, out: out.text(), err: err.text() };
};
const recipeExists = (f) => fs.existsSync(path.join(f.target, RECIPE));
// a symlink followed by "..": the OS names the link target's parent ("intended"), a lexical join names "decoy"
function jump(root) {
  const intended = path.join(root, "intended");
  const decoy = path.join(root, "decoy");
  fs.mkdirSync(path.join(intended, "child"), { recursive: true });
  fs.mkdirSync(decoy);
  fs.symlinkSync(path.join(intended, "child"), path.join(decoy, "jump"), "dir");
  return { intended, decoy, spelled: `${decoy}/jump/..` };
}

// ---- the helper itself

test("nativePath walks up only on ENOENT and throws any other error", (t) => {
  const f = fixture(t, ".nfs-helper-");
  const { intended, spelled } = jump(f.root);
  assert.equal(nativePath(spelled), intended);
  assert.equal(nativePath(`${spelled}/missing/x`), path.join(intended, "missing", "x"));
  assert.throws(() => nativePath(`${spelled}/missing`, { mustExist: true }), { code: "ENOENT" });
  const blocked = path.join(f.root, "blocked");
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, "native", (p, ...a) => {
    if (p === blocked) throw eacces(p);
    return native(p, ...a);
  });
  assert.throws(() => nativePath(path.join(blocked, "x")), { code: "EACCES" });
});

test("readIfExists returns null only for ENOENT and throws any other error", (t) => {
  const f = fixture(t, ".nfs-read-");
  assert.equal(readIfExists(path.join(f.root, "nope")), null);
  assert.throws(() => readIfExists(f.root), { code: "EISDIR" });
});

// ---- call sites

test("stateDirFor resolves XDG_STATE_HOME natively (no lexical join before resolution)", (t) => {
  const f = fixture(t, ".nfs-xdg-");
  const { intended, spelled } = jump(f.root);
  assert.equal(stateDirFor({ XDG_STATE_HOME: spelled }), path.join(intended, "review-tracker"));
});

test("stateDirFor resolves REVIEW_TRACKER_STATE_DIR natively", (t) => {
  const f = fixture(t, ".nfs-rtsd-");
  const { intended, spelled } = jump(f.root);
  assert.equal(stateDirFor({ REVIEW_TRACKER_STATE_DIR: `${spelled}/state` }), path.join(intended, "state"));
});

test("stateDirFor resolves HOME natively", (t) => {
  const f = fixture(t, ".nfs-home-");
  const { intended, spelled } = jump(f.root);
  assert.equal(stateDirFor({ HOME: spelled }), path.join(intended, ".local", "state", "review-tracker"));
});

test("an approval record under a REVIEW_TRACKER_STATE_DIR spelled with a symlink and .. blocks import", (t) => {
  const f = fixture(t, ".nfs-record-");
  const { intended, spelled } = jump(f.root);
  write(path.join(f.target, RECIPE), recipeFor());
  recordApproval(path.join(intended, "state"), f.target);
  fs.unlinkSync(path.join(f.target, RECIPE));
  const r = run(f, { REVIEW_TRACKER_STATE_DIR: `${spelled}/state` });
  assert.deepEqual({ code: r.code, recipe: recipeExists(f) }, { code: 1, recipe: false }, r.err);
});

test("a state dir the OS cannot resolve (EACCES) refuses the import", (t) => {
  const f = fixture(t, ".nfs-state-eacces-");
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, "native", (p, ...a) => {
    if (String(p).startsWith(f.stateDir)) throw eacces(p);
    return native(p, ...a);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.deepEqual({ code: r.code, recipe: recipeExists(f) }, { code: 1, recipe: false }, r.err);
});

test("an approval record path that cannot be checked (EACCES, existsSync says false) refuses the import", (t) => {
  const f = fixture(t, ".nfs-record-eacces-");
  fs.mkdirSync(path.join(f.stateDir, "environments"), { recursive: true });
  const record = approvalFile(f.stateDir, f.target);
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, "native", (p, ...a) => {
    if (p === record) throw eacces(p);
    return native(p, ...a);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.deepEqual({ code: r.code, recipe: recipeExists(f) }, { code: 1, recipe: false }, r.err);
});

test("a target argument the OS cannot resolve (EACCES) refuses the import", (t) => {
  const f = fixture(t, ".nfs-arg-");
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, "native", (p, ...a) => {
    if (p === f.target) throw eacces(p);
    return native(p, ...a);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.deepEqual({ code: r.code, recipe: recipeExists(f) }, { code: 1, recipe: false }, r.err);
});

test("recipeRoot throws an error other than ENOENT instead of walking up to a parent", (t) => {
  const f = fixture(t, ".nfs-root-");
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, "native", (p, ...a) => {
    if (p === f.target) throw eacces(p);
    return native(p, ...a);
  });
  assert.throws(() => recipeRoot(f.target), { code: "EACCES" });
});

test("a target recipe path that cannot be checked (lstat EACCES) refuses the import", (t) => {
  const f = fixture(t, ".nfs-lstat-");
  const target = path.join(f.target, RECIPE);
  const lstat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (p, ...a) => {
    if (p === target) throw eacces(p);
    return lstat(p, ...a);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.deepEqual({ code: r.code, recipe: recipeExists(f) }, { code: 1, recipe: false }, r.err);
});

test("excludeRecipeDir throws on an exclude read error other than ENOENT and leaves the file as it was", (t) => {
  const f = fixture(t, ".nfs-exclude-direct-");
  const before = Buffer.from("/local-only/\n");
  fs.writeFileSync(f.exclude, before);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (p, ...a) => {
    if (p === f.exclude) throw Object.assign(new Error("read failed"), { code: "EIO" });
    return read(p, ...a);
  });
  assert.throws(() => excludeRecipeDir(f.target), { code: "EIO" });
  t.mock.restoreAll();
  assert.deepEqual(fs.readFileSync(f.exclude), before);
});

test("an exclude read error refuses the import before the recipe is written", (t) => {
  const f = fixture(t, ".nfs-exclude-pre-");
  const before = Buffer.from("/local-only/\n");
  fs.writeFileSync(f.exclude, before);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (p, ...a) => {
    if (p === f.exclude) throw Object.assign(new Error("read failed"), { code: "EIO" });
    return read(p, ...a);
  });
  const link = t.mock.method(fs, "linkSync");
  const writes = t.mock.method(fs, "writeFileSync");
  const r = run(f);
  const linked = link.mock.callCount();
  const written = writes.mock.callCount();
  t.mock.restoreAll();
  assert.deepEqual({ code: r.code, recipe: recipeExists(f), linked, written, exclude: fs.readFileSync(f.exclude) },
    { code: 1, recipe: false, linked: 0, written: 0, exclude: before }, r.err);
});

test("a source recipe read error other than ENOENT refuses the import", (t) => {
  const f = fixture(t, ".nfs-source-read-");
  const sourceRecipe = path.join(f.source, RECIPE);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (p, ...a) => {
    if (p === sourceRecipe) throw Object.assign(new Error("read failed"), { code: "EIO" });
    return read(p, ...a);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.deepEqual({ code: r.code, recipe: recipeExists(f), says: /cannot be read \(EIO\)/.test(r.err) },
    { code: 1, recipe: false, says: true }, r.err);
});
