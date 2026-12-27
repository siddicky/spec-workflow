import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT, REPO_ROOT } from "./helpers/env.mjs";
import { evidenceByClass } from "../server/evidence-report.mjs";

const env = setupTestEnv("rt-guard-mutation-state-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { takeDigests } = await import(path.join(SCRIPTS, "guard-replay.mjs"));
const { withdrawPass } = await import(path.join(SCRIPTS, "guard-record.mjs"));
const { addMutation, addReview, changesOf, mutationFolder, mutationState } = await import(path.join(SCRIPTS, "mutation-results.mjs"));
const { addResult } = await import(path.join(SCRIPTS, "replay-results.mjs"));

const RUN_ID = "i-00000001-aaaa-4bbb-8ccc-000000000001";
const PROOF = "Budget.tla:9: Amounts == 1..3 BECAUSE the rule never reads this amount again";
const CITED = { "Budget.tla:9": "Amounts == 1..3" };
const LOGS = [[{ run: 1, action: "Init", inputs: {}, state: { left: 4 } }]];
const read = (file) => fs.readFileSync(file, "utf8");
const readJson = (file) => JSON.parse(read(file));
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const short = (sha) => sha.slice(0, 12);

const realJava = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));
assert.ok(realJava, "there is no java");

const small = createMutationGuard(path.join(env.root, "repo"));
const { slug, id, view } = small;
const commit = small.repo.head();
const digests = takeDigests({ folder: small.conformanceDir, modelDir: small.modelDir, repo: small.repo.dir, commit });
const ofRules = changesOf(small.modelDir, view).map(({ file, id: change, line, before, after: now }) => ({ file, id: change, line, before, after: now }));

let copies = 0;
/** A copy of the small guard with its repo, so that the tests can stand beside each other. */
function copyGuard() {
  const root = path.join(env.root, `copy-${++copies}`);
  const repo = path.join(root, "repo");
  fs.cpSync(small.repo.dir, repo, { recursive: true });
  const specsDir = path.join(repo, ".claude", "specs");
  const modelDir = path.join(specsDir, "demo.guards", id);
  const conformanceDir = path.join(specsDir, "demo.conformance", id);
  const git = (...args) => small.repo.git("-C", repo, ...args);
  const head = () => git("rev-parse", "HEAD");
  return {
    root, repo, specsDir, modelDir, conformanceDir, git, head,
    folder: mutationFolder(specsDir, slug, id),
    state: () => mutationState({ specsDir, slug, id, digests: takeDigests({ folder: conformanceDir, modelDir, repo, commit: head() }) }),
  };
}

function edit(file, before, now) {
  const text = read(file);
  assert.equal(text.split(before).length, 2, `${before} is there once`);
  fs.writeFileSync(file, text.replace(before, () => now));
}

/** Stores a result with so many changes of each outcome, the rest `not judged`, and returns its id. */
function store({ folder }, counts, overrides = {}) {
  const outcomes = Object.entries(counts).flatMap(([outcome, count]) => Array(count).fill(outcome));
  assert.ok(outcomes.length < ofRules.length);
  const changes = ofRules.map((change, n) => ({ ...change, outcome: outcomes[n] ?? "not judged", by: "rule", detail: "" }));
  return addMutation(folder, { commit, digests, number_of_changes: changes.length, changes, ...overrides }, LOGS);
}

/** Has a reviewer call the first open change of a result harmless. */
function reviewFirstOpen({ folder }, result) {
  const { file, id: change } = readJson(path.join(folder, `${result}.json`)).changes.find(({ outcome }) => outcome === "open");
  addReview(folder, result, { answer: `CHANGE ${file}:${change}: HARMLESS — ${PROOF}`, cited: CITED });
}

const unreadBesides = (judged) => ofRules.length - judged;
const COMPLETE = `complete (4 caught, 2 equivalent, 1 harmless by review; ${unreadBesides(7)} not readable by the checker)`;
const OPEN = `open (3 nothing noticed, 2 timed out; 4 caught, 1 equivalent, 1 harmless by review; ${unreadBesides(11)} not readable by the checker)`;

function storeComplete(copy) {
  const result = store(copy, { caught: 4, equivalent: 2, open: 1 });
  reviewFirstOpen(copy, result);
  return result;
}
function storeOpen(copy) {
  const result = store(copy, { caught: 4, equivalent: 1, open: 4, "timed out": 2 });
  reviewFirstOpen(copy, result);
  return result;
}

function run(script, args, extraEnv = {}) {
  return new Promise((resolve) => {
    const childEnv = cleanChildEnv(extraEnv);
    for (const name of ["TLC_CMD", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW"]) delete childEnv[name];
    const child = spawn(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd: env.root, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    const printed = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", (text) => { printed[name] += text; });
    child.once("close", (exit) => resolve({ exit, ...printed }));
  });
}

/** An environment in which every start of the checker has a temporary folder of its own and does `lines` first. */
function withJava({ root }, lines = "") {
  const [bin, temporary] = ["bin", "temporary"].map((name) => path.join(root, name));
  for (const dir of [bin, temporary]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
case "$*" in *tlc2.TLC*) ;; *) exec '${realJava}' "$@" ;; esac
${lines}
own=$(mktemp -d '${temporary}/run.XXXXXX') || exit 1
exec '${realJava}' -XX:TieredStopAtLevel=1 "-Djava.io.tmpdir=$own" "$@"
`, { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}

const sectionOf = ({ specsDir }) => /<!-- guard:KI-1:begin -->\n[^]*?<!-- guard:KI-1:end -->/.exec(read(path.join(specsDir, "demo.guards.md")))[0];
const statusOf = ({ specsDir }) => read(path.join(specsDir, "demo.known-issues.md")).split("\n").find((line) => line.startsWith("| KI-1 |")).split("|").at(-2).trim();
const mutationLines = (section) => section.split("\n").filter((line) => line.includes("mutation"));

async function record(copy) {
  const { exit, stderr } = await run("guard-record.mjs", [copy.specsDir, slug, id, copy.modelDir, "--commit", copy.head()], withJava(copy));
  const entryDir = path.join(copy.specsDir, "demo.guards.evidence", id);
  const { outcome, reason } = readJson(path.join(entryDir, fs.readdirSync(entryDir).sort().at(-1), "result.json"));
  return { exit, outcome, reason, status: statusOf(copy), stderr };
}

/** The report of a build that closed `complete` at `finalHead`: the ending on the mutation of its one line, and the printed count. */
async function report(copy, finalHead = copy.head()) {
  const stateRoot = path.join(copy.repo, ".spec-ralph");
  const [trackerFile, reportFile] = ["tracker.json", "report.md"].map((name) => path.join(stateRoot, name));
  fs.mkdirSync(stateRoot, { recursive: true });
  fs.writeFileSync(reportFile, `# spec-ralph report: ${slug}\n\n- run: ${RUN_ID}\n\n${evidenceByClass().lines.join("\n")}\n`);
  fs.writeFileSync(trackerFile, JSON.stringify({
    run_id: RUN_ID, slug, status: "closed", outcome: "complete", layout: 2, repo: copy.repo, final_head: finalHead,
  }));
  const { exit, stdout, stderr } = await run("guard-report.mjs", [copy.specsDir, slug, trackerFile]);
  assert.equal(exit, 0, stderr);
  const lines = read(reportFile).split("\n").filter((line) => line.startsWith("- KI-1: "));
  assert.equal(lines.length, 1);
  const [, ending] = /; (mutation: .*)$/.exec(lines[0]) ?? [];
  return { ending, count: /\(\d+ checked, \d+ not checked\)/.exec(stdout)?.[0] };
}

/** One recording and one report of the same guard for each thing that a mutation run can have left. */
const PREPARATIONS = {
  none: () => {},
  complete: storeComplete,
  open: storeOpen,
  unreadable: (copy) => fs.writeFileSync(path.join(copy.folder, `${storeComplete(copy)}.json`), "{"),
};
const recordings = Promise.all(Object.entries(PREPARATIONS).map(async ([name, prepare]) => {
  const copy = copyGuard();
  prepare(copy);
  const recorded = await record(copy);
  return [name, { copy, recorded, section: sectionOf(copy), report: await report(copy) }];
})).then(Object.fromEntries);

/** Two real runs of the command, one after the other, with a checker that finds every changed model wrong. */
const twoRuns = (async () => {
  const copy = copyGuard();
  addResult(copy.conformanceDir, { verdict: "agrees", reason: null, commit, repo: copy.repo, digests, facts: { runs: 120, first_rejected: null } });
  const extraEnv = withJava(copy, `cmp -s Budget.tla '${small.modelDir}/Budget.tla' && cmp -s Rules.tla '${small.modelDir}/Rules.tla' || {
  echo 'Error: Invariant NeverOverdrawn is violated.'
  echo 'Finished in 00s at (2026-12-26 10:00:00)'
  exit 12
}`);
  const filesNow = () => new Map(fs.readdirSync(copy.folder).sort().map((name) => [name, read(path.join(copy.folder, name))]));
  const mutate = async () => {
    const { exit, stdout, stderr } = await run("guard-mutate.mjs", [copy.specsDir, slug, id, copy.modelDir, "--commit", commit, "--jobs", "6"], extraEnv);
    assert.equal(exit, 0, stdout + stderr);
    return filesNow();
  };
  return { copy, first: await mutate(), second: await mutate() };
})();

test("P-10.1 a second run adds two files with a later id and leaves the first ones byte for byte", async () => {
  const { first, second } = await twoRuns;
  assert.equal(first.size, 2);
  assert.equal(second.size, 4);
  for (const [name, text] of first) assert.equal(second.get(name), text, name);
  const [firstId, secondId] = [first, second].map((files) => [...files.keys()].filter((name) => /-\d+\.json$/.test(name)).at(-1).replace(".json", ""));
  assert.ok(secondId > firstId, `${secondId} comes after ${firstId}`);
  assert.deepEqual([...second.keys()], [firstId, secondId].flatMap((name) => [`${name}.json`, `${name}.runs.jsonl`]));
});

test("P-10.1 the result names the commit, the digests, the sha256 of the logs and every change with its outcome", async () => {
  const { copy, first } = await twoRuns;
  const [result, logs] = [...first.values()];
  const { commit: ran, digests: named, logs: recorded, changes } = JSON.parse(result);
  assert.equal(ran, commit);
  for (const part of ["model", "driver", "view", "edit"]) assert.match(named[part], /^[0-9a-f]{64}$/, part);
  assert.equal(named.view, sha256(read(path.join(copy.conformanceDir, "replay.json"))));
  assert.equal(named.edit, sha256(read(path.join(copy.conformanceDir, "edit.json"))));
  assert.deepEqual(named.code, Object.fromEntries(["src/refill.mjs", "src/spend.mjs"].map((file) => [file, sha256(read(path.join(copy.repo, file)))])));
  assert.equal(recorded.sha256, sha256(logs));
  assert.deepEqual(changes.map(({ file, id: change, line, before, after: now }) => ({ file, id: change, line, before, after: now })), ofRules);
  assert.deepEqual(new Set(changes.map(({ outcome }) => outcome)), new Set(["caught"]));
  assert.equal(copy.state().text, `complete (${ofRules.length} caught, 0 equivalent, 0 harmless by review; 0 not readable by the checker)`);
});

test("P-10.2 a recording shows no run, a complete result and an open one, each with its numbers, under the line on the model and the code", async () => {
  const { none, complete, open } = await recordings;
  for (const [{ section }, text] of [[none, "not run"], [complete, COMPLETE], [open, OPEN]]) {
    assert.deepEqual(mutationLines(section), [`  - mutation: ${text}`]);
    assert.match(section, /^ {2}- model and code: .*\n {2}- mutation: /m);
  }
});

test("P-10.2 the build report shows no run, a complete result and an open one, each with its numbers and the commit of the run", async () => {
  const { none, complete, open } = await recordings;
  assert.equal(none.report.ending, "mutation: not run");
  assert.equal(complete.report.ending, `mutation: ${COMPLETE}, judged at ${short(commit)}`);
  assert.equal(open.report.ending, `mutation: ${OPEN}, judged at ${short(commit)}`);
});

test("P-10.2 the build report shows a result of an earlier commit until a later one changes a covered file", async () => {
  const copy = copyGuard();
  storeComplete(copy);
  await record(copy);
  const commitChange = (file, text) => {
    fs.writeFileSync(path.join(copy.repo, file), text);
    copy.git("add", "--", file);
    copy.git("commit", "-qm", `Change ${file}`);
    return copy.head();
  };
  const released = commitChange("src/other.mjs", "export const version = 2;\n");
  assert.notEqual(released, commit);
  const complete = `mutation: ${COMPLETE}, judged at ${short(commit)}`;
  assert.equal((await report(copy, released)).ending, complete);
  const changed = commitChange("src/spend.mjs", `${read(path.join(copy.repo, "src/spend.mjs"))}// changed\n`);
  assert.equal((await report(copy, changed)).ending, "mutation: not run on this version");
  assert.equal((await report(copy, released)).ending, complete, "the final head decides, not the checkout");
});

test("P-10.3 complete is no longer shown when the model, the driver, the view, the edit or a covered file changes, and the text names which", () => {
  const changeOf = {
    "the model": ({ modelDir }) => edit(path.join(modelDir, "Property.md"), "one caller at a time", "one caller"),
    "the driver": ({ conformanceDir }) => edit(path.join(conformanceDir, "driver.mjs"), '  { action: "Refill", inputs: {}, take: (account) => refill(account) },\n', ""),
    "the view": ({ conformanceDir }) => edit(path.join(conformanceDir, "replay.json"), '"runs": 120', '"runs": 121'),
    "the edit": ({ conformanceDir }) => edit(path.join(conformanceDir, "edit.json"), "amount < 1", "amount < 0"),
    "the code": ({ repo, git }) => {
      edit(path.join(repo, "src/refill.mjs"), "account.refills += 1;", "account.refills++;");
      git("commit", "-qam", "Change a covered file");
    },
  };
  for (const [part, change] of Object.entries(changeOf)) {
    const copy = copyGuard();
    const result = storeComplete(copy);
    assert.deepEqual(copy.state(), { state: "complete", text: COMPLETE, commit });
    change(copy);
    assert.deepEqual(copy.state(), { state: "changed", text: `not run on this version: ${part} changed since ${result}`, commit: null });
  }
});

/** Asserts that a guard whose complete result was damaged by `damage` reads `not run` with a reason that matches. */
function assertNotRun(reason, damage) {
  const copy = copyGuard();
  const result = storeComplete(copy);
  assert.equal(copy.state().state, "complete");
  damage(path.join(copy.folder, result), copy);
  const { state, text, commit: judgedAt } = copy.state();
  assert.deepEqual([state, judgedAt], ["not run", null]);
  assert.match(text, reason);
}
const changeResult = (file, change) => fs.writeFileSync(`${file}.json`, JSON.stringify(change(readJson(`${file}.json`))));

test("P-10.3 a result whose list of changes is not the one that the rules give counts as not run", () => {
  const reason = /^not run: .* does not have the changes that the rules give for the model$/;
  const last = ofRules.length - 1;
  assertNotRun(reason, (file) => changeResult(file, (result) => ({ ...result, changes: result.changes.slice(0, last) })));
  assertNotRun(reason, (file) => changeResult(file, (result) => ({ ...result, changes: [...result.changes, result.changes[last]] })));
  assertNotRun(reason, (file) => changeResult(file, (result) => ({ ...result, changes: result.changes.with(last, { ...result.changes[last], after: "other" }) })));
});

test("P-10.3 a result whose logs were edited or are gone counts as not run", () => {
  assertNotRun(/^not run: the logs of the result \S+ are not the recorded ones$/, (file) => fs.appendFileSync(`${file}.runs.jsonl`, "\n"));
  assertNotRun(/^not run: the logs of the result \S+ cannot be read: ENOENT$/, (file) => fs.rmSync(`${file}.runs.jsonl`));
});

test("P-10.3 a result or a review that cannot be read counts as not run", () => {
  assertNotRun(/^not run: the result \S+ cannot be read: it is not JSON$/, (file) => fs.writeFileSync(`${file}.json`, "{"));
  assertNotRun(/^not run: the review of the result \S+ cannot be read: it is not JSON$/, (file) => fs.writeFileSync(`${file}.review.json`, "{"));
  assertNotRun(/^not run: the review of the result \S+ cannot be read: /, (file) => fs.writeFileSync(`${file}.review.json`, "{}"));
  assertNotRun(/^not run: the results cannot be listed: ENOTDIR$/, (_file, { folder }) => {
    fs.rmSync(folder, { recursive: true });
    fs.writeFileSync(folder, "");
  });
});

test("P-10.3 a result with nothing caught is open, and the changes that were not judged are always counted", () => {
  const copy = copyGuard();
  const all = ofRules.length;
  for (const [counts, text] of [
    [{}, `open (0 nothing noticed, 0 timed out; 0 caught, 0 equivalent, 0 harmless by review; ${all} not readable by the checker)`],
    [{ equivalent: 3 }, `open (0 nothing noticed, 0 timed out; 0 caught, 3 equivalent, 0 harmless by review; ${all - 3} not readable by the checker)`],
    [{ caught: 1 }, `complete (1 caught, 0 equivalent, 0 harmless by review; ${all - 1} not readable by the checker)`],
    [{ caught: 1, "timed out": 1 }, `open (0 nothing noticed, 1 timed out; 1 caught, 0 equivalent, 0 harmless by review; ${all - 2} not readable by the checker)`],
  ]) {
    store(copy, counts);
    assert.equal(copy.state().text, text);
  }
});

test("P-10.3 the latest result by its id counts, with its own review only and not with that of an earlier one", () => {
  const copy = copyGuard();
  storeComplete(copy);
  const later = store(copy, { caught: 4, equivalent: 2, open: 1 });
  const text = `open (1 nothing noticed, 0 timed out; 4 caught, 2 equivalent, 0 harmless by review; ${unreadBesides(7)} not readable by the checker)`;
  assert.deepEqual(copy.state(), { state: "open", text, commit });
  addReview(copy.folder, later, { answer: null });
  assert.equal(copy.state().text, text, "a review without an answer settles nothing");

  const time = later.split("-")[0];
  for (const ending of ["json", "runs.jsonl"]) {
    fs.copyFileSync(path.join(copy.folder, `${later}.${ending}`), path.join(copy.folder, `${time}-999.${ending}`));
    fs.copyFileSync(path.join(copy.folder, `${later}.${ending}`), path.join(copy.folder, `${time}-1000.${ending}`));
  }
  changeResult(path.join(copy.folder, `${time}-1000`), (result) => ({ ...result, changes: result.changes.map((change) => ({ ...change, outcome: "caught" })) }));
  fs.writeFileSync(path.join(copy.folder, "20990101T000000Z-001.json.tmp"), "");
  assert.equal(copy.state().state, "complete", "1000 comes after 999, and a run that stored nothing yet does not count");
});

test("P-10.3 a pass that is taken back after the driver changed no longer shows complete", async () => {
  const copy = copyGuard();
  storeComplete(copy);
  await record(copy);
  assert.match(sectionOf(copy), /mutation: complete/);
  fs.appendFileSync(path.join(copy.conformanceDir, "driver.mjs"), "// changed\n");
  assert.deepEqual(withdrawPass({ specsDir: copy.specsDir, slug, id, reason: "the replay disagreed" }), { problem: null });
  assert.match(sectionOf(copy), /^- Current result: blocked$/m);
  assert.deepEqual(mutationLines(sectionOf(copy)), []);
});

test("P-10.4 with an open, a complete, an unreadable and no result a recording ends the same, and so does the report's count", async () => {
  const { none, ...others } = await recordings;
  assert.deepEqual([none.recorded.exit, none.recorded.outcome, none.recorded.reason], [0, "pass", ""], none.recorded.stderr);
  assert.match(none.recorded.status, /^guarded \d{4}-\d\d-\d\d$/);
  assert.equal(none.report.count, "(1 checked, 0 not checked)");
  for (const [name, other] of Object.entries(others)) {
    assert.deepEqual(other.recorded, none.recorded, name);
    assert.equal(other.report.count, none.report.count, name);
  }
  assert.match(others.unreadable.section, /^ {2}- mutation: not run: the result \S+ cannot be read: it is not JSON$/m);
  assert.equal(others.unreadable.report.ending, "mutation: not run");
});

test("P-10.4 the committed report on KI-69 names the recorder in the tree, with every transition replayed", () => {
  const folder = path.join(REPO_ROOT, ".claude/specs/guard-integrity.conformance/KI-69");
  const recorder = sha256(fs.readFileSync(path.join(SCRIPTS, "guard-record.mjs")));
  const { recorder: named, verdict } = readJson(path.join(folder, "conformance.json"));
  assert.equal(named.sha256, recorder);
  assert.equal(verdict, `conformance tested: 322 traces, 1332/1332 transitions, 0 discrepancies at ${short(recorder)}`);
  assert.equal(read(path.join(folder, "Conformance.md")).split("\n")[0], verdict);
});
