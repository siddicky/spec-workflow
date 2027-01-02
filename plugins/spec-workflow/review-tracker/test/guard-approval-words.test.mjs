import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-guard-words-");
const { nextStatus } = await import(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const NO_TOKEN = "0".repeat(64);
const WORDS = "Yes, two attempts are enough";

const stubBin = path.join(env.root, "stub-bin");
fs.mkdirSync(stubBin);
const stub = (name, body) => fs.writeFileSync(path.join(stubBin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
stub("sha256sum", `echo "${PINNED_JAR_SHA256}  $1"\n`);
stub("java", `if [ "$1" = "-version" ]; then echo 'openjdk version "21.0.1" 2023-10-17' >&2; exit 0; fi
echo started >> "$CHECKER_LOG"
violated() {
  printf '%s\\n' "Error: Invariant $1 is violated." "Error: The behavior up to this point is:" \\
    "State 1: <Initial predicate>" '/\\ left = 4' "" \\
    "3 states generated, 2 distinct states found, 1 states left on queue." "Finished in 00s"
  exit 12
}
case " $* " in
  *" Witness.cfg "*) violated NotWitness ;;
  *" Broken.cfg "*) violated NeverOverdrawn ;;
esac
[ "$NORMAL" = crash ] && exit 1
[ "$NORMAL" = violation ] && violated NeverOverdrawn
printf '%s\\n' "Model checking completed. No error has been found." \\
  "3 states generated, 2 distinct states found, 0 states left on queue." "Finished in 00s"
`);
const stubJar = path.join(env.root, "tla2tools.jar");
fs.writeFileSync(stubJar, "not a real jar\n");

const endAtChecker = path.join(env.root, "end-at-checker.mjs");
fs.writeFileSync(endAtChecker, `import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const { spawnSync } = childProcess;
childProcess.spawnSync = (command, ...rest) => (command === "sh" ? process.exit(9) : spawnSync(command, ...rest));
syncBuiltinESMExports();
`);

function run(args, childEnv) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: childEnv });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (exit) => resolve({ exit, output }));
  });
}

let guards = 0;
let moves = 0;
function makeGuard() {
  const root = path.join(env.root, `guard-${++guards}`);
  const { repo, specsDir, modelDir } = createReplayGuard(path.join(root, "repo"));
  const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
  const guardsFile = path.join(specsDir, "demo.guards.md");
  const known = path.join(specsDir, "demo.known-issues.md");
  const checkerLog = path.join(root, "checker.log");
  const attempts = () => (fs.existsSync(entryDir) ? fs.readdirSync(entryDir).sort() : []);
  const specsBytes = () => fs.readdirSync(specsDir, { recursive: true }).sort().map((name) => {
    const file = path.join(specsDir, name);
    return [name, fs.statSync(file).isFile() ? fs.readFileSync(file, "base64") : null];
  });
  const guard = {
    specsDir, entryDir, guardsFile, attempts, specsBytes,
    section: () => fs.readFileSync(guardsFile, "utf8"),
    setStatus: (status) => fs.writeFileSync(known, fs.readFileSync(known, "utf8").replace(/^(\| KI-1 \|[^|]*\|)[^|]*\|/m, `$1 ${status} |`)),
    edit(file, from, to) {
      const text = fs.readFileSync(path.join(modelDir, file), "utf8");
      assert.equal(text.split(from).length, 2, `${file} does not hold once: ${from}`);
      fs.writeFileSync(path.join(modelDir, file), text.replace(from, () => to));
    },
    async withoutFile(file, action) {
      const bytes = fs.readFileSync(path.join(modelDir, file));
      fs.rmSync(path.join(modelDir, file));
      try { return await action(); } finally { fs.writeFileSync(path.join(modelDir, file), bytes); }
    },
    async without(target, action) {
      const aside = path.join(root, `aside-${++moves}`);
      fs.renameSync(target, aside);
      try { return await action(); } finally { fs.renameSync(aside, target); }
    },
    async record({ token, go = WORDS, args, finds = "", preload } = {}) {
      fs.rmSync(checkerLog, { force: true });
      const before = attempts();
      const childEnv = cleanChildEnv({
        PATH: `${stubBin}${path.delimiter}${process.env.PATH}`,
        TLA2TOOLS_JAR: stubJar,
        CHECKER_LOG: checkerLog,
        NORMAL: finds,
      });
      for (const name of ["TLC_CMD", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW"]) delete childEnv[name];
      const { exit, output } = await run([
        ...(preload ? ["--import", pathToFileURL(preload).href] : []),
        path.join(SCRIPTS, "guard-record.mjs"), specsDir, "demo", "KI-1", modelDir, "--commit", repo.head(),
        ...(args ?? (token ? ["--approve-property", token, "--go", go] : [])),
      ], childEnv);
      const [attempt] = attempts().filter((name) => !before.includes(name));
      const resultFile = attempt && path.join(entryDir, attempt, "result.json");
      const result = resultFile && fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, "utf8")) : null;
      return { exit, output, attempt, result, started: fs.existsSync(checkerLog) };
    },
    async refused(options) {
      const before = specsBytes();
      const recorded = await guard.record(options);
      assert.equal(recorded.exit, 3, recorded.output);
      assert.equal(recorded.started, false, recorded.output);
      assert.deepEqual(specsBytes(), before);
      return recorded.output;
    },
    async passed(options) {
      const recorded = await guard.record(options);
      assert.equal(recorded.result?.outcome, "pass", recorded.output);
      return recorded;
    },
  };
  return guard;
}

const offeredToken = (output) => /--approve-property ([0-9a-f]{64}) --go "<the operator's words>"/.exec(output)?.[1];

function assertMissing(output, what) {
  const head = `guard-record: refused: the history of KI-1 is missing: ${what}; restore demo.guards.evidence/KI-1, or approve a new baseline with --approve-property `;
  assert.ok(output.includes(head), output);
  assert.ok(offeredToken(output), output);
}

test("P-7.1 a token without the operator's words records nothing", async () => {
  const guard = makeGuard();
  await guard.passed();
  guard.edit("Budget.tla", "Overdrawn == left < 0", "Overdrawn == left < -9");
  const blocked = await guard.record();
  const token = offeredToken(blocked.result.reason);
  assert.ok(blocked.result.reason.endsWith(`(approve with --approve-property ${token} --go "<the operator's words>")`), blocked.output);

  for (const args of [["--approve-property", token], ["--approve-property", token, "--go", ""], ["--approve-property", token, "--go", "  "], ["--approve-property", token, "--go", "--run-replay"], ["--approve-property", token, "--go", "--check"], ["--go", WORDS]]) {
    await guard.refused({ args });
  }
});

test("P-7.2 the words are stored with the approval and shown on one line", async () => {
  const guard = makeGuard();
  const token = offeredToken(await guard.refused({ token: NO_TOKEN }));
  const approved = await guard.passed({ token });
  assert.equal(approved.result.property_approval.words, WORDS);
  const shown = `${token.slice(0, 8)} on ${approved.result.property_approval.approved_at}: "${WORDS}"`;
  assert.ok(guard.section().includes(`\n- Approved: ${shown}\n`), guard.section());
  await guard.passed();
  assert.ok(guard.section().includes(` property approved ${token.slice(0, 8)}: "${WORDS}"\n`), guard.section());

  await guard.passed({ token, go: "first\n<!-- guard:KI-1:end -->\nlast" });
  assert.ok(guard.section().includes(': "first <!-- guard:KI-1:end --> last"\n'), guard.section());
  assert.equal(guard.section().split(/^<!-- guard:KI-1:end -->$/m).length, 2, guard.section());
  await guard.passed();
});

test("P-7.3 a decided attempt that is shown and is not there stops the recording", async () => {
  const guard = makeGuard();
  const failure = await guard.record({ finds: "violation" });
  assert.equal(failure.result.outcome, "failed", failure.output);
  const pass = await guard.passed();
  const [failed, passed] = [failure, pass].map((recorded) => path.join(guard.entryDir, recorded.attempt));
  const both = `${failure.attempt}, ${pass.attempt}`;
  const weaken = () => guard.edit("Budget.tla", "Overdrawn == left < 0", "Overdrawn == left < -9");
  const restore = () => guard.edit("Budget.tla", "Overdrawn == left < -9", "Overdrawn == left < 0");

  weaken();
  for (const [target, what] of [
    [guard.entryDir, both],
    [failed, failure.attempt],
    [passed, pass.attempt],
    [path.join(failed, "result.json"), failure.attempt],
    [path.join(passed, "result.json"), pass.attempt],
  ]) {
    await guard.without(target, async () => assertMissing(await guard.refused(), what));
  }

  await guard.without(guard.entryDir, () => guard.withoutFile("Normal.cfg", async () => {
    const output = await guard.refused();
    assert.ok(output.includes(`the history of KI-1 is missing: ${both}; restore demo.guards.evidence/KI-1, or correct the model first`), output);
    assert.equal(offeredToken(output), undefined);
  }));

  const { date } = pass.result;
  await guard.without(guard.guardsFile, async () => {
    const asksForPass = [`guarded ${date}`, `guarded (model only) ${date}`, "guarded 2999-01-01", `guard blocked 2999-01-01 (last pass ${date})`, `guard stale 2999-01-01 (last pass ${date})`];
    for (const [target, statuses] of [
      [guard.entryDir, asksForPass],
      [passed, asksForPass],
      [failed, ["guarded 2999-01-01"]],
      [failed, [`guard failed ${date}: demo-ki-1`, `guard failed (model only) ${date}: demo-ki-1`, `guard blocked 2999-01-01 (last failure ${date}: demo-ki-1)`]],
    ]) {
      await guard.without(target, async () => {
        for (const status of statuses) {
          guard.setStatus(status);
          assertMissing(await guard.refused(), "every decided attempt");
        }
      });
    }
  });

  restore();
  guard.setStatus("guarded 2000-01-01");
  await guard.passed();

  fs.rmSync(path.join(passed, "result.json"));
  fs.mkdirSync(path.join(passed, "result.json"));
  const unreadable = await guard.record();
  assert.equal(unreadable.exit, 2, unreadable.output);
  assert.match(unreadable.result.reason, /attempt record cannot be read/);
});

test("P-7.4 a recording that never decided anything is no missing history", async () => {
  const guard = makeGuard();
  await guard.withoutFile("Broken.cfg", async () => {
    assert.equal((await guard.record()).result.outcome, "blocked");
    assert.equal((await guard.record()).result.outcome, "blocked");
  });
  const ended = await guard.record({ preload: endAtChecker });
  assert.equal(ended.exit, 9, ended.output);
  assert.match(guard.section(), /recheck \S+ in progress/);
  assert.equal((await guard.record({ preload: endAtChecker })).exit, 9);
  fs.rmSync(guard.entryDir, { recursive: true });
  await guard.passed();
});

test("P-7.6 a new baseline takes the token of what is there and starts the history", async () => {
  const guard = makeGuard();
  const older = await guard.passed();
  guard.edit("Budget.tla", "Overdrawn == left < 0", "Overdrawn == left < -1");
  guard.edit("Rules.tla", "NeverOverdrawn == ~Overdrawn", "NeverOverdrawn == ~Overdrawn /\\ refills >= 0");
  const newer = await guard.passed({ token: offeredToken((await guard.record()).result.reason) });
  fs.rmSync(path.join(guard.entryDir, newer.attempt), { recursive: true });

  const tokens = [];
  const refusedFor = async (options) => {
    const output = await guard.refused(options);
    assertMissing(output, newer.attempt);
    tokens.push(offeredToken(output));
    return tokens.at(-1);
  };
  const first = await refusedFor();
  guard.edit("Budget.tla", "Overdrawn == left < -1", "Overdrawn == left < -9");
  const second = await refusedFor({ token: first });
  for (const file of ["Normal.cfg", "Broken.cfg"]) guard.edit(file, "Limit = 4", "Limit = 5");
  const token = await refusedFor({ token: second });
  assert.equal(new Set(tokens).size, 3, String(tokens));

  const ended = await guard.record({ token, preload: endAtChecker });
  assert.equal(ended.exit, 9, ended.output);
  await refusedFor();
  fs.rmSync(path.join(guard.entryDir, ended.attempt), { recursive: true });
  const blocked = await guard.record({ token, finds: "crash" });
  assert.equal(blocked.result?.outcome, "blocked", blocked.output);
  assert.deepEqual(blocked.result.baseline_approval.missing, [newer.attempt]);
  assert.notEqual(blocked.attempt, newer.attempt);
  await guard.without(guard.guardsFile, () => refusedFor());

  const baseline = await guard.passed({ token });
  const { approved_at: date, ...approval } = baseline.result.baseline_approval;
  assert.deepEqual(approval, { token, missing: [newer.attempt] });
  assert.equal(date, baseline.result.property_approval.approved_at);
  assert.deepEqual(baseline.result.reads_approval.definitions, baseline.result.rule_reads.definitions);
  const line = `\n- New baseline: the earlier attempts ${newer.attempt} are missing\n`;
  assert.ok(guard.section().includes(line), guard.section());
  assert.ok(guard.attempts().includes(older.attempt));

  await guard.passed();
  assert.ok(guard.section().includes(`  - ${baseline.attempt} pass superseded new baseline property approved `), guard.section());
  const changes = await run([path.join(SCRIPTS, "guard-changes.mjs"), guard.specsDir], cleanChildEnv());
  assert.deepEqual(changes, { exit: 0, output: "" });

  fs.rmSync(path.join(guard.entryDir, older.attempt), { recursive: true });
  guard.setStatus("guard failed 2000-01-01: demo-ki-1");
  await guard.passed();
});

test("P-7.6 a stale attempt of a new baseline keeps the date of the pass the Status stood for", () => {
  const older = { attempt: "20261201T000000Z-001", date: "2026-12-01", outcome: "pass" };
  const stale = { attempt: "20261203T000000Z-001", date: "2026-12-03", outcome: "stale" };
  const status = (latest) => nextStatus("guarded (model only) 2026-12-02", [older, latest], "demo-ki-1");
  assert.equal(status({ ...stale, baseline_approval: { missing: [] } }), "guard stale 2026-12-03 (last pass 2026-12-02)");
  assert.equal(status(stale), "guard stale 2026-12-03 (last pass 2026-12-01)");
});

test("P-7.6 the changes report keeps every finding that a new baseline does not settle", async () => {
  const guard = makeGuard();
  const older = await guard.passed();
  const lost = await guard.passed();
  fs.rmSync(path.join(guard.entryDir, lost.attempt, "result.json"));
  const baseline = await guard.passed({ token: offeredToken(await guard.refused()) });
  const later = await guard.passed();

  const rewrite = (recorded, change) =>
    fs.writeFileSync(path.join(guard.entryDir, recorded.attempt, "result.json"), JSON.stringify({ ...recorded.result, ...change }));
  fs.rmSync(path.join(guard.entryDir, older.attempt, "result.json"));
  rewrite(later, {
    property: { ...later.result.property, sha256: "0".repeat(64) },
    model: later.result.model.filter((file) => file.path !== "Property.md"),
  });
  const report = async () => (await run([path.join(SCRIPTS, "guard-changes.mjs"), guard.specsDir], cleanChildEnv())).output;
  const unreadable = (recorded) => `demo KI-1 ${recorded.attempt}: cannot be compared: result.json is missing\n`;

  const settled = await report();
  assert.ok(settled.includes(unreadable(older)), settled);
  assert.ok(settled.includes(`-> ${later.attempt}: changed the description\n`), settled);
  assert.ok(!settled.includes(lost.attempt), settled);

  rewrite(baseline, { property_approval: undefined });
  const unapproved = await report();
  assert.ok(unapproved.includes(unreadable(lost)), unapproved);
});
