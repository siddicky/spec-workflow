// bin/import-environment.mjs: copying a recipe from another checkout of the same repository (plan recipe-import, step 1).
// Every directory is under os.tmpdir() (tmpRoot); each test has its own state dir. In-process unless a pin says otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import cp from "node:child_process";
import path from "node:path";
import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, git, makeRepo, recipeFor, installFakeDocker } from "./helpers/realign.mjs";
import { childEnv } from "./helpers/node-report.mjs";
import { approvedRecipe, recordApproval, approvalFile, recipeRoot, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { importEnvironment } from "../bin/import-environment.mjs";
import { approveEnvironment } from "../bin/approve-environment.mjs";
import { checkEnvironment } from "../bin/check-environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMPORT_CLI = path.join(HERE, "..", "bin", "import-environment.mjs");
const root = tmpRoot("rt-env-import-");
const originalPath = process.env.PATH;
const dock = installFakeDocker(root, {});
test.after(() => { process.env.PATH = originalPath; fs.rmSync(root, { recursive: true, force: true }); });

let seq = 0;
const uniq = (name) => `${name}-${++seq}`;
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const recipeFile = (repo) => path.join(repo, RECIPE_DIR, RECIPE_FILE);
const newState = () => { const d = path.join(root, uniq("state")); fs.mkdirSync(d, { recursive: true }); return d; };

// The P-1.1 source text: 4-space indentation, base_branch as the third key, a trailing newline.
const P11 = (() => {
  const r = recipeFor();
  const ordered = { version: r.version, setup_cmds: r.setup_cmds, base_branch: "main", compose: r.compose, services: r.services, tools: r.tools, secret_files: r.secret_files };
  return JSON.stringify(ordered, null, 4) + "\n";
})();

// A source checkout on `main` holding `recipeText` as its recipe (null: no recipe); approved in stateDir when asked.
function makeSource(name, { recipeText = P11, files = {}, stateDir = null, approve = false } = {}) {
  const repo = makeRepo(root, uniq(name), { recipe: "none", files });
  if (recipeText !== null) write(recipeFile(repo), recipeText);
  if (approve) recordApproval(stateDir, repo);
  return repo;
}
// A clone of `source` on a new branch
function cloneOf(source, name, branch = "feature") {
  const clone = path.join(root, uniq(name));
  cp.execFileSync("git", ["clone", "-q", source, clone], { stdio: "ignore" });
  git(clone, "config", "user.email", "fixture@localhost");
  git(clone, "config", "user.name", "fixture");
  if (branch) git(clone, "checkout", "-q", "-b", branch);
  return clone;
}

const sink = () => { const c = []; return { write: (s) => { c.push(String(s)); return true; }, text: () => c.join("") }; };
function runImport(target, source, stateDir) {
  const out = sink();
  const err = sink();
  const code = importEnvironment({ argv: [target, "--from", source], stdout: out, stderr: err, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir } });
  return { code, out: out.text(), err: err.text() };
}

// every file of a directory tree -> {relative path: sha256}
function treeMap(dir) {
  const out = {};
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = e.isSymbolicLink() ? `link:${fs.readlinkSync(p)}` : sha256(fs.readFileSync(p));
    }
  };
  walk(dir);
  return out;
}
const excludeOf = (repo) => path.join(repo, ".git", "info", "exclude");
const readOrNull = (p) => { try { return fs.readFileSync(p); } catch { return null; } };
// the state of a target recipe path, by lstat: absent, a file's bytes, or a symlink and its target
function pathState(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return { kind: "absent" }; }
  if (st.isSymbolicLink()) return { kind: "symlink", to: fs.readlinkSync(p) };
  return { kind: "file", sha: sha256(fs.readFileSync(p)) };
}
// what a refusal must leave as it was
const snapshot = (target, stateDir) => ({ recipe: pathState(recipeFile(target)), exclude: readOrNull(excludeOf(target))?.toString("utf8") ?? null, state: treeMap(stateDir) });
const noRecordFor = (stateDir, repo) => !fs.existsSync(approvalFile(stateDir, repo))
  && !(fs.existsSync(path.join(stateDir, "environments")) && fs.readdirSync(path.join(stateDir, "environments")).includes(`${sha256(recipeRoot(repo))}.json`));
const statusOf = (repo, ...extra) => cp.execFileSync("git", ["--no-optional-locks", "-C", repo, "status", "--porcelain", ...extra], { encoding: "utf8" });

async function approveWith(repo, stateDir, typed) {
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const out = sink();
  const err = sink();
  const p = approveEnvironment({ argv: [repo], stdin, stdout: out, stderr: err, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir } });
  stdin.end(`${typed}\n`);
  return { code: await p, out: out.text(), err: err.text() };
}
async function check(argv, stateDir) {
  const stdout = new PassThrough();
  const chunks = [];
  stdout.on("data", (c) => chunks.push(c));
  const code = await checkEnvironment({ argv, stdout, stderr: sink(), env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir } });
  const text = Buffer.concat(chunks).toString("utf8");
  return { code, json: text ? JSON.parse(text) : null };
}
const fileSha = (repo) => sha256(fs.readFileSync(recipeFile(repo)));

// ---- spies over the default fs object, fs.promises and child_process.spawnSync (P-5.3, P-5.4)

function spyAll() {
  const calls = [];
  const restore = [];
  const callerOf = () => (new Error().stack.split("\n")[3] ?? "");
  // the frames below the spied call: every git process starts in environment.mjs gitExact (the one spawn site), so the
  // command that asked for it is found further down the stack
  const stackOf = () => new Error().stack.split("\n").slice(3).join("\n");
  // A wrapped function keeps its callable properties wrapped too (fs.realpathSync.native, a function the import uses), each
  // recorded under its dotted name; the original function object is never changed.
  const wrapFn = (orig, label, name) => {
    const wrapped = function (...args) {
      calls.push({ api: label, fn: name, args, caller: callerOf() });
      return orig.apply(this, args);
    };
    for (const prop of Object.keys(orig)) {
      wrapped[prop] = typeof orig[prop] === "function" && !/^[A-Z]/.test(prop) ? wrapFn(orig[prop], label, `${name}.${prop}`) : orig[prop];
    }
    return wrapped;
  };
  const wrapObject = (obj, label) => {
    for (const name of Object.keys(obj)) {
      const orig = obj[name];
      if (typeof orig !== "function" || /^[A-Z]/.test(name)) continue;
      obj[name] = wrapFn(orig, label, name);
      restore.push(() => { obj[name] = orig; });
    }
  };
  wrapObject(fs.promises, "fs.promises");
  wrapObject(fs, "fs");
  const origSpawn = cp.spawnSync;
  cp.spawnSync = function (...args) {
    calls.push({ api: "cp", fn: "spawnSync", args, caller: callerOf(), stack: stackOf() });
    return origSpawn.apply(this, args);
  };
  restore.push(() => { cp.spawnSync = origSpawn; });
  return { calls, restore: () => { for (const r of restore.reverse()) r(); } };
}
// every string a call carries (argv lists and option objects included)
function stringsOf(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Buffer.isBuffer(v)) out.push(v.toString("utf8"));
  else if (v instanceof URL && v.protocol === "file:") out.push(fileURLToPath(v));
  else if (Array.isArray(v)) for (const x of v) stringsOf(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) stringsOf(x, out);
  return out;
}
// the calls that name `file`: as an absolute or cwd-relative path, or relative to a `git -C <dir>` directory
function callsNaming(calls, file) {
  const forms = new Set([path.resolve(file)]);
  try { forms.add(fs.realpathSync(file)); } catch {}
  return calls.filter((c) => {
    const strs = stringsOf(c.args);
    const argv = c.fn === "spawnSync" ? c.args[1] ?? [] : [];
    const cIdx = argv.indexOf("-C");
    const bases = [process.cwd(), ...(cIdx >= 0 ? [argv[cIdx + 1]] : []), ...(c.args[2]?.cwd ? [c.args[2].cwd] : [])];
    return strs.some((s) => bases.some((b) => forms.has(path.resolve(b, s))));
  });
}

// ---- P-1: the copy

test("P-1.1 the target's bytes are the source's with only the base_branch literal replaced, and stdout prints their sha256", () => {
  const stateDir = newState();
  const source = makeSource("p11-src", { stateDir, approve: true });
  const target = cloneOf(source, "p11-clone");
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  const expected = P11.replace('"base_branch": "main"', '"base_branch": "feature"');
  assert.notEqual(expected, P11);
  const bytes = fs.readFileSync(recipeFile(target));
  assert.equal(Buffer.compare(bytes, Buffer.from(expected, "utf8")), 0);
  const hash = sha256(bytes);
  assert.ok(r.out.includes(hash), r.out);
  assert.ok(r.out.includes(`(${hash.slice(0, 8)})`), r.out);
  assert.ok(r.out.includes("base_branch main -> feature"), r.out);
  assert.ok(r.out.includes(`approve it with /spec-environment ${target} (trial) or node `), r.out);
  assert.ok(r.out.includes(`bin${path.sep}approve-environment.mjs ${target}`), r.out);
});

test("P-1.2 a branch name that needs JSON escaping is written as JSON.stringify of the name", () => {
  const stateDir = newState();
  const source = makeSource("p12-src");
  const name = 'feat/"q"';
  const target = cloneOf(source, "p12-clone", name);
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  const text = fs.readFileSync(recipeFile(target), "utf8");
  assert.equal(text, P11.replace('"base_branch": "main"', `"base_branch": ${JSON.stringify(name)}`));
  assert.equal(JSON.parse(text).base_branch, name);
});

test("P-1.4 the documented command, run as a child process, writes the P-1.1 bytes and prints their sha256", () => {
  const stateDir = newState();
  const source = makeSource("p14-src", { stateDir, approve: true });
  const target = cloneOf(source, "p14-clone");
  const r = cp.spawnSync(process.execPath, [IMPORT_CLI, target, "--from", source], { encoding: "utf8", env: childEnv({ REVIEW_TRACKER_STATE_DIR: stateDir }) });
  assert.equal(r.status, 0, r.stderr);
  const bytes = fs.readFileSync(recipeFile(target));
  assert.equal(Buffer.compare(bytes, Buffer.from(P11.replace('"base_branch": "main"', '"base_branch": "feature"'), "utf8")), 0);
  assert.ok(r.stdout.includes(sha256(bytes)), r.stdout);
});

test("P-1.5 a linked worktree as <repo> writes the main checkout's recipe with the main checkout's branch", () => {
  const stateDir = newState();
  const source = makeSource("p15-src");
  const clone = cloneOf(source, "p15-clone");
  const wt = path.join(root, uniq("p15-wt"));
  git(clone, "worktree", "add", "-q", "-b", "wt-branch", wt);
  const r = runImport(wt, source, stateDir);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(fs.readFileSync(recipeFile(clone), "utf8")).base_branch, "feature");
  assert.equal(fs.existsSync(path.join(wt, RECIPE_DIR)), false, "nothing under the linked worktree");
});

// ---- P-2: an import is never an approval

test("P-2.1 right after an import the target has no approval record", () => {
  const stateDir = newState();
  const source = makeSource("p21-src", { stateDir, approve: true });
  const target = cloneOf(source, "p21-clone");
  assert.equal(runImport(target, source, stateDir).code, 0);
  const a = approvedRecipe(stateDir, target);
  assert.equal(a.approved, false);
  assert.equal(a.reason, "no-record");
  assert.ok(noRecordFor(stateDir, target));
});

test("P-2.2 approveEnvironment with the typed prefix approves the imported file", async () => {
  const stateDir = newState();
  const source = makeSource("p22-src", { stateDir, approve: true });
  const target = cloneOf(source, "p22-clone");
  assert.equal(runImport(target, source, stateDir).code, 0);
  const sha = fileSha(target);
  const r = await approveWith(target, stateDir, sha.slice(0, 8));
  assert.equal(r.code, 0, r.err);
  const a = approvedRecipe(stateDir, target);
  assert.equal(a.approved, true);
  assert.equal(a.sha256, sha);
});

test("P-2.3 a passing trial with --approve approves the imported recipe", async () => {
  dock.setControl({});
  const stateDir = newState();
  const source = makeSource("p23-src");
  const target = cloneOf(source, "p23-clone");
  assert.equal(runImport(target, source, stateDir).code, 0);
  const r = await check([target, "--trial", "--expect", fileSha(target).slice(0, 8), "--approve"], stateDir);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(approvedRecipe(stateDir, target).approved, true);
});

test("P-2.4 a trial without --approve, a failed trial and a wrong --expect leave the import unapproved", async () => {
  const stateDir = newState();
  const source = makeSource("p24-src");
  const target = cloneOf(source, "p24-clone");
  assert.equal(runImport(target, source, stateDir).code, 0);
  const sha8 = fileSha(target).slice(0, 8);
  const wrong = sha8 === "deadbeef" ? "beefdead" : "deadbeef";
  dock.setControl({});
  const plain = await check([target, "--trial", "--expect", sha8], stateDir);
  assert.equal(plain.code, 0, JSON.stringify(plain.json));
  assert.equal(approvedRecipe(stateDir, target).approved, false);
  dock.setControl({ ps: [{ ID: "c1", Service: "web", State: "exited", Health: "" }] });
  const failed = await check([target, "--trial", "--expect", sha8, "--approve"], stateDir);
  dock.setControl({});
  assert.equal(failed.code, 1);
  assert.equal(approvedRecipe(stateDir, target).approved, false);
  const mismatch = await check([target, "--trial", "--expect", wrong, "--approve"], stateDir);
  assert.equal(mismatch.code, 1);
  assert.equal(approvedRecipe(stateDir, target).approved, false);
  assert.ok(noRecordFor(stateDir, target));
});

test("P-2.5 in every order, a repeated import, the static check and a wrongly typed approval leave the import unapproved", async () => {
  const stateDir = newState();
  const source = makeSource("p25-src", { stateDir, approve: true });
  const ops = {
    reimport: (target) => { const r = runImport(target, source, stateDir); assert.equal(r.code, 1); assert.match(r.err, /already has a recipe/); },
    static: async (target) => { const r = await check([target], stateDir); assert.equal(r.json.repos.repo.approved, false); },
    badApprove: async (target) => { const sha8 = fileSha(target).slice(0, 8); const r = await approveWith(target, stateDir, sha8 === "00000000" ? "11111111" : "00000000"); assert.equal(r.code, 1); },
  };
  const orders = [["reimport", "static", "badApprove"], ["reimport", "badApprove", "static"], ["static", "reimport", "badApprove"],
    ["static", "badApprove", "reimport"], ["badApprove", "reimport", "static"], ["badApprove", "static", "reimport"]];
  for (const order of orders) {
    const target = cloneOf(source, "p25-clone");
    assert.equal(runImport(target, source, stateDir).code, 0);
    for (const op of order) {
      await ops[op](target);
      assert.equal(approvedRecipe(stateDir, target).approved, false, `${order.join(",")} after ${op}`);
    }
    assert.ok(noRecordFor(stateDir, target), order.join(","));
  }
});

test("P-2.6 after an approval and a deleted recipe, a second import is refused and changes nothing", async () => {
  const stateDir = newState();
  const source = makeSource("p26-src", { stateDir, approve: true });
  const target = cloneOf(source, "p26-clone");
  assert.equal(runImport(target, source, stateDir).code, 0);
  assert.equal((await approveWith(target, stateDir, fileSha(target).slice(0, 8))).code, 0);
  fs.rmSync(recipeFile(target));
  const record = approvalFile(stateDir, target);
  const recordBytes = fs.readFileSync(record);
  const before = snapshot(target, stateDir);
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(record), r.err);
  assert.ok(r.err.includes(`delete ${record} if that earlier approval should not stand, or create a recipe with /spec-environment ${recipeRoot(target)}`), r.err);
  assert.equal(fs.existsSync(recipeFile(target)), false);
  assert.equal(Buffer.compare(fs.readFileSync(record), recordBytes), 0);
  assert.deepEqual(snapshot(target, stateDir), before);
});

// ---- P-4: refusals

test("P-4.1 each refusal exits 1, names its reason and leaves the target, its exclude file and the state dir as they were", (t) => {
  const stateDir = newState();
  const main = makeSource("p41-src", { stateDir, approve: true });
  // an import record of an unrelated repo already in the state dir
  write(path.join(stateDir, "imports", `${sha256(path.join(root, "unrelated-elsewhere"))}.json`), { target: "x", source: "y" });
  const cases = [];
  const add = (label, target, source, reason) => cases.push({ label, target, source, reason });

  for (const [label, prep] of [
    ["(a) valid JSON", (c) => write(recipeFile(c), P11)],
    ["(a) invalid JSON", (c) => write(recipeFile(c), "{ not json")],
    ["(a) dangling symlink", (c) => { fs.mkdirSync(path.join(c, RECIPE_DIR)); fs.symlinkSync(path.join(c, "nowhere.json"), recipeFile(c)); }],
  ]) {
    const c = cloneOf(main, "p41-a");
    prep(c);
    add(label, c, main, /already has a recipe/);
  }
  const detached = cloneOf(main, "p41-b");
  git(detached, "checkout", "-q", "--detach");
  add("(b) detached HEAD", detached, main, /detached HEAD/);
  const noRecipe = makeSource("p41-c", { recipeText: null });
  add("(c) the source has no recipe", cloneOf(noRecipe, "p41-c-clone"), noRecipe, /source has no recipe/);
  const notJson = makeSource("p41-d", { recipeText: "{ \"base_branch\": \"main\", " });
  add("(d) the source recipe is not JSON", cloneOf(notJson, "p41-d-clone"), notJson, /not valid JSON/);
  const unrelated = makeSource("p41-e", { files: { "unrelated.txt": "another history\n" } });
  assert.notDeepEqual(git(unrelated, "rev-list", "--max-parents=0", "HEAD"), git(main, "rev-list", "--max-parents=0", "HEAD"));
  add("(e) an unrelated repository", cloneOf(main, "p41-e-clone"), unrelated, /share no root commit/);
  const same = cloneOf(main, "p41-f");
  add("(f) the same path", same, same, /same checkout/);
  const sameWt = path.join(root, uniq("p41-f-wt"));
  git(same, "worktree", "add", "-q", "-b", "wt-f", sameWt);
  add("(f) a linked worktree of the target", same, sameWt, /same checkout/);
  const recipeText = (o) => JSON.stringify(o, null, 2) + "\n";
  const noBase = recipeFor();
  delete noBase.base_branch;
  const g = makeSource("p41-g", { recipeText: recipeText(noBase) });
  add("(g) no base_branch", cloneOf(g, "p41-g-clone"), g, /no top-level base_branch/);
  const h = makeSource("p41-h", { recipeText: '{\n  "version": 1,\n  "base_branch": "main",\n  "services": ["web"],\n  "base_branch": "other"\n}\n' });
  add("(h) base_branch twice", cloneOf(h, "p41-h-clone"), h, /2 top-level base_branch keys/);
  for (const value of [7, null]) {
    const i = makeSource("p41-i", { recipeText: recipeText(recipeFor({ base_branch: value })) });
    add(`(i) base_branch ${value}`, cloneOf(i, "p41-i-clone"), i, /base_branch is not a string/);
  }

  for (const c of cases) {
    const before = snapshot(c.target, stateDir);
    assert.ok(Object.keys(before.state).length >= 2, "the state dir holds the source's approval and an unrelated import record");
    const r = runImport(c.target, c.source, stateDir);
    assert.equal(r.code, 1, `${c.label}: ${r.out}${r.err}`);
    assert.match(r.err, c.reason, c.label);
    assert.deepEqual(snapshot(c.target, stateDir), before, c.label);
  }
  assert.equal(cases.length, 13);

  // case (a) with a valid-JSON existing recipe, through the spawned documented CLI
  const valid = cases.find((c) => c.label === "(a) valid JSON");
  assert.ok(valid);
  const beforeCli = snapshot(valid.target, stateDir);
  assert.equal(beforeCli.recipe.kind, "file");
  assert.ok(Object.keys(beforeCli.state).length >= 2);
  const cli = cp.spawnSync(process.execPath, [IMPORT_CLI, valid.target, "--from", valid.source], { encoding: "utf8", env: childEnv({ REVIEW_TRACKER_STATE_DIR: stateDir }) });
  assert.equal(cli.status, 1, `${cli.stdout}${cli.stderr}`);
  assert.match(cli.stderr, /already has a recipe/);
  assert.deepEqual(snapshot(valid.target, stateDir), beforeCli);
});

// ---- the exclude update never writes into the source's git metadata

test("an exclude path that resolves into the source's git directory is refused, and the source's exclude is left as it was", () => {
  const stateDir = newState();
  const source = makeSource("excl-src", { stateDir, approve: true });
  fs.writeFileSync(excludeOf(source), "");
  const target = cloneOf(source, "excl-clone");
  // the target's .git/info is a link into the source's .git/info: git then names the source's exclude file for the target
  fs.rmSync(path.join(target, ".git", "info"), { recursive: true });
  fs.symlinkSync(path.join(source, ".git", "info"), path.join(target, ".git", "info"));
  assert.equal(cp.spawnSync("git", ["-C", target, "check-ignore", "-q", ".spec-ralph/environment.json"]).status, 1);
  const sourceExclude = fs.readFileSync(excludeOf(source));
  const before = snapshot(target, stateDir);
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /exclude file .* inside the source/);
  assert.deepEqual(snapshot(target, stateDir), before);
  assert.equal(Buffer.compare(fs.readFileSync(excludeOf(source)), sourceExclude), 0, "the source's exclude is unchanged");
  // the documented CLI refuses the same way
  const cli = cp.spawnSync(process.execPath, [IMPORT_CLI, target, "--from", source], { encoding: "utf8", env: childEnv({ REVIEW_TRACKER_STATE_DIR: stateDir }) });
  assert.equal(cli.status, 1, `${cli.stdout}${cli.stderr}`);
  assert.equal(Buffer.compare(fs.readFileSync(excludeOf(source)), sourceExclude), 0);
  assert.equal(fs.existsSync(recipeFile(target)), false);
});

test("a target checkout inside the source checkout keeps its own exclude file and imports", () => {
  const stateDir = newState();
  const source = makeSource("excl-nested-src", { stateDir, approve: true });
  const target = path.join(source, "nested-clone");
  cp.execFileSync("git", ["clone", "-q", source, target], { stdio: "ignore" });
  git(target, "checkout", "-q", "-b", "feature");
  const sourceExclude = readOrNull(excludeOf(source));
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.readFileSync(excludeOf(target), "utf8").split("\n").includes("/.spec-ralph/"));
  assert.deepEqual(readOrNull(excludeOf(source)), sourceExclude);
});

test("P-4.2 base_branch as a nested key and inside a string value is left alone; only the top-level value changes", () => {
  const stateDir = newState();
  const src = recipeFor({
    setup_cmds: ['echo "base_branch": "main"'],
    compose: { services: { web: { build: { context: "." }, environment: { base_branch: "main" } } } },
  });
  // the nested and quoted occurrences come before the top-level key in the text
  const ordered = { version: 1, setup_cmds: src.setup_cmds, compose: src.compose, base_branch: "main", services: src.services, tools: [], secret_files: [] };
  const text = JSON.stringify(ordered, null, 2) + "\n";
  assert.ok(text.indexOf('base_branch\\": \\"main') < text.indexOf('"base_branch": "main",\n  "services"'));
  const source = makeSource("p42-src", { recipeText: text });
  const target = cloneOf(source, "p42-clone");
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  const expected = JSON.stringify({ ...ordered, base_branch: "feature" }, null, 2) + "\n";
  assert.equal(fs.readFileSync(recipeFile(target), "utf8"), expected);
  const parsed = JSON.parse(expected);
  assert.equal(parsed.compose.services.web.environment.base_branch, "main");
  assert.equal(parsed.setup_cmds[0], 'echo "base_branch": "main"');
});

test("P-4.3 a recipe path in git's index but absent from the worktree is refused as tracked", () => {
  const stateDir = newState();
  const source = makeSource("p43-src", { stateDir, approve: true });
  const committed = cloneOf(source, "p43-committed");
  write(recipeFile(committed), P11);
  git(committed, "add", "-f", `${RECIPE_DIR}/${RECIPE_FILE}`);
  git(committed, "commit", "-qm", "track the recipe");
  fs.rmSync(recipeFile(committed));
  const staged = cloneOf(source, "p43-staged");
  write(recipeFile(staged), P11);
  git(staged, "add", "-f", `${RECIPE_DIR}/${RECIPE_FILE}`);
  fs.rmSync(recipeFile(staged));
  for (const target of [committed, staged]) {
    const before = snapshot(target, stateDir);
    assert.equal(before.recipe.kind, "absent");
    const r = runImport(target, source, stateDir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, /git tracks/);
    assert.doesNotMatch(r.err, /already has a recipe/);
    assert.deepEqual(snapshot(target, stateDir), before);
  }
});

// ---- P-5: secret files are never read or copied

const secretRecipe = () => JSON.stringify(recipeFor({ secret_files: [".env.local"] }), null, 2) + "\n";
function secretSource(name, stateDir) {
  const source = makeSource(name, { recipeText: secretRecipe(), files: { ".gitignore": ".env.local\n" }, stateDir, approve: Boolean(stateDir) });
  fs.writeFileSync(path.join(source, ".env.local"), "SECRET=1\n");
  return source;
}

test("P-5.1 a secret file is not copied; the recipe keeps its entry and stdout names it as missing", () => {
  const stateDir = newState();
  const source = secretSource("p51-src", stateDir);
  const target = cloneOf(source, "p51-clone");
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.existsSync(path.join(target, ".env.local")), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(recipeFile(target), "utf8")).secret_files, [".env.local"]);
  assert.ok(r.out.includes("missing secret file: .env.local"), r.out);
});

test("P-5.2 the import succeeds when the source's secret file is unreadable", (t) => {
  const stateDir = newState();
  const source = secretSource("p52-src", stateDir);
  const secret = path.join(source, ".env.local");
  fs.chmodSync(secret, 0o000);
  t.after(() => fs.chmodSync(secret, 0o644));
  const target = cloneOf(source, "p52-clone");
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.existsSync(path.join(target, ".env.local")), false);
  assert.ok(r.out.includes("missing secret file: .env.local"), r.out);
});

test("P-5.3 no fs call and no process argv names the source's secret file; the recipe read and git calls are seen", () => {
  const stateDir = newState();
  const source = secretSource("p53-src", stateDir);
  const target = cloneOf(source, "p53-clone");
  const spy = spyAll();
  let r;
  try {
    r = runImport(target, source, stateDir);
  } finally {
    spy.restore();
  }
  assert.equal(r.code, 0, r.err);
  assert.equal(spy.calls.filter((c) => c.api === "fs.promises").length, 0);
  assert.deepEqual(callsNaming(spy.calls, path.join(source, ".env.local")).map((c) => `${c.fn} ${stringsOf(c.args).join(" ")}`), []);
  // positive controls
  const recipe = recipeFile(source);
  assert.ok(spy.calls.some((c) => c.api === "fs" && c.fn === "readFileSync" && c.args[0] === recipe), "the source recipe read is recorded");
  const gits = spy.calls.filter((c) => c.fn === "spawnSync" && c.args[0] === "git");
  assert.ok(gits.some((c) => /\brootCommits\b.*import-environment\.mjs/.test(c.stack) && c.args[1].includes("rev-list")), "a root-commit lookup from import-environment.mjs (rootCommits)");
  assert.ok(gits.some((c) => /environment\.mjs/.test(c.caller) && !c.caller.includes("import-environment.mjs")), "a git call from environment.mjs");
  // and one that an environment.mjs helper other than gitExact asked for (the tracked check)
  assert.ok(gits.some((c) => /\brecipeTracked\b.*server[\\/]environment\.mjs/.test(c.stack) && c.args[1].includes("ls-files")), "the tracked check from environment.mjs recipeTracked");
  // the import resolves paths through fs.realpathSync.native (native-fs.mjs nativePath): the spy records those calls too
  assert.ok(spy.calls.some((c) => c.api === "fs" && c.fn === "realpathSync.native" && /native-fs\.mjs/.test(c.caller)), "a realpathSync.native call from native-fs.mjs is recorded");
});

test("the spy records a call to fs.realpathSync.native and its path, and a resolution of the secret path through it is named", () => {
  const source = secretSource("spy-native-src");
  const secret = path.join(source, ".env.local");
  const spy = spyAll();
  let resolved;
  try {
    resolved = fs.realpathSync.native(secret);
  } finally {
    spy.restore();
  }
  assert.equal(resolved, fs.realpathSync(secret));
  const native = spy.calls.filter((c) => c.fn === "realpathSync.native");
  assert.deepEqual(native.map((c) => c.args[0]), [secret]);
  assert.deepEqual(callsNaming(spy.calls, secret).map((c) => c.fn), ["realpathSync.native"]);
  // restored: a later call is not recorded
  const n = spy.calls.length;
  fs.realpathSync.native(secret);
  assert.equal(spy.calls.length, n);
});

test("P-5.4 a symlinked or hard-linked source recipe, or a symlinked recipe directory, is refused before its referent is read", () => {
  const stateDir = newState();
  // as in P-4.1, the state dir already holds an approval record of a source and an import record of an unrelated repo
  recordApproval(stateDir, makeSource("p54-approved"));
  write(path.join(stateDir, "imports", `${sha256(path.join(root, "unrelated-elsewhere"))}.json`), { target: "x", source: "y" });
  // the recipe is a symlink to the secret file
  const linkFile = secretSource("p54-file");
  fs.rmSync(recipeFile(linkFile));
  fs.symlinkSync(path.join(linkFile, ".env.local"), recipeFile(linkFile));
  // the recipe directory is a symlink to a directory holding an environment.json
  const linkDir = secretSource("p54-dir");
  const elsewhere = path.join(root, uniq("p54-elsewhere"));
  write(path.join(elsewhere, RECIPE_FILE), secretRecipe());
  fs.rmSync(path.join(linkDir, RECIPE_DIR), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(linkDir, RECIPE_DIR));
  // the recipe is a hard link to the secret file (one inode under two names)
  const hardLink = secretSource("p54-hard");
  fs.rmSync(recipeFile(hardLink));
  fs.linkSync(path.join(hardLink, ".env.local"), recipeFile(hardLink));
  assert.equal(fs.lstatSync(recipeFile(hardLink)).nlink, 2);
  for (const [source, referent, reason] of [
    [linkFile, path.join(linkFile, ".env.local"), /symlink/],
    [linkDir, path.join(elsewhere, RECIPE_FILE), /symlink/],
    [hardLink, path.join(hardLink, ".env.local"), /hard link/],
  ]) {
    const target = cloneOf(source, "p54-clone");
    const before = snapshot(target, stateDir);
    assert.equal(Object.keys(before.state).length, 2);
    const spy = spyAll();
    let r;
    try {
      r = runImport(target, source, stateDir);
    } finally {
      spy.restore();
    }
    assert.equal(r.code, 1, r.out);
    assert.match(r.err, reason);
    assert.ok(!(r.out + r.err).includes("SECRET=1"), "the refusal output does not carry the secret");
    assert.deepEqual(callsNaming(spy.calls, referent).map((c) => c.fn), [], "no call names the referent");
    // the link itself is only ever lstat'ed
    const viaLink = spy.calls.filter((c) => c.api === "fs" && stringsOf(c.args).some((s) => path.resolve(s) === recipeFile(source)));
    assert.deepEqual(viaLink.map((c) => c.fn).filter((f) => f !== "lstatSync"), []);
    assert.deepEqual(snapshot(target, stateDir), before);
  }
});

// ---- P-6: git hygiene

test("P-6.1 the target's recipe becomes ignored through .git/info/exclude and no tracked file changes", () => {
  const stateDir = newState();
  const source = makeSource("p61-src", { files: { ".gitignore": "node_modules/\n" } });
  const target = cloneOf(source, "p61-clone");
  const ignored = () => cp.spawnSync("git", ["-C", target, "check-ignore", "-q", ".spec-ralph/environment.json"]).status;
  assert.equal(ignored(), 1);
  const before = fs.readFileSync(excludeOf(target), "utf8");
  assert.ok(!before.split("\n").includes("/.spec-ralph/"));
  assert.equal(runImport(target, source, stateDir).code, 0);
  assert.equal(ignored(), 0);
  const after = fs.readFileSync(excludeOf(target), "utf8");
  assert.ok(after.startsWith(before));
  assert.ok(after.split("\n").includes("/.spec-ralph/"), after);
  assert.equal(statusOf(target), "");
});

test("P-6.2 the source checkout is left byte-for-byte as it was", () => {
  const stateDir = newState();
  const source = makeSource("p62-src", { stateDir, approve: true });
  fs.writeFileSync(excludeOf(source), "");
  assert.equal(cp.spawnSync("git", ["-C", source, "check-ignore", "-q", ".spec-ralph/environment.json"]).status, 1, "no rule ignores the source's recipe");
  const target = cloneOf(source, "p62-clone");
  statusOf(source, "--ignored");
  const take = () => ({
    recipe: fs.readFileSync(recipeFile(source)).toString("base64"),
    record: fs.readFileSync(approvalFile(stateDir, source)).toString("base64"),
    exclude: fs.readFileSync(excludeOf(source)).toString("base64"),
    index: fs.readFileSync(path.join(source, ".git", "index")).toString("base64"),
    status: statusOf(source, "--ignored"),
  });
  const before = take();
  assert.equal(runImport(target, source, stateDir).code, 0);
  assert.deepEqual(take(), before);
});

// ---- exact round trips: the branch, git's output, the recipe bytes and the paths are kept exactly or the import refuses.
// (Not pins: each pin id is one test; these cover the cases an audit of every trim, line split and decode found.)

test("a branch name with line separators, NEL, NBSP or non-ASCII letters is written verbatim", () => {
  for (const branch of ["feat ure", "feat ure", "feat\u0085", " lead", "trail ", "ü-ß/日本"]) {
    const stateDir = newState();
    const source = makeSource("src-exact-branch");
    const target = cloneOf(source, "tgt-exact-branch", branch);
    const r = runImport(target, source, stateDir);
    assert.equal(r.code, 0, JSON.stringify(branch) + r.err);
    const bytes = fs.readFileSync(recipeFile(target));
    assert.equal(bytes.toString("utf8"), P11.replace('"base_branch": "main"', `"base_branch": ${JSON.stringify(branch)}`), JSON.stringify(branch));
    assert.equal(JSON.parse(bytes).base_branch, branch);
  }
});

test("git refuses a branch name with an ASCII space or control character, so none can reach the import", () => {
  const source = makeSource("src-space-branch");
  const target = cloneOf(source, "tgt-space-branch", null);
  for (const branch of [" lead", "trail ", "tab\there", "cr\rhere"]) {
    const r = cp.spawnSync("git", ["-C", target, "checkout", "-q", "-b", branch], { encoding: "utf8" });
    assert.notEqual(r.status, 0, JSON.stringify(branch));
  }
});

test("a branch that shares its name with a tag is written as the branch's own name, not git's short form heads/<name>", () => {
  const stateDir = newState();
  const source = makeSource("src-ambiguous");
  const target = cloneOf(source, "tgt-ambiguous", "v1");
  git(target, "tag", "v1");
  assert.equal(cp.spawnSync("git", ["-C", target, "symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).stdout, "heads/v1\n");
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(fs.readFileSync(recipeFile(target))).base_branch, "v1");
});

test("a HEAD that names a branch in bytes that are not UTF-8 is refused and nothing is written", () => {
  const stateDir = newState();
  const source = makeSource("src-bad-branch");
  const target = cloneOf(source, "tgt-bad-branch");
  fs.writeFileSync(path.join(target, ".git", "HEAD"), Buffer.concat([Buffer.from("ref: refs/heads/fe"), Buffer.from([0xff, 0xfe]), Buffer.from("ature\n")]));
  const before = snapshot(target, stateDir);
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /not on a branch git can name exactly/);
  assert.deepEqual(snapshot(target, stateDir), before);
});

test("a CRLF recipe with non-ASCII text and line separators elsewhere is copied byte for byte except the base_branch literal", () => {
  const stateDir = newState();
  const crlf = P11.replace(/\n/g, "\r\n").replace('"version": 1', '"version": 1,\r\n    "note": "café     \u0085 \\u00e9 \\"q\\" \\\\"');
  assert.doesNotThrow(() => JSON.parse(crlf));
  const source = makeSource("src-crlf", { recipeText: crlf });
  const target = cloneOf(source, "tgt-crlf");
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  const want = Buffer.from(crlf.replace('"base_branch": "main"', '"base_branch": "feature"'), "utf8");
  const got = fs.readFileSync(recipeFile(target));
  assert.ok(got.equals(want), got.toString("utf8"));
  assert.match(r.out, new RegExp(`sha256 ${sha256(want)}`));
});

test("a base_branch literal spelled with escapes is replaced whole and the rest stays as written", () => {
  const stateDir = newState();
  const text = P11.replace('"base_branch": "main"', '"base\\u005fbranch": "ma\\u0069n"');
  const source = makeSource("src-escaped", { recipeText: text });
  const target = cloneOf(source, "tgt-escaped");
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(recipeFile(target), "utf8"), text.replace('"ma\\u0069n"', '"feature"'));
});

test("a recipe that starts with a byte order mark is refused, not stripped, and nothing is written", () => {
  const stateDir = newState();
  const source = makeSource("src-bom", { recipeText: `﻿${P11}` });
  const target = cloneOf(source, "tgt-bom");
  const before = snapshot(target, stateDir);
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.deepEqual(snapshot(target, stateDir), before);
});

test("a checkout path with a line break, which git's line output cannot carry exactly, is refused and nothing is written", () => {
  const stateDir = newState();
  const source = makeSource("src-newline-path");
  const target = path.join(root, uniq("tgt\nnewline"));
  cp.execFileSync("git", ["clone", "-q", source, target], { stdio: "ignore" });
  git(target, "checkout", "-q", "-b", "feature");
  const before = snapshot(target, stateDir);
  const r = runImport(target, source, stateDir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /line break or control character/);
  assert.deepEqual(snapshot(target, stateDir), before);
});
