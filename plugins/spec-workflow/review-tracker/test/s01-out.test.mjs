// AC-10 (lane side): test/helpers/s01-out.mjs gives an artifact-producing AC test a fresh directory and prints an S01-OUT line naming
// it, the checkout's HEAD and clean|dirty. Every case runs the helper in a child process in a scratch directory it made, so it
// proves the HEAD, dirty and no-git cases in a deployment snapshot (no .git) as well as in a checkout.
// P-10.6 pins R-exec's counting rule with a fixture file that holds one todo, counted by the same helper the suites use (helpers/node-report.mjs).
// P-10.8 pins R-env's scrub: every AC check command in the plan's trace table starts with it, and AC-6 run through it ignores the overrides.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { childEnv, execGuard, executedCount, tapCounts, TODO_BODY_ARGS } from "./helpers/node-report.mjs";
import { handoffEnv, makeTrackerCopy } from "./helpers/pbt.mjs";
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

// P-10.6 R-exec counts a test as executed only when its body ran: a pass, a fail, or a todo that has a body that ran. A skip and a bodyless
// todo count zero. Node prints a todo under `# todo` (body or not), so the child starts with the shared preload that marks a todo whose body ran.
// The count is the shared helper's (tapCounts and executedCount in helpers/node-report.mjs), applied to what a real `node --test` child printed.
t("P-10.6 a fixture file with one todo counts as executed (pass+fail+todo) under R-exec", (ctx, end) => {
  const dir = realTmp(ctx, "s01-out-todo-");
  const run = (name, body) => {
    fs.writeFileSync(path.join(dir, name), body);
    const r = spawnSync(process.execPath, [...TODO_BODY_ARGS, "--test", "--test-reporter=tap", name], { cwd: dir, env: childEnv(), encoding: "utf8" });
    return { status: r.status, counts: tapCounts(r.stdout), executed: executedCount(tapCounts(r.stdout)), out: r.stdout };
  };
  const header = 'import { test } from "node:test";\n';
  const todo = run("todo.test.mjs", `${header}test.todo("one todo", () => {});\n`);
  assert.equal(todo.status, 0);
  assert.deepEqual(todo.counts, { tests: 1, pass: 0, fail: 0, skipped: 0, todo: 1, todoBody: 1 });
  assert.equal(todo.executed, 1, "a file with one todo that has a body has executed 1 test");
  assert.equal(todo.counts.pass + todo.counts.fail, 0, "pass+fail alone would call it empty");
  // a bodyless todo has no body to run: R-exec counts it zero, though Node reports the same `# todo 1` as for the todo above
  const bodyless = run("bodyless.test.mjs", `${header}test.todo("bodyless todo");\n`);
  assert.equal(bodyless.status, 0);
  assert.deepEqual(bodyless.counts, { tests: 1, pass: 0, fail: 0, skipped: 0, todo: 1, todoBody: 0 });
  assert.equal(bodyless.executed, 0, "a bodyless todo counts as zero executed tests");
  // a negative control: a skipped test is not executed
  const skip = run("skip.test.mjs", `${header}test.skip("skipped", () => {});\n`);
  assert.deepEqual(skip.counts, { tests: 1, pass: 0, fail: 0, skipped: 1, todo: 0, todoBody: 0 });
  assert.equal(skip.executed, 0, "a skipped test is not executed");
  // a report with no summary is never counted
  assert.ok(Number.isNaN(executedCount(tapCounts("not a report\n"))), "text without a summary has no count");
  // a todo whose body throws is still a todo that ran: it does not fail the file
  const failing = run("failing.test.mjs", `${header}test.todo("known issue", () => { throw new Error("known"); });\n`);
  assert.equal(failing.status, 0);
  assert.equal(failing.executed, 1);
  // the count adds pass, fail and the todos whose body ran, from the counters alone
  assert.equal(executedCount({ pass: 2, fail: 1, todo: 3, todoBody: 1, skipped: 9 }), 4);
  end();
});

// F-013: the shard count is the LAST `# pass N` / `# fail N` / `# todo N` line, as the base node-tests.sh read it (`tail -1`). A shard whose
// module prints a `# pass 7` line of its own before Node's real summary must be counted by the real summary.
t("P-10.6 the shard count reads the last summary line", (ctx, end) => {
  const dir = realTmp(ctx, "s01-out-summary-");
  const header = 'import { test } from "node:test";\n';
  const run = (name, body) => {
    fs.writeFileSync(path.join(dir, name), body);
    const r = spawnSync(process.execPath, [...TODO_BODY_ARGS, "--test", "--test-reporter=tap", name], { cwd: dir, env: childEnv(), encoding: "utf8" });
    return { status: r.status, out: r.stdout, counts: tapCounts(r.stdout) };
  };
  // the shard: summary-shaped lines printed at module level (Node's TAP reporter turns a bare `pass 7` into the report line `# pass 7`),
  // then one real passing test
  const shard = run("shard.test.mjs", `console.log("pass 7");\nconsole.log("fail 5");\nconsole.log("todo 4");\n${header}test("the one real test", () => {});\n`);
  assert.equal(shard.status, 0, shard.out);
  for (const line of ["# pass 7", "# fail 5", "# todo 4"]) assert.equal(shard.out.split("\n").filter((l) => l === line).length, 1, `the module-level line ${line} reaches the report:\n${shard.out}`);
  assert.deepEqual(shard.counts, { tests: 1, pass: 1, fail: 0, skipped: 0, todo: 0, todoBody: 0 }, "the count equals the real summary, not the module's lines");
  assert.equal(executedCount(shard.counts), 1);
  // the control: the same fixture without the module-level lines reports the same counts
  const plain = run("plain.test.mjs", `${header}test("the one real test", () => {});\n`);
  assert.deepEqual(plain.counts, shard.counts);
  // the base shell's rule on a hand-written report: the last of several lines wins, for every counter
  assert.deepEqual(tapCounts("# tests 9\n# pass 7\n# tests 2\n# pass 1\n# fail 1\n# skipped 0\n# todo 0\n"), { tests: 2, pass: 1, fail: 1, skipped: 0, todo: 0, todoBody: 0 });
  end();
});

// ---- P-10.8 R-env: every AC check command starts with the `env -u` scrub, and AC-6 run that way ignores the overrides it is given
const REPO_ROOT = path.resolve(HERE, "..", "..", "..", "..");
const PLAN = path.join(REPO_ROOT, ".claude", "specs", "s01-property-reliability.plan.md");
const TRACKER = fs.realpathSync(path.resolve(HERE, ".."));
// the variables R-env names, written out here (not read from the plan or the code)
const SCRUBBED = ["RT_TRACKER_ROOT", "RT_ALLOW_TRACKER_ROOT", "RT_TD", "RT_PBT_SEED", "RT_PBT_RUNS", "RT_PBT_PATH", "RT_PBT_PROPERTY", "RT_PBT_NO_SHRINK", "NODE_TEST_CONTEXT"];
const AC_IDS = Array.from({ length: 10 }, (_, i) => `AC-${i + 1}`);

// the trace table's rows: { ac, cmd } with cmd the first backticked command of the row's "Verified by" cell
function traceTable(text) {
  return text.split("\n").flatMap((line) => {
    const m = line.match(/^\|\s*(AC-\d+)\s*\|[^|]*\|\s*`([^`]+)`/);
    return m ? [{ ac: m[1], cmd: m[2] }] : [];
  });
}
// what is wrong with the front of an AC command: it must begin with `env`, then `-u NAME` for every scrubbed variable, then (optionally) NAME=value
// words, then `node`. Problems are short sentences; none means the command starts with the scrub.
function scrubProblems(cmd) {
  const words = cmd.trim().split(/\s+/);
  if (words[0] !== "env") return [`does not start with env: ${cmd}`];
  const unset = [];
  let i = 1;
  while (words[i] === "-u" && words[i + 1] !== undefined) { unset.push(words[i + 1]); i += 2; }
  const problems = SCRUBBED.filter((name) => !unset.includes(name)).map((name) => `the scrub does not unset ${name}`);
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] ?? "")) i++;
  if (words[i] !== "node") problems.push(`the scrub is not followed by node: ${cmd}`);
  return problems;
}

t("P-10.8 every AC check command in the plan's trace table starts with the R-env env -u scrub, and a command missing one variable fails", (ctx, end) => {
  const rows = traceTable(fs.readFileSync(PLAN, "utf8"));
  assert.deepEqual(rows.map((r) => r.ac), AC_IDS, "the trace table holds AC-1 to AC-10, once each");
  for (const { ac, cmd } of rows) assert.deepEqual(scrubProblems(cmd), [], ac);
  // controls: a command missing any one of the variables, one that does not begin with env, and one with the scrub after something else
  const ac6 = rows.find((r) => r.ac === "AC-6").cmd;
  for (const name of SCRUBBED) {
    const missing = ac6.replace(` -u ${name}`, "");
    assert.notEqual(missing, ac6, `${name} is in AC-6's scrub`);
    assert.deepEqual(scrubProblems(missing), [`the scrub does not unset ${name}`], name);
  }
  assert.notDeepEqual(scrubProblems(ac6.replace(/^env( -u \S+)+ /, "")), [], "a command with no scrub");
  assert.notDeepEqual(scrubProblems(`RT_S01_HEAVY=1 ${ac6}`), [], "a scrub that is not first");
  assert.notDeepEqual(scrubProblems(ac6.replace(" node ", " bash ")), [], "a scrub that does not lead to node");
  assert.notDeepEqual(scrubProblems(ac6.replace(/ -u RT_TD /, " -x RT_TD ")), [], "a malformed unset");
  // the table parser reads rows only: prose and a row without a backticked command are not commands
  assert.deepEqual(traceTable("| AC-1 | 2 | no command |\ntext `env -u X node`\n"), []);
  end();
});

// What the AC-6 run printed, against what an AC check that tests its own checkout at the default seeds prints: `PBT-RUN {root, seeds}`
// (the guard test of zero-test-property.test.mjs prints it from the receipts runProperty recorded), a summary with no failure and some
// pass, and none of the alternate copy's code loaded. The default seed of P1 is the one the suite pins (0x5eed01), written out here.
const DEFAULT_P1_SEED = 0x5eed01;
const OVERRIDE_SEED = 424242;
function ownCheckoutProblems(out, copy) {
  const problems = [];
  const line = out.split("\n").find((l) => l.startsWith("PBT-RUN "));
  if (!line) return ["no PBT-RUN line: the run did not reach the suite's guard"];
  const run = JSON.parse(line.slice("PBT-RUN ".length));
  if (fs.realpathSync(run.root) !== TRACKER) problems.push(`tested ${run.root}, not this checkout ${TRACKER}`);
  if (run.root === copy) problems.push("tested the alternate copy");
  if (run.seeds?.P1 !== DEFAULT_P1_SEED) problems.push(`P1 ran with seed ${run.seeds?.P1}, not the default ${DEFAULT_P1_SEED}`);
  if (Object.values(run.seeds ?? {}).includes(OVERRIDE_SEED)) problems.push(`a property ran with the exported seed ${OVERRIDE_SEED}`);
  if (Object.keys(run.seeds ?? {}).length === 0) problems.push("no property ran");
  if (!/^ℹ fail 0$/m.test(out) || !(Number(out.match(/^ℹ pass (\d+)$/m)?.[1]) > 0)) problems.push("the summary does not show a pass and no failure");
  return problems;
}

t("P-10.8 AC-6 run through its scrub with RT_TRACKER_ROOT, RT_ALLOW_TRACKER_ROOT=1 and RT_PBT_SEED exported still tests its own checkout at the default seed", (ctx, end) => {
  const ac6 = traceTable(fs.readFileSync(PLAN, "utf8")).find((r) => r.ac === "AC-6").cmd;
  assert.deepEqual(scrubProblems(ac6), []);
  // a marked alternate copy: a private tracker copy whose checker module records that it was loaded and refuses to judge
  const copy = makeTrackerCopy("s01-out-alt-copy-");
  ctx.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.mkdirSync(path.join(copy, "bin"));
  fs.writeFileSync(path.join(copy, "bin", "check-delta.mjs"),
    'import fs from "node:fs";\nimport path from "node:path";\nfs.writeFileSync(path.join(import.meta.dirname, "..", "ALTERNATE-COPY-LOADED"), "");\nexport const checkResult = () => { throw new Error("the alternate copy was used"); };\n');
  const exported = {
    RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1", RT_TRACKER_COPY_HANDOFF: handoffEnv(copy), RT_PBT_SEED: String(OVERRIDE_SEED),
    RT_TD: path.join(copy, "no-such-td"), RT_PBT_RUNS: "3", RT_PBT_PATH: "0", RT_PBT_PROPERTY: "P1", RT_PBT_NO_SHRINK: "1", NODE_TEST_CONTEXT: "child-v8",
  };
  const runAc = (cmd) => {
    const r = spawnSync("bash", ["-c", cmd], { cwd: REPO_ROOT, env: childEnv(exported), encoding: "utf8", timeout: 120_000 });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  // the real AC-6 command, scrub included
  const scrubbed = runAc(ac6);
  assert.equal(scrubbed.status, 0, scrubbed.out);
  assert.deepEqual(ownCheckoutProblems(scrubbed.out, copy), [], scrubbed.out);
  assert.ok(!fs.existsSync(path.join(copy, "ALTERNATE-COPY-LOADED")), "the alternate copy's code was never loaded");
  // control: the same command without the scrub does not test its own checkout at the default seed, so the observation above is not vacuous
  const bare = runAc(ac6.replace(/^env( -u \S+)+ /, ""));
  assert.notDeepEqual(ownCheckoutProblems(bare.out, copy), [], "without the scrub the exported overrides take effect");
  end();
});

// R-exec: every declared test reached its last statement
test("guard: executed-count", async () => {
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  // the exact tests this file declares, written out by hand (not read from the registrations): one removed or renamed fails here
  assert.deepEqual(guard.declared.map((d) => d.name).sort(), [
    "P-10.6 a fixture file with one todo counts as executed (pass+fail+todo) under R-exec",
    "P-10.6 the shard count reads the last summary line",
    "P-10.7 inside a test the line is a TAP diagnostic naming a fresh directory",
    "P-10.7 the line names the checkout's HEAD, and reports dirty when a tracked file differs from HEAD",
    "P-10.7 two consecutive calls create different, empty directories under RT_S01_OUT, and a directory is never reused",
    "P-10.8 AC-6 run through its scrub with RT_TRACKER_ROOT, RT_ALLOW_TRACKER_ROOT=1 and RT_PBT_SEED exported still tests its own checkout at the default seed",
    "P-10.8 every AC check command in the plan's trace table starts with the R-env env -u scrub, and a command missing one variable fails",
    "P-10.9 outside a git checkout it prints no-git in both fields instead of failing",
  ].sort());
  // calibration: a body that returns early is listed, and its test fails
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  await assert.rejects(body(true), /returned before its last statement/);
  assert.deepEqual(early.problems(), ["early"]);
});
