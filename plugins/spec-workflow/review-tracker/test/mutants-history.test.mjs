// AC-4: the history set of mutants (step 7). One mutant per fixed defect, each the reverse of its fix and citing the fix commit. Every one is
// applied to a private copy of the tracker by mutants-run.mjs (--set history) and must be killed: there are no GAPs, and a history mutant that no
// suite kills is a failing test, never a declared survivor.
//
// Pins covered: P-4.1 to P-4.5 (each title below starts with its pin).
// What is compared against comes from the plan and the fixtures, not from the runner: the five ids are written here from the plan; the fix commits,
// their files and hunks come from R-golden's committed fix-hunks fixture (test/fixtures/history-fix-hunks.json, read only, never git history);
// the expected suites and messages come from each mutant's own `expect`. Negative controls differ from a positive control in the one respect under
// test (a swapped find/replace, an unknown commit, a message that cannot match).
// R-child: every child starts from childEnv(). The runner and the replays run in private copies under os.tmpdir(); the checkout is never mutated.
// R-out: the run's log, results, mutant-result JSON and counterexample tapes go to one s01Out("AC-4") directory, with a bundle.json listing them.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv, execGuard } from "./helpers/node-report.mjs";
import { s01Out } from "./helpers/s01-out.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const RUNNER = path.join(HERE, "mutants-run.mjs");
const MUTANTS = path.join(HERE, "mutants");
const CORPUS = path.join(HERE, "corpus", "impl-seq");
const IMPL_SEQ = path.join(HERE, "impl-seq.mjs");
const TRACKER_PREFIX = "plugins/spec-workflow/review-tracker/";

// R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
const t = (name, fn) => test(name, { timeout: 900000 }, guard.wrap(name, fn));

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mut-history-")));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const fresh = (name) => { const dir = path.join(scratch, `${name}-${counter++}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

// ---------- the history files, read from the directory ----------
const REQUIRED_IDS = [
  "history-1199-closed-branch-merged",
  "history-12684-gate-close-unverified",
  "history-ki22-pass-record-generation",
  "history-ki42-container-failure-refused",
  "history-ki53-node-zero-any-tag",
];
const files = fs.readdirSync(MUTANTS).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(MUTANTS, f), "utf8")));
const history = files.filter((m) => m.set === "history");
const byId = (id) => history.find((m) => m.id === id);
const suiteKey = (s) => (s.kind === "node-test" ? `node-test ${s.file.replace(/^test\//, "")}` : `impl-seq ${s.mode} gen ${s.gen} seeds ${s.from}..${s.from + s.count - 1}`);
// the suites and corpus tapes plan step 7 names for each required mutant
const PLAN = {
  "history-1199-closed-branch-merged": { kind: "impl-seq", mode: "inproc", corpus: ["seed-1199.json"] },
  "history-12684-gate-close-unverified": { kind: "impl-seq", mode: "inproc", corpus: ["seed-12684.json"] },
  "history-ki22-pass-record-generation": { kind: "node-test", file: "preflight-generation.test.mjs" },
  "history-ki42-container-failure-refused": { kind: "node-test", file: "container-failed-iteration.test.mjs" },
  "history-ki53-node-zero-any-tag": { kind: "node-test", file: "zero-test-property.test.mjs" },
};

// ---------- running the runner ----------
function run(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RUNNER, ...args], { cwd: RT, env: childEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => resolve({ status, out }));
  });
}
// What a run reported, read from its own output. A run that reports no mutant, or no summary, is refused.
function parse(res) {
  const mutants = new Map(), replays = new Map(), corpus = [];
  for (const line of res.out.split("\n")) {
    const m = /^MUTANT (\S+) \[(\S+)\] (killed|survived|error): ?(.*)$/.exec(line);
    if (m) mutants.set(m[1], { id: m[1], set: m[2], outcome: m[3], detail: m[4] });
    const r = /^REPLAY (\S+) (ok|FAIL): ?(.*)$/.exec(line);
    if (r) replays.set(r[1], { ok: r[2] === "ok", detail: r[3] });
    if (/^CORPUS /.test(line)) corpus.push(line);
  }
  const summary = JSON.parse(res.out.match(/^MUTANTS (.*)$/m)?.[1] ?? "null");
  if (!mutants.size || !summary) throw new Error(`the run reported no mutant: ${res.out.slice(-300)}`);
  return { ...res, mutants, replays, corpus, summary };
}

// ---------- R-out ----------
let outDir, full;
const bundle = new Set(["history.log", "results.json", "mutants.json"]);
const fullRun = async (ctx) => {
  if (!full) {
    outDir = s01Out("AC-4", { t: ctx });
    full = run(["--set", "history", "--artifacts", outDir]);
  }
  return parse(await full);
};

// ---------- R-golden: the fix-hunks fixture ----------
const FIXTURE = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures", "history-fix-hunks.json"), "utf8"));
const ws = (s) => String(s).replace(/\s+/g, "");
// The hunk of the fixture that a mutant is the inverse of, or the reason there is none. The mutant cites a commit (short and full) and names a tracker
// file; the fixture holds an entry for that commit and file; one hunk of it adds the mutant's `find` and removes its `replace` (whitespace ignored).
// A mutant that deletes a block (empty `replace`) is the inverse of a hunk that removed nothing.
function inverseOf(m, fixture = FIXTURE) {
  if (!m.fix || typeof m.fix.commit !== "string" || typeof m.fix.ref !== "string") return "no fix citation";
  const entries = fixture.entries.filter((e) => e.commit === m.fix.ref && e.short === m.fix.commit && e.file === `${TRACKER_PREFIX}${m.file}`);
  if (!entries.length) return `the fixture has no entry for ${m.fix.commit} (${m.fix.ref}) and ${m.file}`;
  if (ws(m.find) === "") return "find is empty";
  const hunk = entries.flatMap((e) => e.hunks).find((h) => ws(h.added.join("\n")).includes(ws(m.find)) && (ws(m.replace) === "" ? h.removed.length === 0 : ws(h.removed.join("\n")).includes(ws(m.replace))));
  return hunk ? null : `no hunk of ${m.fix.commit} adds the find text and removes the replace text`;
}

// ---------- an independent replay of a corpus tape on a mutated private copy ----------
function mutatedCopy(m) {
  const dir = fresh("copy");
  for (const d of ["bin", "server", "companions"]) {
    if (!fs.existsSync(path.join(RT, d))) continue;
    fs.cpSync(path.join(RT, d), path.join(dir, d), { recursive: true, dereference: true, filter: (src) => path.basename(src) !== "node_modules" });
  }
  fs.symlinkSync(fs.realpathSync(path.join(RT, "server", "node_modules")), path.join(dir, "server", "node_modules"));
  const file = path.join(dir, m.file);
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text.split(m.find).length - 1, 1, `${m.id}: find occurs exactly once in ${m.file}`);
  fs.writeFileSync(file, text.replace(m.find, () => m.replace));
  return dir;
}
function replayTape(serverRoot, tapeFile) {
  const state = fresh("state");
  const env = childEnv({ REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: state, REVIEW_TRACKER_COMPANION_ROOT: path.join(serverRoot, "companions"), SPEC_RALPH_SERVER_ROOT: serverRoot });
  delete env.SPEC_RALPH_EXECUTOR_CMD;
  return spawnSync(process.execPath, [IMPL_SEQ, "--server", path.join(serverRoot, "server"), "--work", fresh("work"), "--mode", "inproc", "--tape", tapeFile, "--no-shrink"], { cwd: RT, env, encoding: "utf8", timeout: 600000 });
}
const failureLines = (out) => out.split("\n").filter((l) => /^\s{2}\S/.test(l) && !/^\s{2}(?:counterexample|shrunk|shrink|replay)/.test(l)).map((l) => l.trim());

// ---------- tests ----------
t("P-4.1 the history set contains the five ids of step 7, each a history file with its fix citation, and a history run reports exactly the set", async (ctx, end) => {
  const r = await fullRun(ctx);
  for (const id of REQUIRED_IDS) assert.ok(byId(id), `${id} is a history mutant file`);
  assert.equal(new Set(history.map((m) => m.id)).size, history.length, "the history ids are distinct");
  for (const m of history) {
    assert.ok(fs.existsSync(path.join(MUTANTS, `${m.id}.json`)), `${m.id}: the file is named by its id`);
    assert.match(m.fix?.commit ?? "", /^[0-9a-f]{7}$/, `${m.id}: fix.commit is a short commit`);
    assert.match(m.fix?.ref ?? "", /^[0-9a-f]{40}$/, `${m.id}: fix.ref is the full commit`);
    assert.ok(m.fix.ref.startsWith(m.fix.commit), `${m.id}: fix.ref extends fix.commit`);
    assert.ok(typeof m.fix.defect === "string" && m.fix.defect.trim() !== "", `${m.id}: fix.defect names the defect`);
    assert.equal(m.expect?.outcome, "killed", `${m.id}: a history mutant is expected killed, never survived`);
  }
  assert.deepEqual([...r.mutants.keys()].sort(), history.map((m) => m.id).sort(), "the reported mutants are exactly the set: history files");
  assert.equal(r.summary.total, history.length);
  assert.equal(r.summary.set, "history");
  for (const m of files.filter((x) => x.set !== "history")) assert.ok(!r.mutants.has(m.id), `${m.id} (set ${m.set}) is not in a history run`);
  for (const m of r.mutants.values()) assert.equal(m.set, "history");
  fs.writeFileSync(path.join(outDir, "history.log"), r.out);
  end();
});

t("P-4.2 each history mutant is reported killed, never survived, error or GAP, and each kill replays (tape for impl-seq, test name for node-test)", async (ctx, end) => {
  const r = await fullRun(ctx);
  assert.equal(r.status, 0, r.out.slice(-800));
  assert.doesNotMatch(r.out, /^MUTANT \S+ \[\S+\] (?:error|survived)/m, "no error or survivor line");
  assert.doesNotMatch(r.out, /\bGAP\b/, "no GAP");
  assert.deepEqual({ ...r.summary, set: undefined }, { set: undefined, total: history.length, killed: history.length, survived: 0, error: 0, mismatched: 0 });
  assert.match(r.out.trimEnd().split("\n").at(-1), /^\d+ passed, 0 failed$/, "the run-all shard summary line");
  const results = [];
  for (const m of history) {
    const got = r.mutants.get(m.id);
    assert.ok(got, `${m.id} is reported`);
    assert.equal(got.outcome, "killed", `${m.id}: ${got.detail}`);
    assert.ok(got.detail.includes(suiteKey(m.expect.by)), `${m.id}: killed by ${suiteKey(m.expect.by)}: ${got.detail}`);
    const rp = r.replays.get(m.id);
    assert.ok(rp, `${m.id}: a REPLAY line`);
    assert.ok(rp.ok, `${m.id}: ${rp.detail}`);
    if (m.expect.by.kind === "node-test") {
      assert.match(rp.detail, /re-run alone fails on the mutant and passes clean/);
      assert.ok(rp.detail.includes(`"${m.expect.by.test}"`), `${m.id}: the replay re-ran the named test`);
    } else {
      assert.match(rp.detail, /tape fails again on the mutant and passes on the clean copy/);
      const tape = JSON.parse(fs.readFileSync(path.join(outDir, `${m.id}.tape.json`), "utf8"));
      assert.ok(Array.isArray(tape.tape) && tape.tape.length > 0 && Number.isInteger(tape.seed) && [1, 2].includes(tape.gen), `${m.id}: a replayable tape`);
      bundle.add(`${m.id}.tape.json`);
    }
    results.push({ id: m.id, outcome: got.outcome, detail: got.detail, replay: rp.detail });
  }
  assert.equal(r.replays.size, history.length, "one replay per kill");
  // negative control: a history mutant declared survived (a GAP) is an error and the run exits non-zero, never a credited pass. Both fixtures are
  // otherwise valid: the ki53 mutant with a well-formed `under` suite that passes on it (an unrelated test, so a runner that accepted the
  // declaration would credit the survival) and a reason, once in the history set and once only by its history- id
  const gap = fresh("gap-mutants");
  const src = byId("history-ki53-node-zero-any-tag");
  const declared = [
    { ...src, id: "history-ki53-declared-survived" },
    { ...src, id: "history-ki53-declared-survived-by-id", set: "tuning" },
  ].map((m) => ({ ...m, expect: { outcome: "survived", under: { kind: "node-test", file: "schema.test.mjs", test: "every tool schema compiles in strict mode" }, reason: "declared as a GAP" } }));
  for (const m of declared) fs.writeFileSync(path.join(gap, `${m.id}.json`), JSON.stringify(m, null, 1));
  const gapRun = parse(await run(["--set", "all", "--dir", gap]));
  for (const m of declared) {
    assert.equal(gapRun.mutants.get(m.id)?.outcome, "error", `${m.id}: a history mutant declared survived is an error: ${gapRun.out.slice(-500)}`);
    assert.match(gapRun.mutants.get(m.id).detail, /history mutant must expect killed/);
  }
  assert.doesNotMatch(gapRun.out, /^PASS: history-/m, "a declared survivor is never credited as a pass");
  assert.notEqual(gapRun.status, 0, "the run exits non-zero");
  assert.equal(gapRun.summary.error, declared.length);
  fs.writeFileSync(path.join(outDir, "results.json"), `${JSON.stringify(results, null, 1)}\n`);
  assert.ok(fs.statSync(path.join(outDir, "mutants.json")).size > 0, "the runner wrote mutants.json");
  end();
});

t("P-4.3 seed-1199.json fails on history-1199-closed-branch-merged and seed-12684.json on history-12684-gate-close-unverified, with the kill's failure class", async (ctx, end) => {
  const r = await fullRun(ctx);
  for (const id of ["history-1199-closed-branch-merged", "history-12684-gate-close-unverified"]) {
    const m = byId(id);
    const tape = PLAN[id].corpus[0];
    assert.deepEqual(m.corpus, PLAN[id].corpus, `${id} declares the tape the step names`);
    assert.equal(m.expect.by.kind, "impl-seq");
    assert.equal(m.expect.by.mode, "inproc");
    // the runner's own corpus replay (it credits one failure of the tape's seed, and the failure class of the kill) ...
    assert.ok(r.corpus.some((l) => l.startsWith(`CORPUS ${id} ${tape} ok`)), `${id}: the runner credited ${tape}: ${r.corpus.join("\n")}`);
    // ... and the same replay done here, on a private copy this test mutates itself
    const saved = JSON.parse(fs.readFileSync(path.join(CORPUS, tape), "utf8"));
    const onMutant = replayTape(mutatedCopy(m), path.join(CORPUS, tape));
    assert.equal(onMutant.status, 1, `${id}: ${tape} fails on the mutant: ${onMutant.stdout.slice(-400)}`);
    assert.match(onMutant.stdout, new RegExp(`^FAIL: .*\\bseed ${saved.seed}\\b`, "m"), `${id}: the failing sequence is seed ${saved.seed}`);
    assert.ok(failureLines(onMutant.stdout).some((l) => new RegExp(m.expect.by.match).test(l)), `${id}: ${tape} fails with a message matching ${m.expect.by.match}: ${failureLines(onMutant.stdout).join(" | ")}`);
    assert.match(onMutant.stdout, /^SUMMARY .*"sequences":1,"failed":1/m);
    const onClean = replayTape(RT, path.join(CORPUS, tape));
    assert.equal(onClean.status, 0, `${id}: ${tape} passes on the clean checkout: ${onClean.stdout.slice(-300)}`);
    assert.match(onClean.stdout, /^SUMMARY .*"sequences":1,"failed":0/m);
  }
  end();
});

t("P-4.4 history-ki22-pass-record-generation is killed by a named test in preflight-generation.test.mjs and history-ki42-container-failure-refused by a named test in container-failed-iteration.test.mjs (both kills named)", async (ctx, end) => {
  const r = await fullRun(ctx);
  for (const id of ["history-ki22-pass-record-generation", "history-ki42-container-failure-refused"]) {
    const m = byId(id);
    const by = m.expect.by;
    assert.equal(by.kind, "node-test", `${id} is killed by a test`);
    assert.equal(by.file, PLAN[id].file, `${id} is killed by a test of ${PLAN[id].file}`);
    const source = fs.readFileSync(path.join(HERE, by.file), "utf8");
    assert.ok(source.includes(`test(${JSON.stringify(by.test)}`), `${id}: "${by.test}" is a test registered by ${by.file}`);
    const got = r.mutants.get(id);
    assert.equal(got.outcome, "killed", got.detail);
    assert.ok(got.detail.includes(`${suiteKey(by)}: "${by.test}" failed`), `${id}: ${got.detail}`);
    assert.match(r.replays.get(id).detail, /re-run alone fails on the mutant and passes clean/);
  }
  const m = byId("history-ki53-node-zero-any-tag");
  assert.deepEqual([m.expect.by.kind, m.expect.by.file], ["node-test", PLAN[m.id].file], "ki53 is killed by a named test of zero-test-property.test.mjs");
  assert.ok(r.mutants.get(m.id).detail.includes(`"${m.expect.by.test}" failed`), r.mutants.get(m.id).detail);
  end();
});

t("P-4.5 each history mutant cites a fix commit with an entry in R-golden's fix-hunks fixture and is the inverse of its hunk, and its kill fails on the defect-specific assertion for its kind", async (ctx, end) => {
  const r = await fullRun(ctx);
  assert.equal(history.length >= REQUIRED_IDS.length, true);
  for (const m of history) {
    assert.equal(inverseOf(m), null, `${m.id}: ${inverseOf(m)}`);
    const by = m.expect.by;
    assert.ok(typeof by.match === "string" && by.match !== "", `${m.id} carries a match`);
    new RegExp(by.match);
    assert.equal(by.kind, PLAN[m.id]?.kind ?? by.kind, `${m.id}: the kind of kill the step names`);
    const got = r.mutants.get(m.id);
    assert.equal(got.outcome, "killed", got.detail);
    if (by.kind === "node-test") {
      // the failing test is the named one, and the runner credited the kill only because its failure message matched `match`
      assert.ok(got.detail.includes(`"${by.test}" failed`), `${m.id}: the failing test is "${by.test}": ${got.detail}`);
    } else {
      // a sequence of the named mode and generation failed, with a message matching `match`
      assert.ok(got.detail.startsWith(`impl-seq ${by.mode} gen ${by.gen} seeds ${by.from}..${by.from + by.count - 1}:`), `${m.id}: ${got.detail}`);
      assert.match(got.detail, new RegExp(by.match), `${m.id}: the failure message matches ${by.match}`);
    }
  }
  // controls: the swapped mutant is not the inverse, a made-up commit has no entry, a file the commit did not touch has none, and an unrelated find is refused
  const base = byId("history-ki53-node-zero-any-tag");
  assert.equal(inverseOf(base), null);
  assert.match(inverseOf({ ...base, find: base.replace, replace: base.find }), /no hunk/, "find and replace swapped");
  assert.match(inverseOf({ ...base, fix: { ...base.fix, commit: "0000000", ref: "0".repeat(40) } }), /no entry/, "a commit with no entry");
  assert.match(inverseOf({ ...base, file: "server/workspace.mjs" }), /no entry/, "a file the commit has no entry for");
  assert.match(inverseOf({ ...base, file: "server/impl.mjs" }), /no hunk/, "another file of the commit, whose hunks do not hold this find");
  assert.match(inverseOf({ ...base, find: "const unrelated = 1;" }), /no hunk/, "a find that is no added line");
  assert.match(inverseOf({ ...base, fix: undefined }), /no fix citation/);
  const blockDelete = byId("history-12684-gate-close-unverified");
  assert.equal(inverseOf(blockDelete), null);
  assert.match(inverseOf({ ...blockDelete, replace: "const x = 1;" }), /no hunk/, "a deleting find that claims a replacement the fix never removed");
  // controls through the runner: a message no failure carries is an error, never a kill (one mutant of each kind)
  const dir = fresh("fx-mutants");
  for (const id of ["history-ki53-node-zero-any-tag", "history-1199-closed-branch-merged"]) {
    const m = JSON.parse(JSON.stringify(byId(id)));
    m.id = `${id}-nomatch`;
    m.expect.by.match = "NO SUCH FAILURE MESSAGE";
    fs.writeFileSync(path.join(dir, `${m.id}.json`), JSON.stringify(m, null, 1));
  }
  for (const id of ["history-ki53-node-zero-any-tag-nomatch", "history-1199-closed-branch-merged-nomatch"]) {
    const res = parse(await run(["--set", "history", "--dir", dir, "--only", id]));
    assert.equal(res.mutants.get(id).outcome, "error", res.out.slice(-500));
    assert.match(res.mutants.get(id).detail, /does not match|no failure message matches/);
    assert.notEqual(res.status, 0);
  }
  end();
});

// ---------- R-exec: the declared titles are exactly this list (written by hand, in file order), and every declared test finished ----------
const EXPECTED = [
  "P-4.1 the history set contains the five ids of step 7, each a history file with its fix citation, and a history run reports exactly the set",
  "P-4.2 each history mutant is reported killed, never survived, error or GAP, and each kill replays (tape for impl-seq, test name for node-test)",
  "P-4.3 seed-1199.json fails on history-1199-closed-branch-merged and seed-12684.json on history-12684-gate-close-unverified, with the kill's failure class",
  "P-4.4 history-ki22-pass-record-generation is killed by a named test in preflight-generation.test.mjs and history-ki42-container-failure-refused by a named test in container-failed-iteration.test.mjs (both kills named)",
  "P-4.5 each history mutant cites a fix commit with an entry in R-golden's fix-hunks fixture and is the inverse of its hunk, and its kill fails on the defect-specific assertion for its kind",
];
test("guard: executed-count", () => {
  assert.deepEqual(guard.declared.map((d) => d.name), EXPECTED, "the declared tests are exactly the hand-written list");
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  assert.ok(guard.declared.every((d) => !d.skip));
  for (const pin of ["P-4.1", "P-4.2", "P-4.3", "P-4.4", "P-4.5"]) assert.ok(EXPECTED.some((e) => e.startsWith(`${pin} `)), `a test for ${pin}`);
  // the artifact directory holds every file bundle.json lists
  assert.ok(outDir, "the artifact directory exists");
  fs.writeFileSync(path.join(outDir, "bundle.json"), `${JSON.stringify({ files: [...bundle, "bundle.json"] }, null, 1)}\n`);
  const listed = JSON.parse(fs.readFileSync(path.join(outDir, "bundle.json"), "utf8")).files;
  for (const f of listed) assert.ok(fs.statSync(path.join(outDir, f)).size > 0, `${f} is missing or empty in ${outDir}`);
  assert.ok(listed.length >= 4 + 2);
  // negative controls: a removed registration and an extra one differ from the list
  assert.notDeepEqual(guard.declared.map((d) => d.name).slice(1), EXPECTED);
  assert.notDeepEqual([...guard.declared.map((d) => d.name), "P-4.9 an extra test"], EXPECTED);
  // a body that returns early is listed
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  return assert.rejects(body(true), /returned before its last statement/).then(() => assert.deepEqual(early.problems(), ["early"]));
});
