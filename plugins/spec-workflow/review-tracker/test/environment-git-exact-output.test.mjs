// server/environment.mjs reads git's answers exactly or not at all: one value per query, never trimmed or split, and an
// answer it cannot read back exactly (a newline in a path) fails closed. One test per call site the import reaches.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import cp from "node:child_process";
import path from "node:path";
import { tmpRoot, write, git, makeRepo } from "./helpers/realign.mjs";
import { recipeRoot, excludeRecipeDir, excludeFileOf, approvalFile, gitValue, AmbiguousGitOutput, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { importEnvironment } from "../bin/import-environment.mjs";

const root = tmpRoot("rt-env-git-exact-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const sink = () => { const c = []; return { write: (s) => { c.push(String(s)); return true; }, text: () => c.join("") }; };

// a main checkout at `name` (under root) with a linked worktree beside it
function mainWithLinked(name) {
  const main = makeRepo(root, name, { recipe: "none" });
  const linked = path.join(root, `${name.replace(/[^a-z]/g, "")}-linked`);
  git(main, "worktree", "add", "-q", "-b", "linked", linked);
  return { main: fs.realpathSync(main), linked };
}

test("gitValue keeps a value's own whitespace and refuses output with a second line or invalid UTF-8", (t) => {
  const outputs = [Buffer.from(" a b  \n"), Buffer.from("a\nb\n"), Buffer.from("a"), Buffer.from([0x61, 0xff, 0x0a]), Buffer.from("a\r\n")];
  t.mock.method(cp, "spawnSync", () => ({ status: 0, stdout: outputs.shift() }));
  assert.deepEqual(gitValue("/x", ["rev-parse"]), { value: " a b  " });
  for (let i = 0; i < 4; i++) assert.deepEqual(gitValue("/x", ["rev-parse"]), { ambiguous: true });
});

test("recipeRoot of a linked worktree whose main checkout path holds a newline throws instead of guessing (real git)", () => {
  const { linked } = mainWithLinked("main\ncheckout");
  assert.throws(() => recipeRoot(linked), AmbiguousGitOutput);
});

test("recipeRoot of a linked worktree keeps a main checkout path's trailing space (real git)", () => {
  const { main, linked } = mainWithLinked("trailing-space ");
  assert.equal(recipeRoot(linked), main);
});

test("recipeRoot asks git one query per call", (t) => {
  const calls = [];
  t.mock.method(cp, "spawnSync", (_cmd, args) => {
    calls.push(args.slice(2));
    return { status: 0, stdout: Buffer.from("/r/.git\n") };
  });
  t.mock.method(fs, "realpathSync", (p) => p);
  fs.realpathSync.native = (p) => p; // on the mock, which the restore drops
  assert.equal(recipeRoot("/r"), "/r");
  for (const c of calls) assert.equal(c.filter((a) => a.startsWith("--git-")).length, 1, `one query per call: ${c.join(" ")}`);
});

test("excludeRecipeDir appends its rule after the exclude file's own bytes, never re-encoding them (real git)", () => {
  const repo = makeRepo(root, "exclude-bytes", { recipe: "none" });
  const file = excludeFileOf(repo);
  const before = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a, 0x2f, 0x78]); // "# \xff\xfe\n/x", no final newline
  fs.writeFileSync(file, before);
  assert.equal(excludeRecipeDir(repo), true);
  assert.deepEqual(fs.readFileSync(file), Buffer.concat([before, Buffer.from(`\n/${RECIPE_DIR}/\n`)]));
});

test("an exclude path git cannot report exactly refuses the import before the recipe is written", (t) => {
  const target = "/fixture/target";
  const source = "/fixture/source";
  const writes = [];
  t.mock.method(cp, "spawnSync", (_cmd, [, dir, op, ...args]) => {
    let out = "";
    if (op === "rev-parse" && args.includes("--git-path")) out = `${dir}/.git/info\nexclude\n`;
    else if (op === "rev-parse") out = `${dir}/.git\n`;
    else if (op === "symbolic-ref") out = args.includes("--short") ? "main\n" : "refs/heads/main\n";
    else if (op === "rev-list") out = `${"b".repeat(40)}\n`;
    else return { status: 1, stdout: Buffer.alloc(0) };
    return { status: 0, stdout: Buffer.from(out) };
  });
  t.mock.method(fs, "realpathSync", (p) => p);
  fs.realpathSync.native = (p) => p; // on the mock, which the restore drops
  t.mock.method(fs, "existsSync", () => false);
  t.mock.method(fs, "lstatSync", (p) => {
    if (p === `${source}/.spec-ralph`) return { isDirectory: () => true, isSymbolicLink: () => false };
    if (p === `${source}/.spec-ralph/${RECIPE_FILE}`) return { isFile: () => true, isSymbolicLink: () => false };
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
  t.mock.method(fs, "readFileSync", () => Buffer.from('{"base_branch":"dev"}'));
  for (const fn of ["mkdirSync", "writeFileSync", "linkSync", "unlinkSync"]) t.mock.method(fs, fn, (...a) => { writes.push([fn, ...a]); });
  const err = sink();
  const code = importEnvironment({ argv: [target, "--from", source], stdout: sink(), stderr: err, env: { REVIEW_TRACKER_STATE_DIR: "/fixture/state" } });
  assert.equal(code, 1, err.text());
  assert.match(err.text(), /cannot be read exactly/);
  assert.deepEqual(writes, []);
});

test("the import refuses, writing nothing, when the target is a linked worktree of a main checkout whose path holds a newline (real git)", () => {
  const { linked } = mainWithLinked("import\nmain");
  const source = makeRepo(root, "import-source", { recipe: "none" });
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), '{"base_branch":"main"}\n');
  const err = sink();
  const code = importEnvironment({ argv: [linked, "--from", source], stdout: sink(), stderr: err, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") } });
  assert.equal(code, 1, err.text());
  assert.equal(fs.existsSync(path.join(linked, RECIPE_DIR)), false);
  assert.equal(fs.existsSync(path.join(root, "import\nmain", RECIPE_DIR)), false);
});

test("the missing-secret-file report stats only paths under the target, whatever the source's entries say", (t) => {
  const target = "/fixture/t";
  const source = "/fixture/s";
  const stats = [];
  t.mock.method(cp, "spawnSync", (_cmd, [, dir, op, ...args]) => {
    let out = "";
    if (op === "rev-parse" && args.includes("--git-path")) out = `${dir}/.git/info/exclude\n`;
    else if (op === "rev-parse") out = `${dir}/.git\n`;
    else if (op === "symbolic-ref") out = args.includes("--short") ? "main\n" : "refs/heads/main\n";
    else if (op === "rev-list") out = `${"c".repeat(40)}\n`;
    else if (op === "check-ignore") out = "";
    else return { status: 1, stdout: Buffer.alloc(0) };
    return { status: 0, stdout: Buffer.from(out) };
  });
  t.mock.method(fs, "realpathSync", (p) => p);
  fs.realpathSync.native = (p) => p; // on the mock, which the restore drops
  t.mock.method(fs, "existsSync", () => false);
  t.mock.method(fs, "lstatSync", (p) => {
    stats.push(p);
    if (p === `${source}/.spec-ralph`) return { isDirectory: () => true, isSymbolicLink: () => false };
    if (p === `${source}/.spec-ralph/${RECIPE_FILE}`) return { isFile: () => true, isSymbolicLink: () => false };
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
  const secrets = ["../outside", "/abs/secret", "a/../../up", "a/../b", "./c", "d\\..\\..\\e"];
  t.mock.method(fs, "readFileSync", () => Buffer.from(JSON.stringify({ base_branch: "dev", secret_files: secrets })));
  for (const fn of ["mkdirSync", "writeFileSync", "linkSync", "unlinkSync"]) t.mock.method(fs, fn, () => {});
  const err = sink();
  const code = importEnvironment({ argv: [target, "--from", source], stdout: sink(), stderr: err, env: { REVIEW_TRACKER_STATE_DIR: "/fixture/state" } });
  assert.equal(code, 0, err.text());
  // The import's own guards inspect exactly these state paths: the state dir, its imports dir and the source's approval
  // record (computed as the import computes it). Nothing else under the state dir is exempt, so a probe at a path derived
  // from a secret entry (say <state>/b) fails the test.
  const stateDir = "/fixture/state";
  const guardPaths = [stateDir, `${stateDir}/imports`, approvalFile(stateDir, source, { resolved: true })];
  assert.deepEqual(stats.filter((p) => !p.startsWith(`${target}/`) && !p.startsWith(`${source}/.spec-ralph`) && !guardPaths.includes(p)), []);
  // The target-side probes of the missing-secret report are exactly the normalised entries that stay under the target.
  const probes = stats.filter((p) => p.startsWith(`${target}/`) && p !== `${target}/.spec-ralph` && !p.startsWith(`${target}/.spec-ralph/`) && !p.startsWith(`${target}/.git/`));
  assert.deepEqual(probes, [`${target}/b`, `${target}/c`]);
});
