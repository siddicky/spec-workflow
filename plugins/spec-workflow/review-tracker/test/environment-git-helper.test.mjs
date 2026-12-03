// The rule: every git call reachable from the import fails closed. It is held structurally here:
//   1. a source guard: server/environment.mjs and bin/import-environment.mjs start a process only inside their one git helper,
//      and only the preflight key opts into failOpen;
//   2. the helper's contract: exact bytes on exit 0, a GitAbsent only for a status listed in okExits, a GitFailed throw
//      (with git's stderr) on any other exit, a signal or a spawn error;
//   3. fault injection: a real import is run once to list every git call it makes, then once per call with that call failing
//      (exit 128, then a spawn error); every run must refuse and leave the target as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cp from "node:child_process";
import { fileURLToPath } from "node:url";
import { gitExact, gitOutcome, GitAbsent, GitFailed, isGitAbsent } from "../server/environment.mjs";
import { importEnvironment } from "../bin/import-environment.mjs";

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_SRC = path.join(RT, "server", "environment.mjs");
const IMPORT_SRC = path.join(RT, "bin", "import-environment.mjs");

// source with comments and string/template contents blanked (same length), so a call named in a comment or message is not code
function codeOnly(src) {
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") { out += " "; i++; }
      out += src[i] ?? "";
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop - 1;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      for (; j < src.length && src[j] !== c; j++) if (src[j] === "\\") j++;
      out += c + " ".repeat(Math.max(0, j - i - 1)) + c;
      i = j;
    } else out += c;
  }
  return out;
}

const PROCESS_CALL = /\b(?:spawnSync|execFileSync|execSync|spawn|execFile|exec|fork)\s*\(/g;

function helperSpan(code, startMarker, endMarker) {
  const start = code.indexOf(startMarker);
  assert.ok(start >= 0, `helper ${startMarker} found`);
  const end = code.indexOf(endMarker, start);
  assert.ok(end > start, `end of helper ${startMarker} found`);
  return [start, end + endMarker.length];
}

test("guard: environment.mjs and import-environment.mjs start git only inside their one git helper", () => {
  // the single permitted spawn site is the body of environment.mjs gitExact; there is no other allowlisted span
  const helper = { file: ENV_SRC, start: "export function gitExact(", end: "\n}\n" };
  const src = fs.readFileSync(ENV_SRC, "utf8");
  const code = codeOnly(src);
  const imports = [...src.matchAll(/^import\s+(.+?)\s+from\s+"(?:node:)?child_process";/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["cp"], `${ENV_SRC}: child_process is imported once, as the default object cp`);
  const [a, b] = helperSpan(code, helper.start, helper.end);
  const envCalls = [...code.matchAll(PROCESS_CALL)].map((m) => m.index);
  assert.equal(envCalls.length, 1, `${ENV_SRC}: exactly one process call (positive control: the helper's own is seen)`);
  assert.ok(envCalls[0] >= a && envCalls[0] < b, `${ENV_SRC}: the one process call is inside gitExact`);
  assert.match(code.slice(a, b), /cp\.spawnSync\(/, "gitExact calls cp.spawnSync");
  const rest = (code.slice(0, a) + code.slice(b)).replace(/^import\s+cp\s+from\s+"\s*";$/m, "");
  assert.equal(/\bcp\b/.test(rest), false, `${ENV_SRC}: cp used outside gitExact`);
  for (const file of [ENV_SRC, IMPORT_SRC]) {
    assert.equal(/require\(\s*["'](?:node:)?child_process/.test(fs.readFileSync(file, "utf8")), false, `${file}: no require of child_process`);
  }

  // the import starts no process of its own: its git() helper hands every query to gitExact
  const importSrc = fs.readFileSync(IMPORT_SRC, "utf8");
  const importCode = codeOnly(importSrc);
  assert.equal(/from\s+"(?:node:)?child_process"/.test(importSrc), false, `${IMPORT_SRC}: child_process is not imported`);
  assert.deepEqual([...importCode.matchAll(PROCESS_CALL)].map((m) => importCode.slice(m.index, importCode.indexOf("\n", m.index))), [],
    `${IMPORT_SRC}: no process call`);
  assert.match(importCode, /const git = \(dir, args, okExits = \[\]\) => gitExact\(args, \{ cwd: dir, okExits \}\);/,
    "the import's git() helper delegates to gitExact");

  // failOpen: never in the import; in environment.mjs set true in exactly one place, the preflight record's key
  assert.equal(/failOpen/.test(importCode), false, "the import never passes failOpen");
  const envCode = codeOnly(fs.readFileSync(ENV_SRC, "utf8"));
  const trues = [...envCode.matchAll(/failOpen:\s*true/g)];
  assert.equal(trues.length, 1, "failOpen: true appears once");
  const line = envCode.slice(envCode.lastIndexOf("\n", trues[0].index) + 1, envCode.indexOf("\n", trues[0].index));
  assert.match(line, /^const preflightKeyOf = /, "the one failOpen: true is the preflight key");
  assert.match(envCode, /const keyOf = \(repo\) => sha256\(recipeRoot\(repo\)\);/, "the approval record's key is strict");
  assert.match(envCode, /export const recipeRoot = \(repo\) => resolveRecipeRoot\(repo, \{ failOpen: false \}\);/);
  // the guard's own regex sees each kind of call (negative control for the source scan)
  for (const call of ["cp.spawnSync(", "execFileSync (", "cp.execSync(", "spawn("]) {
    assert.equal([...codeOnly(`x = ${call}"git")`).matchAll(PROCESS_CALL)].length, 1, call);
  }
  assert.equal([...codeOnly(`// cp.spawnSync("git")\nx = "spawnSync(";`).matchAll(PROCESS_CALL)].length, 0);
});

test("gitExact's okExits contract: exact bytes on 0, GitAbsent only for a listed status, a throw with stderr otherwise", (t) => {
  const results = [];
  const seen = [];
  t.mock.method(cp, "spawnSync", (cmd, argv) => {
    seen.push([cmd, ...argv]);
    return results.shift();
  });
  const res = (status, out = "", err = "", extra = {}) => ({ status, stdout: Buffer.from(out), stderr: Buffer.from(err), ...extra });

  results.push(res(0, " a b \n\n"));
  const out = gitExact(["rev-parse", "x"], { cwd: "/r" });
  assert.ok(Buffer.isBuffer(out));
  assert.equal(out.toString("utf8"), " a b \n\n", "stdout kept exactly, never trimmed");
  assert.deepEqual(seen.pop(), ["git", "-C", "/r", "rev-parse", "x"]);

  results.push(res(1));
  const absent = gitExact(["ls-files", "--error-unmatch"], { cwd: "/r", okExits: [1] });
  assert.ok(absent instanceof GitAbsent && isGitAbsent(absent));
  assert.equal(absent.status, 1);

  results.push(res(1, "", "not found\n"));
  assert.throws(() => gitExact(["ls-files"], { cwd: "/r" }), (e) => e instanceof GitFailed && e.status === 1 && /not found/.test(e.message));

  results.push(res(128, "", "fatal: index file corrupt\n"));
  assert.throws(
    () => gitExact(["ls-files"], { cwd: "/r", okExits: [1] }),
    (e) => e instanceof GitFailed && e.status === 128 && e.stderr === "fatal: index file corrupt" && /exit 128/.test(e.message),
  );

  results.push(res(null, "", "", { signal: "SIGKILL" }));
  assert.throws(() => gitExact(["status"], { cwd: "/r", okExits: [1] }), (e) => e instanceof GitFailed && /SIGKILL/.test(e.message));

  results.push({ status: null, stdout: null, stderr: null, error: Object.assign(new Error("spawnSync git ENOENT"), { code: "ENOENT" }) });
  assert.throws(() => gitExact(["status"], { cwd: "/r", okExits: [1] }), (e) => e instanceof GitFailed && /ENOENT/.test(e.message));

  // a 0 status that came with a spawn error is not a success
  results.push({ status: 0, stdout: Buffer.from("x\n"), stderr: null, error: new Error("E2BIG") });
  assert.throws(() => gitExact(["status"], { cwd: "/r" }), GitFailed);

  assert.throws(() => gitExact(["status"], {}), TypeError, "no cwd");
  assert.equal(results.length, 0);

  // failOpen is the only way a failure reads as absent, and it must be the literal true
  assert.ok(isGitAbsent(gitOutcome(res(128), { cwd: "/r", args: ["x"], failOpen: true })));
  assert.throws(() => gitOutcome(res(128), { cwd: "/r", args: ["x"], failOpen: "yes" }), GitFailed);
});

// ---- fault injection over every git call a real import makes

const realSpawnSync = cp.spawnSync;
const sh = (cwd, ...args) => {
  const r = realSpawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rt-git-helper-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  fs.mkdirSync(source);
  sh(source, "init", "-q", "-b", "main");
  sh(source, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "root");
  fs.mkdirSync(path.join(source, ".spec-ralph"));
  fs.writeFileSync(path.join(source, ".spec-ralph", "environment.json"), '{\n    "version": 1,\n    "base_branch": "main"\n}\n');
  fs.appendFileSync(path.join(source, ".git", "info", "exclude"), "/.spec-ralph/\n");
  const state = path.join(root, "state");
  return { root, source, state };
}

function cloneTarget(root, source, name) {
  const target = path.join(root, name);
  sh(root, "clone", "-q", source, target);
  sh(target, "checkout", "-q", "-b", "feature");
  return target;
}

const snapshot = (target) => ({
  recipeDir: fs.existsSync(path.join(target, ".spec-ralph")),
  exclude: fs.readFileSync(path.join(target, ".git", "info", "exclude")),
});

function run(target, source, state) {
  let out = "";
  let err = "";
  const code = importEnvironment({
    argv: [target, "--from", source],
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state },
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
  });
  return { code, out, err };
}

test("every git call a real import makes fails closed: exit 128 or a spawn error at any one of them refuses with nothing written", (t) => {
  const { root, source, state } = fixture(t);

  // the clean run: lists the git calls (positive control: it imports)
  const clean = cloneTarget(root, source, "clean");
  const calls = [];
  t.mock.method(cp, "spawnSync", (cmd, argv, opts) => {
    if (cmd === "git") calls.push(argv.slice(2).join(" "));
    return realSpawnSync(cmd, argv, opts);
  });
  const ok = run(clean, source, state);
  assert.equal(ok.code, 0, ok.err);
  assert.ok(fs.existsSync(path.join(clean, ".spec-ralph", "environment.json")));
  t.mock.restoreAll();
  // the approval-path lookup (R-12), the tracked check, the branch, the root commits and the exclude update are all among them
  for (const op of ["rev-parse --path-format=absolute --git-dir", "ls-files", "symbolic-ref", "rev-list", "check-ignore", "--git-path"]) {
    assert.ok(calls.some((c) => c.includes(op)), `the clean import makes a ${op} call: ${calls.join(" | ")}`);
  }
  assert.ok(calls.length >= 10, calls.join(" | "));

  const faults = [
    ["exit 128", () => ({ status: 128, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: injected failure\n") })],
    ["spawn error", () => ({ status: null, signal: null, stdout: null, stderr: null, error: Object.assign(new Error("spawnSync git EAGAIN injected"), { code: "EAGAIN" }) })],
  ];
  for (const [kind, fault] of faults) {
    for (let k = 0; k < calls.length; k++) {
      const target = cloneTarget(root, source, `t-${kind.replace(" ", "")}-${k}`);
      const before = snapshot(target);
      let n = 0;
      let injected = null;
      t.mock.method(cp, "spawnSync", (cmd, argv, opts) => {
        if (cmd === "git" && n++ === k) {
          injected = argv.slice(2).join(" ");
          return fault();
        }
        return realSpawnSync(cmd, argv, opts);
      });
      let r;
      try {
        r = run(target, source, state);
      } finally {
        t.mock.restoreAll();
      }
      assert.ok(injected !== null, `${kind} at call ${k} was injected`);
      const what = `${kind} at git call ${k} (${injected})`;
      assert.equal(r.code, 1, `${what}: exit ${r.code}\n${r.out}${r.err}`);
      assert.match(r.err, /refused/, what);
      assert.match(r.err, kind === "exit 128" ? /injected failure/ : /EAGAIN/, `${what}: git's error is reported`);
      assert.deepEqual(snapshot(target), before, `${what}: the target is as it was`);
      assert.equal(fs.existsSync(path.join(state, "environments")), false, `${what}: nothing under environments/`);
    }
  }
});
