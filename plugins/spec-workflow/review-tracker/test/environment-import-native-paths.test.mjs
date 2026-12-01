// One test per call site the "decide everything before changing anything, resolve paths as the OS does" rule touched:
// recipeRoot and stateRoot (server/environment.mjs nativePath), excludeFileOf, excludeRecipeDir's write, the importer's
// exclude precheck, its write-failure undo and its exclude-failure undo.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import cp from "node:child_process";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { approvalFile, excludeFileOf, excludeRecipeDir, recipeRoot } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

const RECIPE = path.join(".spec-ralph", "environment.json");
const sink = () => {
  const chunks = [];
  return { write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join("") };
};

// a source with a recipe and a clone of it as the target, under a fresh dir in the cwd (the reproductions' layout)
function fixture(t, prefix) {
  const root = fs.mkdtempSync(path.join(process.cwd(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE), recipeFor());
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  return { root, source, target, stateDir: path.join(root, "state") };
}
const run = (f, extra = {}) => {
  const out = sink();
  const err = sink();
  const code = importEnvironment({ argv: [f.target, "--from", f.source], stdout: out, stderr: err, env: { REVIEW_TRACKER_STATE_DIR: f.stateDir }, ...extra });
  return { code, out: out.text(), err: err.text() };
};

test("recipeRoot resolves a symlink followed by .. as the OS does", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".native-root-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const wrong = makeRepo(root, "wrong", { recipe: "none" });
  const intended = makeRepo(root, "intended", { recipe: "none" });
  fs.mkdirSync(path.join(intended, "child"));
  fs.symlinkSync(path.join(intended, "child"), path.join(wrong, "jump"), "dir");
  const arg = `${wrong}${path.sep}jump${path.sep}..`;
  assert.equal(recipeRoot(arg), fs.realpathSync.native(intended));
});

test("approvalFile under a state dir spelled with a symlink followed by .. lands where the OS resolves it", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".native-state-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // the checkout is its own repository, so the test does not depend on the working directory lying inside one
  const repo = makeRepo(root, "repo", { recipe: "none" });
  const real = path.join(root, "real");
  fs.mkdirSync(path.join(real, "inner"), { recursive: true });
  fs.mkdirSync(path.join(root, "decoy"));
  fs.symlinkSync(path.join(real, "inner"), path.join(root, "decoy", "jump"), "dir");
  const stateDir = `${root}${path.sep}decoy${path.sep}jump${path.sep}..`;
  const file = approvalFile(stateDir, repo);
  assert.equal(path.dirname(file), path.join(real, "environments"));
});

test("a state dir with .. after a directory that does not exist is refused, not collapsed onto the existing parent", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".native-missing-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = makeRepo(root, "repo", { recipe: "none" });
  const stateDir = `${root}${path.sep}missing${path.sep}..${path.sep}state`;
  assert.throws(() => fs.realpathSync.native(`${root}${path.sep}missing${path.sep}..`), { code: "ENOENT" });
  assert.throws(() => approvalFile(stateDir, repo), { code: "ENOENT" });
});

test("excludeFileOf resolves git's exclude path as the OS does and refuses a path git did not print as absolute", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".native-exclude-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const wrong = path.join(root, "wrong");
  const intended = path.join(root, "intended");
  fs.mkdirSync(wrong);
  fs.mkdirSync(path.join(intended, "child"), { recursive: true });
  fs.mkdirSync(path.join(intended, "info"));
  fs.symlinkSync(path.join(intended, "child"), path.join(wrong, "jump"), "dir");
  let printed = `${wrong}/jump/../info/exclude\n`;
  t.mock.method(cp, "spawnSync", () => ({ status: 0, stdout: Buffer.from(printed) }));
  assert.equal(excludeFileOf(root), path.join(fs.realpathSync.native(intended), "info", "exclude"));
  printed = "relative/info/exclude\n";
  assert.throws(() => excludeFileOf(root), { name: "AmbiguousGitOutput" });
});

test("excludeRecipeDir whose write fails leaves the exclude file's bytes as they were", (t) => {
  const f = fixture(t, ".native-exclude-write-");
  const exclude = fs.realpathSync.native(path.join(f.target, ".git", "info", "exclude"));
  const before = fs.readFileSync(exclude);
  const orig = fs.writeFileSync;
  // a write that truncates and then fails partway, wherever excludeRecipeDir points it
  t.mock.method(fs, "writeFileSync", function (file, data, ...rest) {
    orig.call(this, file, Buffer.alloc(0), ...rest);
    throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  });
  assert.throws(() => excludeRecipeDir(f.target), { code: "ENOSPC" });
  t.mock.restoreAll();
  assert.deepEqual(fs.readFileSync(exclude), before);
  assert.deepEqual(fs.readdirSync(path.dirname(exclude)).filter((n) => n.endsWith(".tmp")), []);
});

test("an exclude file this process cannot write refuses the import before the recipe is written", (t) => {
  const f = fixture(t, ".native-exclude-ro-");
  const exclude = path.join(f.target, ".git", "info", "exclude");
  const before = fs.readFileSync(exclude);
  fs.chmodSync(exclude, 0o444);
  t.after(() => { try { fs.chmodSync(exclude, 0o644); } catch {} });
  // a root process can write a 0444 file, so the OS's answer for this file is stated outright: the same condition for any uid
  const access = fs.accessSync;
  t.mock.method(fs, "accessSync", function (file, ...rest) {
    if (String(file) === exclude || String(file) === fs.realpathSync.native(exclude)) throw Object.assign(new Error(`EACCES: permission denied, access '${file}'`), { code: "EACCES" });
    return access.call(this, file, ...rest);
  });
  const r = run(f);
  t.mock.restoreAll();
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /exclude file .* cannot be updated: .* is not readable and writable/);
  assert.equal(fs.existsSync(path.join(f.target, ".spec-ralph")), false);
  assert.deepEqual(fs.readFileSync(exclude), before);
});

test("a recipe write that fails leaves no recipe, temp file or created directory", (t) => {
  const f = fixture(t, ".native-write-");
  t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); });
  const r = run(f);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /could not be written .*EPERM/);
  assert.equal(fs.existsSync(path.join(f.target, ".spec-ralph")), false);
});

test("an exclude update that fails after the precheck removes the recipe it wrote and the directory it created", (t) => {
  const f = fixture(t, ".native-undo-");
  const exclude = fs.realpathSync.native(path.join(f.target, ".git", "info", "exclude"));
  const before = fs.readFileSync(exclude);
  const orig = fs.renameSync;
  t.mock.method(fs, "renameSync", function (from, to, ...rest) {
    if (to === exclude) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    return orig.call(this, from, to, ...rest);
  });
  const r = run(f);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /could not be updated \(ENOSPC\); the recipe written was removed/);
  assert.equal(fs.existsSync(path.join(f.target, ".spec-ralph")), false);
  assert.deepEqual(fs.readFileSync(exclude), before);
});
