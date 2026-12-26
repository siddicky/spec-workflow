import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, initGitRepo, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-driver-");
after(env.cleanup);
const temporary = path.join(env.root, "tmp");
fs.mkdirSync(temporary);
const callersTemporary = process.env.TMPDIR;
process.env.TMPDIR = temporary;
after(() => {
  if (callersTemporary === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = callersTemporary;
});

const MODULE = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-driver.mjs");
const { runDriver } = await import(MODULE);

const COVERED = ["src/spend.mjs", "src/refill.mjs", "test/spend.test.mjs", "link.mjs", "gone.mjs"];
const guard = createReplayGuard(path.join(env.root, "repo"));
const { repo } = guard;
fs.mkdirSync(path.join(repo.dir, "test"));
fs.writeFileSync(path.join(repo.dir, "test/spend.test.mjs"), "const amount = 1;\n");
fs.writeFileSync(path.join(repo.dir, ".gitignore"), ".spec-ralph/\n");
fs.symlinkSync("src/spend.mjs", path.join(repo.dir, "link.mjs"));
repo.git("add", ".");
repo.git("commit", "-qm", "Add a test and a link");
fs.mkdirSync(path.join(repo.dir, ".spec-ralph/build"), { recursive: true });
fs.writeFileSync(path.join(repo.dir, ".spec-ralph/build/state.json"), '{"open":true}\n');
const EDIT = { text: fs.readFileSync(path.join(guard.conformanceDir, "edit.json"), "utf8"), covered: COVERED };

const INIT = '{"run":1,"action":"Init","inputs":{},"state":{"left":4}}';
const END = '{"run":1,"end":true}';
const ONE_RUN = `console.log(${JSON.stringify(`${INIT}\n${END}`)});\n`;

let drivers = 0;
function driverFolder(source) {
  const folder = path.join(env.root, `driver-${++drivers}`);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "driver.mjs"), source);
  return { folder, names: ["driver.mjs"] };
}

const requestFor = (source, { timeout_sec = 60, ...rest } = {}) => ({
  repo: repo.dir, commit: repo.head(), driverFiles: driverFolder(source), config: { driver: ["node", "driver.mjs"], timeout_sec }, runs: 1, ...rest,
});
const drive = (source, options) => runDriver(requestFor(source, options));

async function reasonOf(source, options) {
  const result = await drive(source, options);
  assert.deepEqual(Object.keys(result), ["reason"]);
  assert.deepEqual(fs.readdirSync(temporary), []);
  return result.reason;
}

function filesUnder(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return [path.relative(dir, file), entry.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file, "base64")];
  }));
}

function repoState() {
  const git = (...args) => {
    const r = spawnSync("git", ["--no-optional-locks", "-C", repo.dir, ...args], { encoding: "utf8", env: cleanChildEnv() });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  return { files: filesUnder(repo.dir), status: git("status", "--porcelain", "--ignored"), refs: git("for-each-ref"), worktrees: git("worktree", "list", "--porcelain") };
}

function isRunning(pid) {
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return state !== "" && !state.startsWith("Z");
}

async function noteIn(file) {
  for (const until = Date.now() + 20_000; Date.now() < until;) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (text.endsWith("\n")) return text.trim();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`${file} was not written`);
}

test("P-4.1 the driver sees its own copy, folders and environment, with and without the edit", async () => {
  const callers = path.join(env.root, "callers-config");
  fs.mkdirSync(callers);
  fs.writeFileSync(path.join(callers, "settings.json"), "the caller's\n");
  const source = `import fs from "node:fs";
import path from "node:path";
const seen = { ...process.env };
delete seen.__CF_USER_TEXT_ENCODING;
const listed = fs.readdirSync(seen.XDG_CONFIG_HOME);
fs.writeFileSync(path.join(seen.XDG_CONFIG_HOME, "settings.json"), "the driver's");
const state = { seen, listed, cwd: process.cwd(), driver: import.meta.dirname, args: process.argv.slice(2), code: JSON.stringify(fs.readFileSync("src/spend.mjs", "utf8")) };
fs.writeFileSync("src/spend.mjs", "overwritten");
console.log(JSON.stringify({ run: 1, action: "Init", inputs: {}, state }));
console.log(JSON.stringify({ run: 1, end: true }));
`;
  const original = fs.readFileSync(path.join(repo.dir, "src/spend.mjs"), "utf8");
  const edited = original.replace("if (amount > account.left) return false;", "if (amount < 1) return false;");
  const before = repoState();
  const callersConfig = process.env.XDG_CONFIG_HOME;
  try {
    for (const edit of [undefined, EDIT]) {
      const request = requestFor(source, { edit });
      process.env.REPLAY_CANARY = "seen";
      process.env.XDG_CONFIG_HOME = callers;
      process.env.GIT_DIR = path.join(env.root, "elsewhere");
      const { runs, reason } = await runDriver(request);
      delete process.env.GIT_DIR;
      assert.equal(reason, undefined);
      const { seen, listed, cwd, driver, args, code } = runs[0][0].state;
      const work = path.dirname(cwd);
      assert.equal(path.dirname(work), temporary);
      assert.deepEqual(Object.keys(seen).sort(), ["HOME", "LANG", "PATH", "TMPDIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"]);
      const { LANG, PATH, ...folders } = seen;
      assert.equal(new Set(Object.values(folders)).size, 6);
      for (const folder of [...Object.values(folders), driver]) assert.equal(path.dirname(folder), work);
      assert.deepEqual(listed, []);
      assert.deepEqual(args, ["--runs", "1"]);
      assert.equal(JSON.parse(code), edit ? edited : original);
      assert.deepEqual(fs.readdirSync(callers), ["settings.json"]);
      assert.equal(fs.readFileSync(path.join(callers, "settings.json"), "utf8"), "the caller's\n");
    }
  } finally {
    delete process.env.REPLAY_CANARY;
    delete process.env.GIT_DIR;
    if (callersConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = callersConfig;
  }
  assert.deepEqual(repoState(), before);
});

const WRITER = 'const fs = require("node:fs"); setInterval(() => fs.appendFileSync("written", "x"), 5);';
const withChild = (note, options, ending) => `import fs from "node:fs";
import { spawn } from "node:child_process";
const child = spawn(process.execPath, ["-e", ${JSON.stringify(WRITER)}], ${options});
child.unref();
fs.writeFileSync(${JSON.stringify(note)}, child.pid + " " + process.pid + "\\n");
while (!fs.existsSync("written")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
${ending}`;

test("P-4.2 however the driver ends, the repo is as before, its folder is gone and its child process has ended", async () => {
  const before = repoState();
  const endings = {
    well: { ending: ONE_RUN },
    crashed: { ending: 'throw new Error("no such account");', why: "the driver ended with exit 1: Error: no such account" },
    limit: { ending: "setInterval(() => {}, 1000);", timeout_sec: 4, why: "the driver did not end within 4 s" },
    edit: { ending: ONE_RUN, edit: EDIT },
  };
  for (const [name, { ending, why, ...options }] of Object.entries(endings)) {
    const note = path.join(env.root, `pid-${name}`);
    const { runs, reason } = await drive(withChild(note, '{ stdio: "inherit" }', ending), options);
    assert.equal(reason, why, name);
    assert.equal(runs?.length, why ? undefined : 1, name);
    for (const pid of fs.readFileSync(note, "utf8").trim().split(" ")) assert.equal(isRunning(pid), false, `${name}: ${pid} is running`);
    assert.deepEqual(fs.readdirSync(temporary), [], name);
    assert.deepEqual(repoState(), before, name);
  }
});

const CALLER = "const { runDriver } = await import(process.argv[1]); await runDriver(JSON.parse(process.argv[2]));";
const startCaller = (request) => spawn(process.execPath, ["--input-type=module", "-e", CALLER, MODULE, JSON.stringify(request)], { stdio: "ignore", env: cleanChildEnv() });

test("P-4.2 the repo is as before when the process that called runDriver is killed, and a signal it can catch leaves nothing", async () => {
  const before = repoState();
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    const note = path.join(env.root, `pid-${signal}`);
    const caller = startCaller(requestFor(withChild(note, '{ stdio: "ignore", detached: true }', "setInterval(() => {}, 1000);"), { edit: EDIT }));
    const pids = (await noteIn(note)).split(" ").map(Number);
    const ended = once(caller, "exit");
    caller.kill(signal);
    assert.deepEqual(await ended, [null, signal]);
    assert.deepEqual(repoState(), before);
    if (signal === "SIGTERM") {
      assert.deepEqual(pids.filter(isRunning), []);
      assert.deepEqual(fs.readdirSync(temporary), []);
    }
    for (const pid of pids.filter(isRunning)) process.kill(pid, "SIGKILL");
  }
  for (const name of fs.readdirSync(temporary)) fs.rmSync(path.join(temporary, name), { recursive: true, force: true, maxRetries: 5 });
});

test("descendants that left the process group and lost their parent are killed, and other processes are not", async () => {
  const bystander = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  const orphanNote = path.join(env.root, "pid-orphan");
  const shellNote = path.join(env.root, "pid-shell");
  const parentOfOrphan = `const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", cwd: "/" });
require("node:fs").writeFileSync(${JSON.stringify(orphanNote)}, child.pid + "\\n");
child.unref();`;
  const source = `import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
spawnSync(process.execPath, ["-e", ${JSON.stringify(parentOfOrphan)}]);
const shell = spawn("/bin/sh", ["-c", "while :; do sleep 1; done"], { detached: true, stdio: "ignore", env: {} });
fs.writeFileSync(${JSON.stringify(shellNote)}, shell.pid + "\\n");
fs.writeSync(1, ${JSON.stringify(`${INIT}\n${END}\n`)});
process.exit(0);
`;
  try {
    const { runs, reason } = await drive(source);
    assert.equal(reason, undefined);
    assert.equal(runs.length, 1);
    for (const note of [orphanNote, shellNote]) assert.equal(isRunning(fs.readFileSync(note, "utf8").trim()), false, note);
    assert.equal(isRunning(bystander.pid), true);
  } finally {
    bystander.kill("SIGKILL");
  }
});

test("a process that the driver started is killed without a mark or path of the run, and one that only uses the run's folders is not", async () => {
  const placeNote = path.join(env.root, "place");
  const shellNote = path.join(env.root, "pid-bare-shell");
  const source = `import { spawn } from "node:child_process";
import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(placeNote)}, process.cwd() + "\\n");
while (!fs.existsSync("go")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
const shell = spawn("/bin/sh", ["-c", "while :; do sleep 1; done"], { detached: true, stdio: "ignore", env: {}, cwd: "/" });
fs.writeFileSync(${JSON.stringify(shellNote)}, shell.pid + "\\n");
fs.writeSync(1, ${JSON.stringify(`${INIT}\n${END}\n`)});
process.exit(0);
`;
  const pids = [];
  try {
    const driven = drive(source);
    const copy = await noteIn(placeNote);
    const work = path.dirname(copy);
    const similar = { HOME: path.join(work, "home"), TMPDIR: path.join(work, "tmp"), XDG_STATE_HOME: path.join(work, "state"), LANG: "C.UTF-8" };
    const started = spawnSync("/bin/sh", ["-c", '"$0" -e "setTimeout(() => {}, 60000)" > open 2>&1 < /dev/null & echo $!', process.execPath], { cwd: copy, env: similar, encoding: "utf8" });
    const bystander = started.stdout.trim();
    pids.push(bystander);
    fs.writeFileSync(path.join(copy, "go"), "");
    const { runs, reason } = await driven;
    pids.push(fs.readFileSync(shellNote, "utf8").trim());
    assert.equal(reason, undefined);
    assert.equal(runs.length, 1);
    assert.deepEqual(pids.map(isRunning), [true, false]);
  } finally {
    for (const pid of pids.filter(isRunning)) process.kill(Number(pid), "SIGKILL");
  }
});

test("the driver runs the code of the commit and not of the working copy, and its lines come back run by run", async () => {
  const file = path.join(repo.dir, "src/refill.mjs");
  const committed = fs.readFileSync(file, "utf8");
  const request = {
    repo: repo.dir, commit: repo.head(), driverFiles: { folder: guard.conformanceDir, names: ["driver.mjs"] },
    config: { driver: ["node", "./driver.mjs"], timeout_sec: 60 }, runs: 3,
  };
  fs.writeFileSync(file, committed.replace("LIMIT = 4", "LIMIT = 9"));
  try {
    const { runs, reason } = await runDriver(request);
    assert.equal(reason, undefined);
    assert.deepEqual(runs.map((run) => run.length), [6, 6, 6]);
    assert.deepEqual(runs[0][0], { run: 1, action: "Init", inputs: {}, state: { left: 4, refills: 0, Level: "ok" } });
    assert.deepEqual(runs[2][1], { run: 3, action: "Refill", inputs: {}, state: { left: 4, refills: 0, Level: "ok" }, refused: true });
  } finally {
    fs.writeFileSync(file, committed);
  }
});

const SHOW_WORDS = `import fs from "node:fs";
fs.writeFileSync(new URL("./sidecar.txt", import.meta.url), "replayed");
const state = { driver: import.meta.filename, cwd: process.cwd(), args: process.argv.slice(2) };
console.log(JSON.stringify({ run: 1, action: "Init", inputs: {}, state }));
console.log(JSON.stringify({ run: 1, end: true }));
`;

function repoWithDriver(name) {
  const primary = initGitRepo(path.join(env.root, name), {
    "conformance/driver.mjs": SHOW_WORDS,
    "conformance/lib/data.json": "{}\n",
    "conformance/sidecar.txt": "original\n",
    "conformance/undeclared.mjs": SHOW_WORDS,
    "src/app.mjs": "export const ok = true;\n",
  });
  const linked = path.join(env.root, `${name}-linked`);
  primary.git("worktree", "add", "-q", "--detach", linked);
  const folder = path.join(primary.dir, "conformance");
  const link = path.join(env.root, `${name}-link`);
  fs.symlinkSync(folder, link);
  const fileLink = path.join(env.root, `${name}-driver-link.mjs`);
  fs.symlinkSync(path.join(folder, "driver.mjs"), fileLink);
  const files = () => [primary.dir, linked].map(filesUnder);
  const call = (driver, options) => runDriver({
    repo: primary.dir, commit: primary.head(), driverFiles: { folder, names: ["driver.mjs", "lib/data.json", "sidecar.txt"] },
    config: { driver, timeout_sec: 60 }, runs: 1, ...options,
  });
  return { primary, linked, folder, link, fileLink, files, call };
}

const fromTheCopy = (target) => path.relative(path.join(temporary, "guard-replay-000000", "copy"), target);

test("a word that names a file of the driver means the copied file, however it is written", async () => {
  const { folder, link, fileLink, files, call } = repoWithDriver("spelled");
  const before = files();
  const spellings = [
    "driver.mjs", "./driver.mjs", "lib/../driver.mjs", "none/../driver.mjs", "../conformance/driver.mjs",
    path.join(folder, "driver.mjs"), `${folder}/lib/../driver.mjs`, `${folder}//driver.mjs`,
    path.join(link, "driver.mjs"), `${link}/lib/../driver.mjs`, `${link}/../conformance/driver.mjs`, fileLink,
    fromTheCopy(path.join(folder, "driver.mjs")),
  ];
  for (const word of spellings) {
    const { runs, reason } = await call(["node", word, word, `--driver=${word}`, `driver=${word}`]);
    assert.equal(reason, undefined, word);
    const { driver, cwd, args } = runs[0][0].state;
    const copied = path.join(path.dirname(cwd), "driver", "driver.mjs");
    assert.equal(driver, copied, word);
    assert.deepEqual(args, [copied, `--driver=${copied}`, `driver=${copied}`, "--runs", "1"], word);
    assert.deepEqual(files(), before, word);
  }
  const equals = driverFolder(SHOW_WORDS);
  fs.writeFileSync(path.join(equals.folder, "a=driver.mjs"), "");
  const named = await call(["node", "driver.mjs", "./a=driver.mjs"], { driverFiles: { ...equals, names: ["driver.mjs", "a=driver.mjs"] } });
  assert.equal(path.basename(named.runs[0][0].state.args[0]), "a=driver.mjs");
  assert.equal(path.dirname(named.runs[0][0].state.args[0]), path.dirname(named.runs[0][0].state.driver));
  const { href } = pathToFileURL(path.join(folder, "lib/data.json"));
  const { runs, reason } = await call(["node", "driver.mjs", href, `--data=${href}?a=b`, "--data=lib/data.json"]);
  assert.equal(reason, undefined);
  const { cwd, args } = runs[0][0].state;
  const copied = path.join(path.dirname(cwd), "driver/lib/data.json");
  assert.deepEqual(args, [pathToFileURL(copied).href, `--data=${pathToFileURL(copied).href}?a=b`, `--data=${copied}`, "--runs", "1"]);
});

test("a word that leads elsewhere into the driver's folder or the repo is refused by name, and the driver is not started", async () => {
  const { primary, linked, folder, link, files, call } = repoWithDriver("led");
  const outside = path.join(env.root, "led-driver");
  fs.cpSync(folder, outside, { recursive: true });
  const started = path.join(env.root, "led-started");
  fs.writeFileSync(path.join(outside, "driver.mjs"), `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(started)}, "");\n${ONE_RUN}`);
  const before = [...files(), filesUnder(outside)];
  const places = [
    path.join(folder, "undeclared.mjs"), folder, path.join(link, "undeclared.mjs"), `${link}/../src/app.mjs`,
    primary.dir, path.join(primary.dir, "src/app.mjs"), path.join(primary.dir, ".git"), path.join(primary.dir, ".git/HEAD"),
    linked, path.join(linked, "src/app.mjs"), path.join(linked, "conformance/driver.mjs"),
    outside, path.join(outside, "undeclared.mjs"), pathToFileURL(path.join(primary.dir, "src/app.mjs")).href,
    fromTheCopy(path.join(primary.dir, "src/app.mjs")), path.join(primary.dir, "src/not-there-yet.txt"),
  ];
  for (const place of places) {
    for (const word of [place, `--option=${place}`, `NAME=${place}`]) {
      const result = await call(["node", "driver.mjs", word], { driverFiles: { folder: outside, names: ["driver.mjs"] } });
      assert.deepEqual(result, { reason: `the word ${JSON.stringify(word)} of the driver's command leads into the repo or the driver's real folder` });
      assert.equal(fs.existsSync(started), false, word);
      assert.deepEqual(fs.readdirSync(temporary), [], word);
    }
  }
  assert.deepEqual([...files(), filesUnder(outside)], before);
});

test("a word that leads to the copy, to no place or outside the repo is left as it is, also when the run's folder lies in the driver's", async () => {
  const { folder, call } = repoWithDriver("left");
  const words = ["src/app.mjs", "--file=src/app.mjs", ".", "conformance/undeclared.mjs", "--none", "--none=", "a=b=c", "/usr/bin/env", "--program=/usr/bin/env", "https://localhost/a"];
  for (const driverFiles of [{ folder, names: ["driver.mjs"] }, { folder: env.root, names: ["left/conformance/driver.mjs"] }]) {
    const { runs, reason } = await call(["node", path.join(folder, "driver.mjs"), ...words], { driverFiles });
    assert.equal(reason, undefined);
    assert.deepEqual(runs[0][0].state.args, [...words, "--runs", "1"]);
  }
});

test("an edit that is not exact, or not of covered code, is refused", async () => {
  const one = { file: "src/spend.mjs", before: "return true;", after: "return false;" };
  const refusals = [
    [{ edits: [{ ...one, before: "account.left" }] }, /edit 1: before is found more than once in src\/spend\.mjs/],
    [{ edits: [{ ...one, before: "account.right" }] }, /edit 1: before is not found in src\/spend\.mjs/],
    [{ edits: [{ ...one, before: "" }] }, /before is not found/],
    [{ edits: [{ ...one, after: one.before }] }, /changes nothing/],
    [{ edits: [one, { ...one, before: "  return false;\n}", after: "  return true;\n}" }] }, /change nothing in src\/spend\.mjs/],
    [{ edits: [{ ...one, file: ".gitignore" }] }, /"\.gitignore" is not a file that Coverage\.json covers/],
    [{ edits: [{ ...one, file: "test/spend.test.mjs", before: "amount", after: "sum" }] }, /is a test file/],
    [{ edits: [{ ...one, file: "../src/spend.mjs" }] }, /leaves the repo/],
    [{ edits: [{ ...one, file: path.join(repo.dir, "src/spend.mjs") }] }, /absolute path/],
    [{ edits: [{ ...one, file: "link.mjs" }] }, /not a regular file/],
    [{ edits: [{ ...one, file: "gone.mjs" }] }, /not a regular file/],
    [{ edits: [{ ...one, why: "it removes the guard" }] }, /unknown key "why"/],
    [{ edits: [one], schema_version: 1 }, /unknown key "schema_version"/],
    [{ edits: [{ ...one, after: 1 }] }, /needs the texts/],
    [{ edits: [] }, /no edit/],
    ['{"edits": [{"file": "src/spend.mjs", "before": "x", "before": "return true;", "after": "y"}]}', /"before" is there twice/],
    ["{", /cannot be read/],
  ];
  for (const [edit, why] of refusals) {
    const text = typeof edit === "string" ? edit : JSON.stringify(edit);
    const reason = await reasonOf(ONE_RUN, { edit: { text, covered: COVERED } });
    assert.match(reason, /^the edit is refused: /);
    assert.match(reason, why);
  }
});

test("an edit of a file that Spec A's twins may not edit is refused, although it is covered", async () => {
  const text = "export const on = true;\n";
  const files = ["src/app.mjs", "src/start.mjs", "vitest.config.mjs", "checks/app.mjs", "tools/verify.mjs"];
  const other = initGitRepo(path.join(env.root, "policy"), {
    ...Object.fromEntries(files.map((file) => [file, text])),
    "package.json": '{"scripts":{"check":"node src/start.mjs"}}\n',
  });
  const known = { covered: files, testGlobs: ["checks/**"], checks: ["node tools/verify.mjs"] };
  const editOf = (file) => ({ ...known, text: JSON.stringify({ edits: [{ file, before: "true", after: "false" }] }) });
  const request = (file) => ({ repo: other.dir, commit: other.head(), edit: editOf(file) });
  const refusals = {
    "src/start.mjs": /stands in package\.json, which the check runs/,
    "vitest.config.mjs": /says how checks run/,
    "checks/app.mjs": /is a test file/,
    "tools/verify.mjs": /is named by a check/,
  };
  const before = filesUnder(other.dir);
  for (const [file, why] of Object.entries(refusals)) {
    const reason = await reasonOf(ONE_RUN, request(file));
    assert.match(reason, /^the edit is refused: /);
    assert.match(reason, why);
  }
  const { runs, reason } = await drive(ONE_RUN, request("src/app.mjs"));
  assert.equal(reason, undefined);
  assert.equal(runs.length, 1);
  assert.deepEqual(filesUnder(other.dir), before);
});

test("a value that the trace check cannot read gives a reason with the run and the line, at every depth", async () => {
  const output = (part, value) => {
    const line = { run: 1, action: "Spend", inputs: {}, state: { left: 3 } };
    line[part] = { ...line[part], unobserved: value };
    return `process.stdout.write(${JSON.stringify(`${INIT}\n${JSON.stringify(line)}\n${END}`)});`;
  };
  const readable = [true, -3, "a ~", [], [1, [false]], { a: { b: "x" } }, { $set: [{ a: 1 }, { a: 2 }] }];
  const { runs, reason } = await drive(output("state", readable));
  assert.equal(reason, undefined);
  assert.deepEqual(runs[0][1].state, { left: 3, unobserved: readable });
  const unreadable = [
    ["state", null], ["inputs", null], ["state", [1, { a: null }]], ["inputs", { $set: [{ $set: 1 }] }], ["state", { $set: [1], more: 2 }],
    ["inputs", ["two\nlines"]], ["state", { a: "\u00e9" }],
  ];
  for (const [part, value] of unreadable) {
    assert.match(await reasonOf(output(part, value)), new RegExp(`^line 2 of the driver's output cannot be read: run 1 has "unobserved" in its ${part}: .* is not a value`));
  }
});

test("a number that is refused in inputs or state gives a reason with the run and the line, at every depth", async () => {
  const second = (line) => line.replace('"run":1', '"run":2');
  for (const number of ["1.5", "1e400", "9007199254740993"]) {
    for (const part of ["inputs", "state"]) {
      for (const value of [number, `[1,${number}]`, `{"$set":[{"a":${number}}]}`]) {
        const line = '{"run":2,"action":"Spend","inputs":{},"state":{}}'.replace(`"${part}":{}`, () => `"${part}":{"left":3,"spent":${value}}`);
        const output = [INIT, END, second(INIT), line, second(END)].join("\n");
        const reason = await reasonOf(`process.stdout.write(${JSON.stringify(output)});`, { runs: 2 });
        assert.equal(reason, `line 4 of the driver's output cannot be read: run 2 has "spent" in its ${part}: ${number} is not a whole number that can be read exactly`);
      }
    }
  }
});

test("output that is not exactly the runs asked for gives a reason and no runs", async () => {
  const step = '{"run":1,"action":"Spend","inputs":{"amount":1},"state":{"left":3}}';
  const second = `${INIT}\n${END}`.replaceAll('"run":1', '"run":2');
  const between = (line) => `${INIT}\n${line}\n${END}`;
  const outputs = [
    ["", /made 0 runs and not the 1/],
    [`${INIT}\n${END}\n${second}`, /made 2 runs and not the 1/],
    [`${step}\n${END}`, /line 1 .*does not start with Init/],
    [`${INIT}\n${step}`, /run 1 of the driver has no end/],
    [`${INIT}\n${second}`, /line 2 .*run 1 has not ended/],
    [second, /line 1 .*run 1 comes next/],
    [between(INIT), /line 2 .*second Init/],
    [`${INIT}\n${END}\nready`, /line 3 /],
    [between(""), /line 2 /],
    [between("[]"), /line 2 .*not an object/],
    [between(step.replace('"state"', '"note":"x","state"')), /unknown key "note"/],
    [between(step.replace('"left":3', '"left":3,"left":2')), /"left" is there twice/],
    [between(step.replace("3}", "9007199254740993}")), /not a whole number that can be read exactly/],
    [between(step.replace('"run":1', '"run":"1"')), /number of its run/],
    [between(step.replace('"Spend"', "7")), /no action/],
    [between(step.replace('{"amount":1}', "[1]")), /inputs are not an object/],
    [between(step.replace('{"left":3}', "null")), /state is not an object/],
    [between(step.replace("}}", '},"refused":"yes"}')), /refused is not true or false/],
    [`${INIT}\n${END.replace("true", "1")}`, /"end": true/],
  ];
  for (const [output, why] of outputs) assert.match(await reasonOf(`process.stdout.write(${JSON.stringify(output)});`), why);
  assert.match(await reasonOf(`${ONE_RUN}process.stdout.write(Buffer.from([0xff]));`), /not UTF-8/);
  assert.match(await reasonOf(`${ONE_RUN}process.exitCode = 3;`), /ended with exit 3/);
  assert.match(await reasonOf(`${ONE_RUN}process.kill(process.pid, "SIGKILL");`), /killed by SIGKILL/);
});

test("a request that cannot be run gives a reason", async () => {
  const requests = [
    [{ commit: "HEAD" }, /not 40 hex digits/],
    [{ commit: "0".repeat(40) }, /cat-file failed/],
    [{ commit: repo.git("rev-parse", "HEAD^{tree}") }, /is not a commit/],
    [{ repo: temporary }, /rev-parse failed/],
    [{ runs: 0 }, /number of runs/],
    [{ timeout_sec: 1e9 }, /timeout_sec/],
    [{ config: { driver: "node driver.mjs", timeout_sec: 5 } }, /list of words/],
    [{ config: { driver: ["no-such-program"], timeout_sec: 5 } }, /did not start/],
  ];
  for (const [options, why] of requests) assert.match(await reasonOf(ONE_RUN, options), why);
  const before = repoState();
  process.env.TMPDIR = repo.dir;
  try {
    const { runs, reason } = await drive(ONE_RUN);
    assert.equal(reason, undefined);
    assert.equal(runs.length, 1);
  } finally {
    process.env.TMPDIR = temporary;
  }
  assert.deepEqual(repoState(), before);
});

test("the run's folder is in no checkout of the repo and not in its git folder, also through a link", async () => {
  const primary = initGitRepo(path.join(env.root, "primary"));
  const linked = path.join(env.root, "linked");
  const sibling = path.join(env.root, "sibling");
  for (const dir of [linked, sibling]) primary.git("worktree", "add", "-q", "--detach", dir);
  const build = path.join(primary.dir, ".spec-ralph/build");
  fs.mkdirSync(build, { recursive: true });
  const link = path.join(env.root, "link-to-build");
  fs.symlinkSync(build, link);
  const source = `import fs from "node:fs";
fs.writeFileSync("written", "x");
console.log(JSON.stringify({ run: 1, action: "Init", inputs: {}, state: { cwd: process.cwd() } }));
console.log(JSON.stringify({ run: 1, end: true }));
`;
  const request = { repo: linked, commit: primary.head() };
  const before = [primary.dir, linked, sibling].map(filesUnder);
  try {
    for (const folder of [linked, primary.dir, build, link, path.join(sibling, "src"), path.join(primary.dir, ".git")]) {
      process.env.TMPDIR = folder;
      const { runs, reason } = await drive(source, request);
      assert.equal(reason, undefined, folder);
      assert.equal(path.dirname(path.dirname(runs[0][0].state.cwd)), fs.realpathSync("/tmp"), folder);
    }
    primary.git("config", "core.worktree", "/");
    process.env.TMPDIR = build;
    assert.deepEqual(await drive(source, { ...request, repo: primary.dir }), { reason: `every folder for temporary files lies in the repo: ${build}, /tmp` });
    primary.git("config", "--unset", "core.worktree");
  } finally {
    process.env.TMPDIR = temporary;
  }
  const withoutConfig = (files) => Object.fromEntries(Object.entries(files).filter(([name]) => name !== ".git/config"));
  assert.deepEqual([primary.dir, linked, sibling].map(filesUnder).map(withoutConfig), before.map(withoutConfig));
});

test("a link in the driver's folder and a file outside it are not copied", async () => {
  const secret = path.join(env.root, "secret.txt");
  fs.writeFileSync(secret, "not for the driver");
  const { folder } = driverFolder(ONE_RUN);
  fs.symlinkSync(secret, path.join(folder, "data.txt"));
  fs.symlinkSync(env.root, path.join(folder, "up"));
  for (const [name, why] of [["data.txt", /symbolic link/], ["up/secret.txt", /symbolic link/], ["../secret.txt", /not the name/], ["none.txt", /not a file/]]) {
    assert.match(await reasonOf(ONE_RUN, { driverFiles: { folder, names: ["driver.mjs", name] } }), why);
  }
});

test("a link of the commit that does not end in the copy is refused, also when nothing is there yet", async () => {
  for (const [n, target] of [env.root, "../../outside", "missing/file"].entries()) {
    const other = initGitRepo(path.join(env.root, `links-${n}`), { "a.txt": "a\n" });
    fs.symlinkSync(target, path.join(other.dir, "out"));
    other.git("add", ".");
    other.git("commit", "-qm", "Add a link");
    assert.match(await reasonOf(ONE_RUN, { repo: other.dir, commit: other.head() }), /symbolic link that does not end in the copy: out/);
  }
});

test("hooks, filters and settings of the repo, a submodule and a name with a newline leave the repo as it is", async () => {
  const other = initGitRepo(path.join(env.root, "settings"), { "a.txt": "text\n", "new\nline.txt": "odd\n", ".gitattributes": "a.txt filter=mark\n" });
  other.git("update-index", "--add", "--cacheinfo", `160000,${other.head()},sub`);
  other.git("commit", "-qm", "Add a submodule");
  const commit = other.head();
  const mark = path.join(other.dir, "mark.sh");
  fs.writeFileSync(mark, `#!/bin/sh\necho ran >> "${path.join(other.dir, "ran")}"\necho filtered\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(other.dir, ".git/hooks"), { recursive: true });
  const settings = { "filter.mark.smudge": `"${mark}"`, "filter.mark.required": "true", "core.splitIndex": "true", "core.autocrlf": "true" };
  for (const [name, value] of Object.entries(settings)) other.git("config", name, value);
  fs.copyFileSync(mark, path.join(other.dir, ".git/hooks/post-index-change"));
  const before = filesUnder(other.dir);
  const source = `import fs from "node:fs";
const seen = { names: fs.readdirSync(".").sort(), text: fs.readFileSync("a.txt", "utf8"), odd: fs.readFileSync("new\\nline.txt", "utf8"), sub: fs.readdirSync("sub") };
const state = { seen: JSON.stringify(seen) };
console.log(JSON.stringify({ run: 1, action: "Init", inputs: {}, state }));
console.log(JSON.stringify({ run: 1, end: true }));
`;
  const { runs, reason } = await drive(source, { repo: other.dir, commit });
  assert.equal(reason, undefined);
  assert.deepEqual(JSON.parse(runs[0][0].state.seen), { names: [".gitattributes", "a.txt", "new\nline.txt", "sub"], text: "text\n", odd: "odd\n", sub: [] });
  assert.deepEqual(filesUnder(other.dir), before);
});

test("folders that the driver closed are removed, and a link in them is not followed", async () => {
  const before = repoState();
  const { runs, reason } = await drive(`import fs from "node:fs";
fs.mkdirSync("closed/inner", { recursive: true });
fs.writeFileSync("closed/inner/file", "x");
fs.symlinkSync(${JSON.stringify(repo.dir)}, "closed/repo");
fs.chmodSync("closed/inner", 0);
fs.chmodSync("closed", 0o500);
${ONE_RUN}`);
  assert.equal(reason, undefined);
  assert.equal(runs.length, 1);
  assert.deepEqual(fs.readdirSync(temporary), []);
  assert.deepEqual(repoState(), before);
});
