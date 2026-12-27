import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-record-replay-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const RECORDER = path.join(SCRIPTS, "guard-record.mjs");
const REPLAY = path.join(SCRIPTS, "guard-replay.mjs");
const { renderSection, withdrawPass } = await import(pathToFileURL(RECORDER));
const { addResult } = await import(pathToFileURL(path.join(SCRIPTS, "replay-results.mjs")));

const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const LINE = "  - model and code: ";
const CHECKER_FILES = ["runner.stdout", "runner.stderr", "runner.json", "tlc"];
const read = (file) => fs.readFileSync(file, "utf8");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

const realJava = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));
assert.ok(realJava, "there is no java");
const bin = path.join(env.root, "bin");
const checkerTmp = path.join(env.root, "checker-tmp");
fs.mkdirSync(bin);
fs.mkdirSync(checkerTmp);
fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
[ "$1" = -version ] && exec "${realJava}" "$@"
if [ -n "$CHECKER_HOLD" ] && mkdir "$CHECKER_HOLD/started" 2>/dev/null; then
  while [ ! -e "$CHECKER_HOLD/go" ]; do sleep 0.02; done
fi
own=$(mktemp -d "${checkerTmp}/run.XXXXXX") || exit 1
exec "${realJava}" "-Djava.io.tmpdir=$own" "$@"
`, { mode: 0o755 });

const lockWatch = path.join(env.root, "lock-watch.mjs");
fs.writeFileSync(lockWatch, `import fs from "node:fs";
const { openSync } = fs;
fs.openSync = (file, flags, ...rest) => {
  try {
    return openSync(file, flags, ...rest);
  } catch (err) {
    if (err.code === "EEXIST" && String(file).endsWith(".guards.lock")) fs.writeFileSync(process.env.LOCK_WAITED, "");
    throw err;
  }
};
`);

function run(args, extraEnv = {}) {
  const childEnv = cleanChildEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...extraEnv });
  for (const name of ["TLC_CMD", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW"]) delete childEnv[name];
  const child = spawn(process.execPath, args, { cwd: env.root, env: childEnv });
  const output = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"]) child[name].on("data", (chunk) => { output[name] += chunk; });
  let hasEnded = false;
  const ended = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exit) => { hasEnded = true; resolve({ exit, ...output }); });
  });
  const reaches = async (file) => {
    while (!fs.existsSync(file)) {
      assert.equal(hasEnded, false, `ended before ${path.basename(file)}: ${output.stderr}`);
      await sleep(10);
    }
  };
  return { ended, reaches, kill: () => child.kill("SIGKILL") };
}

const fullDisk = path.join(env.root, "full-disk.mjs");
fs.writeFileSync(fullDisk, `import fs from "node:fs";
const { renameSync } = fs;
fs.renameSync = (from, to) => {
  if (/\\/results\\/[^/]+\\.json$/.test(String(to))) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  return renameSync(from, to);
};
`);

/** Moves a result once the recorder has made its attempt and read the replays, when it reads the known-issues file for the last time. */
const lateMove = path.join(env.root, "late-move.mjs");
fs.writeFileSync(lateMove, `import fs from "node:fs";
const { mkdirSync, readFileSync, renameSync } = fs;
let hasAttempt = false;
let hasMoved = false;
fs.mkdirSync = (dir, ...rest) => {
  if (/\\.guards\\.evidence\\/KI-1\\/[^/]+$/.test(String(dir))) hasAttempt = true;
  return mkdirSync(dir, ...rest);
};
fs.readFileSync = (file, ...rest) => {
  if (hasAttempt && !hasMoved && String(file).endsWith(".known-issues.md")) {
    hasMoved = true;
    renameSync(process.env.MOVE_FROM, process.env.MOVE_TO);
  }
  return readFileSync(file, ...rest);
};
`);
const preload = (file) => ["--import", pathToFileURL(file).href];

function snapshot(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .filter((file) => !file.startsWith(`.git${path.sep}`));
  return new Map(files.map((file) => [file, read(path.join(dir, file))]));
}
const differing = (before, now) => [...new Set([...before.keys(), ...now.keys()])].filter((file) => before.get(file) !== now.get(file)).sort();

let guards = 0;
function makeGuard() {
  const guard = createReplayGuard(path.join(env.root, `repo-${++guards}`));
  const { repo, specsDir, modelDir, conformanceDir } = guard;
  const files = {
    known: path.join(specsDir, "demo.known-issues.md"),
    guards: path.join(specsDir, "demo.guards.md"),
    lock: path.join(specsDir, "demo.guards.lock"),
    results: path.join(conformanceDir, "results"),
    driver: path.join(conformanceDir, "driver.mjs"),
    model: path.join(modelDir, "Budget.tla"),
    spend: path.join(repo.dir, "src/spend.mjs"),
    take: path.join(repo.dir, "src/take.mjs"),
  };
  const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
  const namesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
  const edit = (file, before, now) => {
    const text = read(file);
    assert.equal(text.split(before).length, 2, `${before} is there once`);
    fs.writeFileSync(file, text.replace(before, () => now));
  };

  const startRecording = (extraEnv, nodeArgs = []) => {
    const earlier = namesIn(entryDir);
    const child = run([...nodeArgs, RECORDER, specsDir, "demo", "KI-1", modelDir, "--commit", repo.head()], extraEnv);
    const ended = child.ended.then(({ exit, stderr }) => {
      const added = namesIn(entryDir).filter((name) => !earlier.includes(name));
      assert.equal(added.length, 1, stderr);
      const dir = path.join(entryDir, added[0]);
      const checkerOutput = CHECKER_FILES.filter((name) => fs.existsSync(path.join(dir, name)));
      return { exit, stderr, attempt: added[0], checkerOutput, result: JSON.parse(read(path.join(dir, "result.json"))) };
    });
    return { ...child, ended };
  };

  const startReplay = (nodeArgs = [], extraEnv = {}) => run([...nodeArgs, REPLAY, specsDir, "demo", "KI-1", modelDir, "--commit", repo.head()], extraEnv);

  return {
    ...guard,
    files,
    edit,
    startRecording,
    startReplay,
    claims: () => namesIn(files.results).filter((name) => !name.endsWith(".json")),
    record: () => startRecording().ended,
    async replay() {
      const earlier = namesIn(files.results);
      const { exit, stdout, stderr } = await startReplay().ended;
      const [name] = namesIn(files.results).filter((one) => !earlier.includes(one));
      assert.ok(name, stderr);
      const file = path.join(files.results, name);
      const { facts, commit } = JSON.parse(read(file));
      return { exit, lastLine: stdout.trimEnd().split("\n").at(-1), stderr, id: name.replace(/\.json$/, ""), file, commit, rejected: facts.first_rejected };
    },
    status: () => read(files.known).split("\n").find((line) => line.startsWith("| KI-1 |")).split("|").at(-2).trim(),
    section: () => /<!-- guard:KI-1:begin -->\n[^]*?<!-- guard:KI-1:end -->/.exec(read(files.guards))[0],
    makeModelDisagree: () => edit(files.model, "left # Limit", "left \\in 1..(Limit - 1)"),
    repairModel: () => edit(files.model, "left \\in 1..(Limit - 1)", "left # Limit"),
    commitCode: (message) => repo.git("commit", "-qm", message, "--", "src/spend.mjs"),
    holdLock() {
      const holder = `${process.pid} ${Date.now()} ${"a".repeat(12)}\n`;
      fs.writeFileSync(files.lock, holder, { flag: "wx" });
      return holder;
    },
  };
}

const modelLines = (section) => section.split("\n").filter((line) => line.includes("model and code:"));
const disagreement = ({ id, rejected }) => `disagrees with the code (replay ${id}, run ${rejected.run}, line ${rejected.line})`;

function assertDisagrees(replay) {
  assert.equal(replay.exit, 1, replay.stderr);
  assert.match(replay.lastLine, /^disagrees: /);
}

function assertBlockedUnchecked(recorded, reason) {
  assert.equal(recorded.exit, 2, recorded.stderr);
  assert.equal(recorded.result.outcome, "blocked");
  assert.match(recorded.result.reason, reason);
  assert.deepEqual(recorded.checkerOutput, []);
}

function assertPassed(recorded) {
  assert.equal(recorded.exit, 0, recorded.stderr);
  assert.equal(recorded.result.outcome, "pass");
  assert.deepEqual(recorded.checkerOutput, CHECKER_FILES);
}

/** The result of a real replay that disagreed, taken out of the folder, on a guard whose model has been repaired. */
async function guardWithResultAside() {
  const guard = makeGuard();
  guard.makeModelDisagree();
  const disagreed = await guard.replay();
  assertDisagrees(disagreed);
  guard.repairModel();
  const aside = path.join(env.root, `${path.basename(guard.repo.dir)}-result.json`);
  fs.renameSync(disagreed.file, aside);
  return { guard, disagreed, putBack: () => fs.renameSync(aside, disagreed.file) };
}

test("P-6.1 after a replay that disagreed every recording is blocked without the checker, until a later replay agrees", async () => {
  const guard = makeGuard();
  guard.makeModelDisagree();
  const before = snapshot(guard.repo.dir);
  const disagreed = await guard.replay();
  assertDisagrees(disagreed);
  assert.deepEqual(differing(before, snapshot(guard.repo.dir)), [path.relative(guard.repo.dir, disagreed.file)], "an entry with no attempt is left alone");

  const names = new RegExp(`${disagreed.id}, run ${disagreed.rejected.run}\\b`);
  assertBlockedUnchecked(await guard.record(), names);
  guard.repairModel();
  assertBlockedUnchecked(await guard.record(), names);
  fs.appendFileSync(guard.files.driver, "// changed\n");
  assertBlockedUnchecked(await guard.record(), names);
  guard.edit(guard.files.spend, "return true;", "return Boolean(true);");
  guard.commitCode("Change the covered code");
  assertBlockedUnchecked(await guard.record(), names);
  assert.equal(guard.status(), "open");

  guard.edit(guard.files.spend, "return Boolean(true);", "return true;");
  guard.commitCode("Change the covered code back");
  const brokenConfig = path.join(guard.modelDir, "Broken.cfg");
  const broken = read(brokenConfig);
  fs.rmSync(brokenConfig);
  assertBlockedUnchecked(await guard.record(), /^Broken\.cfg not found/);
  fs.writeFileSync(brokenConfig, broken);

  const agreed = await guard.replay();
  assert.deepEqual([agreed.exit, agreed.lastLine], [0, "agrees"], agreed.stderr);
  const recorded = await guard.record();
  assertPassed(recorded);
  assert.equal(guard.status(), `guarded ${recorded.result.date}`);
});

test("P-6.1 a conformance folder that is there and cannot be read blocks the recording", async () => {
  const guard = makeGuard();
  const parent = path.dirname(guard.conformanceDir);
  const causes = {
    "a file in place of the folder of all entries": () => { fs.rmSync(parent, { recursive: true }); fs.writeFileSync(parent, ""); },
    "a file in place of the entry's folder": () => { fs.rmSync(guard.conformanceDir, { recursive: true }); fs.writeFileSync(guard.conformanceDir, ""); },
    "a file in place of the results": () => fs.writeFileSync(guard.files.results, ""),
    "a driver's file that cannot be opened": () => fs.symlinkSync("loop.mjs", path.join(guard.conformanceDir, "loop.mjs")),
  };
  const intact = path.join(env.root, "intact-conformance");
  fs.cpSync(parent, intact, { recursive: true });
  for (const [name, damage] of Object.entries(causes)) {
    damage();
    const recorded = await guard.record();
    assert.equal(recorded.result.outcome, "blocked", name);
    assertBlockedUnchecked(recorded, /cannot be (read|listed)/);
    fs.rmSync(parent, { recursive: true });
    fs.cpSync(intact, parent, { recursive: true });
  }
  assertPassed(await guard.record());
});

test("P-6.2 a replay that disagrees takes the pass back, under the publication lock, and changes nothing else", async () => {
  const guard = makeGuard();
  const { files, repo } = guard;
  fs.appendFileSync(files.known, "| KI-2 | Another issue | guarded 2026-01-02 |\n");
  const other = "<!-- guard:KI-2:begin -->\n## KI-2\n- Current result: pass\n<!-- guard:KI-2:end -->\n\n";
  fs.writeFileSync(files.guards, `# Guards: demo\n\n${other}`);
  const passed = await guard.record();
  assertPassed(passed);
  const { date } = passed.result;
  assert.equal(guard.status(), `guarded ${date}`);
  const inRepo = (file) => path.relative(repo.dir, file);

  const beforeAgreement = snapshot(repo.dir);
  const agreed = await guard.replay();
  assert.equal(agreed.exit, 0, agreed.stderr);
  assert.deepEqual(differing(beforeAgreement, snapshot(repo.dir)), [inRepo(agreed.file)]);

  guard.edit(files.spend, "account.left -= amount;", "account.left -= amount === 3 ? 2 : amount;");
  guard.commitCode("Handle the amount 3 differently");
  const holder = guard.holdLock();
  const beforeLocked = snapshot(repo.dir);
  const locked = await guard.replay();
  assertDisagrees(locked);
  assert.deepEqual(differing(beforeLocked, snapshot(repo.dir)), [inRepo(locked.file)]);
  assert.match(locked.stderr, /still shows its old result/);
  assert.match(locked.stderr, /run this command again/);
  assert.equal(read(files.lock), holder);
  fs.rmSync(files.lock);

  const before = snapshot(repo.dir);
  const disagreed = await guard.replay();
  assertDisagrees(disagreed);
  const now = snapshot(repo.dir);
  assert.deepEqual(differing(before, now), [disagreed.file, files.guards, files.known].map(inRepo).sort());
  const withoutRow = (text) => text.split("\n").filter((line) => !line.startsWith("| KI-1 |"));
  assert.deepEqual(withoutRow(now.get(inRepo(files.known))), withoutRow(before.get(inRepo(files.known))));
  const withoutSection = (text) => text.split(/<!-- guard:KI-1:begin -->[^]*<!-- guard:KI-1:end -->/);
  assert.equal(withoutSection(now.get(inRepo(files.guards))).length, 2);
  assert.deepEqual(withoutSection(now.get(inRepo(files.guards))), withoutSection(before.get(inRepo(files.guards))));

  assert.match(guard.status(), new RegExp(`^guard blocked \\d{4}-\\d\\d-\\d\\d \\(last pass ${date}\\)$`));
  assert.deepEqual(modelLines(guard.section()), [`${LINE}${disagreement(disagreed)}`]);
  assert.doesNotMatch(guard.section(), /Current result: pass/);
  assert.match(guard.section(), new RegExp(`^- Reason: .*${disagreed.id}.*run ${disagreed.rejected.run}\\b`, "m"));
});

test("P-6.2 a guarded Status is taken back without an attempt, and also when the guards file cannot be published into", () => {
  const specsDir = path.join(env.root, "withdrawn-specs");
  fs.mkdirSync(specsDir);
  const known = path.join(specsDir, "demo.known-issues.md");
  const guardsFile = path.join(specsDir, "demo.guards.md");
  const rowOf = (status) => `| KI-1 | An account can be overdrawn | ${status} |\n`;
  const withdraw = () => withdrawPass({ specsDir, slug: "demo", id: "KI-1", reason: "the replay disagreed" });

  fs.writeFileSync(known, rowOf("open"));
  assert.deepEqual(withdraw(), { problem: null });
  assert.equal(read(known), rowOf("open"));
  assert.equal(fs.existsSync(guardsFile), false);

  fs.writeFileSync(known, rowOf("guarded 2026-01-02"));
  assert.deepEqual(withdraw(), { problem: null });
  assert.match(read(known), /\| guard blocked \d{4}-\d\d-\d\d \(last pass 2026-01-02\) \|/);
  assert.match(read(guardsFile), /^- Current result: blocked\n- Reason: the replay disagreed$/m);

  const unpaired = "<!-- guard:KI-1:begin -->\n- Current result: pass\n";
  fs.writeFileSync(guardsFile, unpaired);
  fs.writeFileSync(known, rowOf("guarded 2026-01-02"));
  assert.match(withdraw().problem, /markers/);
  assert.match(read(known), /\| guard blocked /);
  assert.equal(read(guardsFile), unpaired);
  assert.deepEqual(fs.readdirSync(specsDir).sort(), ["demo.guards.md", "demo.known-issues.md"]);
});

test("P-6.3 a guard with no conformance folder is recorded as before, but for the one new line", async () => {
  const guard = makeGuard();
  fs.rmSync(path.dirname(guard.conformanceDir), { recursive: true });
  const recorded = await guard.record();
  assertPassed(recorded);
  const { date } = recorded.result;
  assert.match(date, /^\d{4}-\d\d-\d\d$/);
  assert.equal(guard.status(), `guarded ${date}`);

  const head = guard.repo.head();
  const synced = JSON.parse(read(path.join(guard.modelDir, "Coverage.json"))).repos.repo.synced;
  const digest = (name) => sha256(fs.readFileSync(path.join(guard.modelDir, name)));
  const modelDigest = sha256(JSON.stringify(fs.readdirSync(guard.modelDir).sort().map((name) => ({ path: name, sha256: digest(name) }))));
  assert.equal(guard.section(), `<!-- guard:KI-1:begin -->
## KI-1
- Entry: KI-1
- Property: An account never spends more than it has left.
- Rule: NeverOverdrawn: NeverOverdrawn == ~Overdrawn
- Bounds:
  - \`CONSTANTS\`
  - \`Limit = 4\`
  - \`MaxRefills = 3\`
  - \`CheckFunds = TRUE\`
- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness
- Current result: pass
- Disposition: none
- Evidence classes:
  - model checker: model checked
  - counterexample replay: not run
  - implementation verifier: unavailable (no implementation verifier configured)
  - model and code: model not compared with the code
  - mutation: not run
- Date: ${date}
- Binding:
  - build head ${head}
  - HEAD ${head}
  - model ${modelDigest}
  - Normal.cfg ${digest("Normal.cfg")}
  - checker ${PINNED_JAR_SHA256} pinned yes tla2tools 1.7.4
  - property ${digest("Property.md")}
- Negative controls:
  - NeverOverdrawn <- Broken.cfg (constant CheckFunds)
- Evidence: demo.guards.evidence/KI-1/${recorded.attempt}
- Coverage:
  - repo synced ${synced.slice(0, 8)} HEAD ${head.slice(0, 8)}
  - repo src/spend.mjs:1 spend current
  - repo src/refill.mjs:5 refill current
  - repo src/refill.mjs:12 level current
- History: none
<!-- guard:KI-1:end -->`);
});

test("P-6.4 a recorded section has one line on the model and the code, in each of the states and for an older attempt", async () => {
  const guard = makeGuard();
  const assertLine = (recorded, state, text) => {
    assert.deepEqual(modelLines(guard.section()), [`${LINE}${text}`]);
    assert.deepEqual(recorded.result.model_and_code, { state, text });
  };
  const driver = read(guard.files.driver);

  fs.writeFileSync(guard.files.driver, "process.exit(7);\n");
  assert.equal((await guard.replay()).exit, 2);
  fs.writeFileSync(guard.files.driver, driver);
  const uncompared = await guard.record();
  assertPassed(uncompared);
  assertLine(uncompared, "not compared", "model not compared with the code: the driver ended with exit 7");

  const guardsFile = fs.readFileSync(guard.files.guards);
  const agreed = await guard.replay();
  assert.equal(agreed.exit, 0, agreed.stderr);
  assert.ok(fs.readFileSync(guard.files.guards).equals(guardsFile), "the replay wrote into the guards file");
  const recorded = await guard.record();
  assertPassed(recorded);
  assertLine(recorded, "agrees", `agreed with the code at ${guard.repo.head().slice(0, 12)} in 120 runs (replay ${agreed.id})`);

  const { model_and_code: _, ...older } = recorded.result;
  assert.deepEqual(modelLines(renderSection("KI-1", [older], "demo-ki-1")), [`${LINE}model not compared with the code`]);

  fs.appendFileSync(guard.files.driver, "// changed\n");
  const changed = await guard.record();
  assertPassed(changed);
  assertLine(changed, "changed", `no longer current: the driver changed since replay ${agreed.id}`);

  guard.makeModelDisagree();
  const disagreed = await guard.replay();
  assertDisagrees(disagreed);
  assertLine(await guard.record(), "disagrees", disagreement(disagreed));
});

test("P-6.5 a disagreement written while the recording waits for the lock blocks it", async () => {
  const { guard, disagreed, putBack } = await guardWithResultAside();
  const waited = path.join(env.root, "lock-waited");
  guard.holdLock();
  const recording = guard.startRecording({ LOCK_WAITED: waited }, ["--import", pathToFileURL(lockWatch).href]);
  await recording.reaches(waited);
  putBack();
  fs.rmSync(guard.files.lock);
  assertBlockedUnchecked(await recording.ended, new RegExp(disagreed.id));
});

test("P-6.5 a disagreement written, or a folder made unreadable, while the checker runs blocks the attempt", async () => {
  const { guard, disagreed, putBack } = await guardWithResultAside();
  const loop = path.join(guard.conformanceDir, "loop.mjs");
  assertPassed(await guard.record());
  assert.match(guard.status(), /^guarded /);

  const recordDuring = async (name, change) => {
    const hold = path.join(env.root, name);
    fs.mkdirSync(hold);
    const recording = guard.startRecording({ CHECKER_HOLD: hold });
    await recording.reaches(path.join(hold, "started"));
    change();
    fs.writeFileSync(path.join(hold, "go"), "");
    const recorded = await recording.ended;
    assert.equal(recorded.exit, 2, recorded.stderr);
    assert.equal(recorded.result.outcome, "blocked");
    assert.deepEqual(recorded.checkerOutput, CHECKER_FILES);
    assert.doesNotMatch(guard.status(), /^guarded/);
    assert.match(guard.section(), /^- Current result: blocked$/m);
    return recorded;
  };

  const unread = await recordDuring("hold-unreadable", () => fs.symlinkSync("loop.mjs", loop));
  assert.match(unread.result.reason, /loop\.mjs cannot be read/);
  fs.rmSync(loop);

  const blocked = await recordDuring("hold-disagreed", putBack);
  assert.equal(blocked.result.reason, (await guard.record()).result.reason);
  assert.match(blocked.result.reason, new RegExp(disagreed.id));
  assert.deepEqual(modelLines(guard.section()), [`${LINE}${disagreement(disagreed)}`]);
});

const TAKE = "export const take = (amount) => amount;\n";
const TAKE_WRONG = "export const take = (amount) => (amount === 3 ? 2 : amount);\n";

/** A guard with an agreement whose digests still match after the code went wrong in a file that Coverage.json does not name. */
async function guardWithOutdatedAgreement(driverPrefix = "") {
  const guard = makeGuard();
  const { files, repo, modelDir } = guard;
  const commitTake = (text, message) => {
    fs.writeFileSync(files.take, text);
    repo.git("add", "src");
    repo.git("commit", "-qm", message, "--", "src");
  };
  guard.edit(files.spend, "account.left -= amount;", "account.left -= take(amount);");
  fs.appendFileSync(files.spend, 'import { take } from "./take.mjs";\n');
  commitTake(TAKE, "Take the amount in a file of its own");
  const coverageFile = path.join(modelDir, "Coverage.json");
  const coverage = JSON.parse(read(coverageFile));
  coverage.repos.repo.synced = repo.head();
  fs.writeFileSync(coverageFile, JSON.stringify(coverage));
  fs.writeFileSync(files.driver, `${driverPrefix}${read(files.driver)}`);

  const agreed = await guard.replay();
  assert.equal(agreed.exit, 0, agreed.stderr);
  assertPassed(await guard.record());
  commitTake(TAKE_WRONG, "Take 2 for 3");
  return { guard, repairCode: () => commitTake(TAKE, "Take the amount again") };
}

async function assertBlockedUntilRepaired(guard, repairCode) {
  const claimed = guard.repo.head();
  assert.equal(guard.claims().length, 1);
  const blocked = await guard.record();
  assertBlockedUnchecked(blocked, new RegExp(`^model not compared with the code: .*${claimed.slice(0, 12)}`));
  assert.deepEqual(blocked.result.model_and_code, { state: "not compared", text: blocked.result.reason });
  assert.deepEqual(modelLines(guard.section()), [`${LINE}${blocked.result.reason}`]);
  assert.match(guard.status(), /^guard blocked /);

  repairCode();
  assertBlockedUnchecked(await guard.record(), /^model not compared with the code: /);
  const agreed = await guard.replay();
  assert.equal(agreed.exit, 0, agreed.stderr);
  assertPassed(await guard.record());
  assert.match(guard.status(), /^guarded /);
}

describe("replays that end without a stored result, and what an entry shows of its replays", { concurrency: 2 }, () => {
  test("F-021 a disagreement that cannot be stored blocks the recording until a later replay agrees", async () => {
    const { guard, repairCode } = await guardWithOutdatedAgreement();
    const results = () => fs.readdirSync(guard.files.results).filter((name) => name.endsWith(".json"));
    const before = results();
    const unsaved = await guard.startReplay(preload(fullDisk)).ended;
    assert.equal(unsaved.exit, 1, unsaved.stderr);
    assert.match(unsaved.stderr, /the result could not be written: ENOSPC/);
    assert.deepEqual(results(), before);
    assert.match(guard.status(), /^guard blocked /);
    await assertBlockedUntilRepaired(guard, repairCode);
  });

  test("F-021 a replay that is killed while its driver runs blocks the recording until a later replay agrees", async () => {
    const hold = path.join(env.root, "hold-driver");
    const holding = `import fs from "node:fs";
  if (fs.existsSync(${JSON.stringify(hold)})) {
    fs.writeFileSync(${JSON.stringify(path.join(hold, "started"))}, "");
    while (fs.existsSync(${JSON.stringify(hold)})) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  `;
    const { guard, repairCode } = await guardWithOutdatedAgreement(holding);
    fs.mkdirSync(hold);
    const leftBehind = path.join(env.root, "left-behind");
    fs.mkdirSync(leftBehind);
    const replay = guard.startReplay([], { TMPDIR: leftBehind });
    try {
      await replay.reaches(path.join(hold, "started"));
      replay.kill();
      await replay.ended;
    } finally {
      fs.rmSync(hold, { recursive: true });
    }
    await assertBlockedUntilRepaired(guard, repairCode);
  });

  test("an agreement stored while the driver runs does not end the claim of a disagreement that then cannot be stored", async () => {
    const hold = path.join(env.root, "hold-before-full-disk");
    const started = path.join(hold, "started");
    const go = path.join(hold, "go");
    const holding = `import fs from "node:fs";
  if (fs.existsSync(${JSON.stringify(hold)})) {
    fs.writeFileSync(${JSON.stringify(started)}, "");
    while (!fs.existsSync(${JSON.stringify(go)})) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  `;
    const { guard } = await guardWithOutdatedAgreement(holding);
    const [agreementName] = fs.readdirSync(guard.files.results);
    const agreement = JSON.parse(read(path.join(guard.files.results, agreementName)));
    fs.mkdirSync(hold);
    const replay = guard.startReplay(preload(fullDisk));
    try {
      await replay.reaches(started);
      addResult(guard.conformanceDir, { ...agreement, commit: guard.repo.head() });
    } finally {
      fs.writeFileSync(go, "");
    }
    const unsaved = await replay.ended;
    assert.equal(unsaved.exit, 1, unsaved.stderr);
    assert.match(unsaved.stderr, /the result could not be written: ENOSPC/);
    assert.equal(guard.claims().length, 1);
    assertBlockedUnchecked(await guard.record(), new RegExp(`^model not compared with the code: .*${guard.repo.head().slice(0, 12)}`));
  });

  test("an attempt that does not pass records what the replays say at its end, and keeps its outcome and its reason", async () => {
    const { guard, disagreed } = await guardWithResultAside();
    const aside = path.join(env.root, `${path.basename(guard.repo.dir)}-result.json`);
    const recordMoving = (from, to) => guard.startRecording({ MOVE_FROM: from, MOVE_TO: to }, preload(lateMove)).ended;
    const said = { state: "disagrees", text: disagreement(disagreed) };

    guard.edit(guard.files.model, "CheckFunds => amount <= left", "CheckFunds => amount <= left + 1");
    const failed = await recordMoving(aside, disagreed.file);
    assert.deepEqual([failed.exit, failed.result.outcome], [1, "failed"], failed.stderr);
    assert.doesNotMatch(failed.result.reason, /disagrees/);
    assert.deepEqual(failed.result.model_and_code, said);
    guard.edit(guard.files.model, "CheckFunds => amount <= left + 1", "CheckFunds => amount <= left");

    const keeping = await recordMoving(disagreed.file, aside);
    assertBlockedUnchecked(keeping, new RegExp(disagreed.id));
    assert.deepEqual(keeping.result.model_and_code, said);

    const brokenConfig = path.join(guard.modelDir, "Broken.cfg");
    const broken = read(brokenConfig);
    fs.rmSync(brokenConfig);
    const blocked = await recordMoving(aside, disagreed.file);
    assertBlockedUnchecked(blocked, /^Broken\.cfg not found/);
    assert.deepEqual(blocked.result.model_and_code, said);
    fs.writeFileSync(brokenConfig, broken);

    fs.renameSync(disagreed.file, aside);
    guard.edit(guard.files.spend, "return true;", "return Boolean(true);");
    guard.commitCode("Change the covered code");
    const stale = await recordMoving(aside, disagreed.file);
    assert.deepEqual([stale.exit, stale.result.outcome], [4, "stale"], stale.stderr);
    assert.match(stale.result.reason, /^covered code changed: /);
    assert.deepEqual(stale.result.model_and_code, said);
  });

  test("a section that a replay took back shows what the latest attempt was made from, and its evidence", async () => {
    const guard = makeGuard();
    const passed = await guard.record();
    assertPassed(passed);
    const partsOf = (section) => {
      const part = (name) => new RegExp(`^- ${name}:.*\\n(?:  - .*\\n)*`, "m").exec(section)[0];
      return ["Property", "Rule", "Bounds", "Coverage", "Binding", "Evidence"].map(part);
    };
    const recorded = partsOf(guard.section());

    guard.makeModelDisagree();
    const disagreed = await guard.replay();
    assertDisagrees(disagreed);
    const section = guard.section();
    assert.deepEqual(partsOf(section), recorded);
    const [, evidence] = /^- Evidence: (.*)$/m.exec(section);
    assert.equal(path.basename(evidence), passed.attempt);
    assert.ok(fs.statSync(path.join(guard.specsDir, evidence)).isDirectory());
    assert.match(section, /^- Current result: blocked$/m);
    assert.match(section, new RegExp(`^- Reason: .*${disagreed.id}`, "m"));
    assert.match(section, new RegExp(`^  - ${passed.attempt} pass stale$`, "m"));
    assert.deepEqual(modelLines(section), [`${LINE}${disagreement(disagreed)}`]);
    assert.deepEqual(fs.readdirSync(path.dirname(path.join(guard.specsDir, evidence))), [passed.attempt], "no attempt is recorded");
  });
});
