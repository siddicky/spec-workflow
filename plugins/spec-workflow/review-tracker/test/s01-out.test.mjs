// AC-10 (lane side): test/helpers/s01-out.mjs gives an artifact-producing AC test a fresh directory and prints an S01-OUT line naming
// it, the checkout's HEAD and clean|dirty. Every case runs the helper in a child process in a scratch directory it made, so it
// proves the HEAD, dirty and no-git cases in a deployment snapshot (no .git) as well as in a checkout.
// P-10.6 pins R-exec's counting rule with a fixture file that holds one todo.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { childEnv, execGuard } from "./helpers/node-report.mjs";
import { s01Out } from "./helpers/s01-out.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELPER = pathToFileURL(path.join(HERE, "helpers", "s01-out.mjs")).href;

// R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
function t(name, fn) { test(name, guard.wrap(name, fn)); }

const QUIET = { diagnostic() {} };
const realTmp = (ctx, prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// R-child: every child starts from childEnv() (helpers/node-report.mjs), which drops the overrides that could point it at another checkout.
function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=s01", "-c", "user.email=s01@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, env: childEnv(), encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

// Runs s01Out(ac) in a child whose working directory is `cwd`, with its artifacts under `base`; returns the printed line, parsed.
function runHelper(ac, { cwd, base, ceiling }) {
  const code = `import { s01Out } from ${JSON.stringify(HELPER)}; process.stdout.write(s01Out(${JSON.stringify(ac)}) + "\\n");`;
  const env = childEnv({ RT_S01_OUT: base, ...(ceiling ? { GIT_CEILING_DIRECTORIES: ceiling } : {}) });
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n").filter(Boolean);
  const out = lines.filter((l) => l.startsWith("# S01-OUT "));
  assert.equal(out.length, 1, `one S01-OUT line, got: ${r.stdout}`);
  const m = out[0].match(/^# S01-OUT (\S+) (\/\S*) (\S+) (\S+)$/);
  assert.ok(m, `malformed line: ${out[0]}`);
  const [, outAc, dir, head, state] = m;
  assert.equal(lines[lines.length - 1], dir, "the helper returns the directory it printed");
  return { ac: outAc, dir, head, state, line: out[0] };
}

function scratchRepo(ctx) {
  const repo = realTmp(ctx, "s01-out-repo-");
  git(repo, "init", "-q");
  fs.writeFileSync(path.join(repo, "tracked.txt"), "one\n");
  git(repo, "add", "tracked.txt");
  git(repo, "commit", "-q", "-m", "one");
  return repo;
}

t("P-10.7 two consecutive calls create different, empty directories under RT_S01_OUT, and a directory is never reused", (ctx, end) => {
  const base = realTmp(ctx, "s01-out-base-");
  const cwd = realTmp(ctx, "s01-out-cwd-");
  const a = runHelper("AC-7", { cwd, base, ceiling: path.dirname(cwd) });
  const b = runHelper("AC-7", { cwd, base, ceiling: path.dirname(cwd) });
  assert.notEqual(a.dir, b.dir);
  for (const r of [a, b]) {
    assert.equal(path.dirname(r.dir), base, "created under RT_S01_OUT");
    assert.match(path.basename(r.dir), /^s01-AC-7-[A-Za-z0-9]{6}$/);
    assert.deepEqual(fs.readdirSync(r.dir), [], "empty");
    assert.equal(r.ac, "AC-7");
  }
  // in this process: many calls, all different, none already holding a file
  const seen = new Set();
  for (let i = 0; i < 25; i++) {
    const dir = s01Out("AC-7", { base, cwd, t: QUIET });
    assert.ok(!seen.has(dir), `${dir} was returned twice`);
    assert.deepEqual(fs.readdirSync(dir), []);
    seen.add(dir);
    fs.writeFileSync(path.join(dir, "artifact.txt"), "x"); // a used directory is never handed out again
  }
  assert.equal(seen.size, 25);
  // with no RT_S01_OUT the directory is under os.tmpdir()
  const env = childEnv();
  delete env.RT_S01_OUT;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { s01Out } from ${JSON.stringify(HELPER)}; console.log(s01Out("AC-7"));`], { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const dir = r.stdout.trim().split("\n").pop();
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(path.dirname(dir), fs.realpathSync(os.tmpdir()));
  // a name that could escape the base is refused
  assert.throws(() => s01Out("../x", { base, cwd, t: QUIET }), /AC name/);
  assert.throws(() => s01Out("", { base, cwd, t: QUIET }), /AC name/);
  end();
});

t("P-10.7 the line names the checkout's HEAD, and reports dirty when a tracked file differs from HEAD", (ctx, end) => {
  const repo = scratchRepo(ctx);
  const base = realTmp(ctx, "s01-out-base-");
  const head = git(repo, "rev-parse", "HEAD");
  assert.match(head, /^[0-9a-f]{40}$/);

  const clean = runHelper("AC-10", { cwd: repo, base });
  assert.equal(clean.head, head);
  assert.equal(clean.state, "clean");
  assert.equal(clean.line, `# S01-OUT AC-10 ${clean.dir} ${head} clean`);

  // an untracked file does not make it dirty (git status --untracked-files=no)
  fs.writeFileSync(path.join(repo, "untracked.txt"), "new\n");
  assert.equal(runHelper("AC-10", { cwd: repo, base }).state, "clean");

  // a changed tracked file does, and the HEAD is still the committed one
  fs.writeFileSync(path.join(repo, "tracked.txt"), "two\n");
  const dirty = runHelper("AC-10", { cwd: repo, base });
  assert.equal(dirty.head, head);
  assert.equal(dirty.state, "dirty");
  assert.equal(dirty.line, `# S01-OUT AC-10 ${dirty.dir} ${head} dirty`);

  // the HEAD follows a new commit
  git(repo, "commit", "-q", "-am", "two");
  const next = git(repo, "rev-parse", "HEAD");
  assert.notEqual(next, head);
  const after = runHelper("AC-10", { cwd: repo, base });
  assert.deepEqual([after.head, after.state], [next, "clean"]);

  // asked from a subdirectory, it is the same checkout
  fs.mkdirSync(path.join(repo, "sub"));
  assert.equal(runHelper("AC-10", { cwd: path.join(repo, "sub"), base }).head, next);
  end();
});

t("P-10.9 outside a git checkout it prints no-git in both fields instead of failing", (ctx, end) => {
  const base = realTmp(ctx, "s01-out-base-");
  const plain = realTmp(ctx, "s01-out-plain-"); // a deployment snapshot: no .git
  const none = runHelper("AC-10", { cwd: plain, base, ceiling: path.dirname(plain) });
  assert.equal(none.head, "no-git");
  assert.equal(none.state, "no-git");
  assert.equal(none.line, `# S01-OUT AC-10 ${none.dir} no-git no-git`);
  assert.deepEqual(fs.readdirSync(none.dir), [], "the directory is still created");

  // a repository with no commit has no HEAD to name
  const empty = realTmp(ctx, "s01-out-empty-");
  git(empty, "init", "-q");
  const unborn = runHelper("AC-10", { cwd: empty, base });
  assert.deepEqual([unborn.head, unborn.state], ["no-git", "no-git"]);
  end();
});

t("P-10.7 inside a test the line is a TAP diagnostic naming a fresh directory", (ctx, end) => {
  const base = realTmp(ctx, "s01-out-base-");
  const lines = [];
  const dir = s01Out("AC-10", { t: { diagnostic: (l) => lines.push(l) }, base });
  assert.equal(lines.length, 1);
  const m = lines[0].match(/^S01-OUT AC-10 (\/\S+) (\S+) (clean|dirty|no-git)$/);
  assert.ok(m, lines[0]);
  assert.equal(m[1], dir);
  // and for real, in the checkout this test runs in: the artifact directory the AC-10 receipt copies
  const real = s01Out("AC-10", { t: ctx });
  assert.ok(fs.statSync(real).isDirectory());
  fs.writeFileSync(path.join(real, "bundle.json"), `${JSON.stringify({ files: ["bundle.json"] })}\n`);
  end();
});

// R-exec counts a test as executed when it passed, failed or was a todo; Node prints a todo under `# todo`, not under `# pass`.
function tapCounts(text) {
  const n = (k) => Number(text.match(new RegExp(`^# ${k} (\\d+)\\s*$`, "m"))?.[1] ?? NaN);
  return { tests: n("tests"), pass: n("pass"), fail: n("fail"), skipped: n("skipped"), todo: n("todo") };
}
const executedCount = (c) => c.pass + c.fail + c.todo;

t("P-10.6 a fixture file with one todo counts as executed (pass+fail+todo) under R-exec", (ctx, end) => {
  const dir = realTmp(ctx, "s01-out-todo-");
  const run = (name, body) => {
    fs.writeFileSync(path.join(dir, name), body);
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", name], { cwd: dir, env: childEnv(), encoding: "utf8" });
    return { status: r.status, counts: tapCounts(r.stdout), out: r.stdout };
  };
  const header = 'import { test } from "node:test";\n';
  const todo = run("todo.test.mjs", `${header}test.todo("one todo", () => {});\n`);
  assert.equal(todo.status, 0);
  assert.deepEqual(todo.counts, { tests: 1, pass: 0, fail: 0, skipped: 0, todo: 1 });
  assert.equal(executedCount(todo.counts), 1, "a file with one todo has executed 1 test");
  assert.equal(todo.counts.pass + todo.counts.fail, 0, "pass+fail alone would call it empty");
  // a negative control: a skipped test is not executed
  const skip = run("skip.test.mjs", `${header}test.skip("skipped", () => {});\n`);
  assert.deepEqual(skip.counts, { tests: 1, pass: 0, fail: 0, skipped: 1, todo: 0 });
  assert.equal(executedCount(skip.counts), 0, "a skipped test is not executed");
  // a todo whose body throws is still a todo: it does not fail the file
  const failing = run("failing.test.mjs", `${header}test.todo("known issue", () => { throw new Error("known"); });\n`);
  assert.equal(failing.status, 0);
  assert.equal(executedCount(failing.counts), 1);
  end();
});

// R-exec: every declared test reached its last statement
test("guard: executed-count", async () => {
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  assert.equal(guard.declared.length, 5);
  // calibration: a body that returns early is listed, and its test fails
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  await assert.rejects(body(true), /returned before its last statement/);
  assert.deepEqual(early.problems(), ["early"]);
});
