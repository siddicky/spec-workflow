// AC-5 / AC-8: the ordinary suite under restriction. This file runs test/ordinary-suite.sh (the driver) once and asserts what it wrote:
// summary.json, the receipts and bundle.json of its R-out directory. It is heavy (the driver runs the shards, the node:test suite three
// times, the property suites at two seeds and 80 generated sequences), so it runs only with RT_S01_HEAVY=1, which the AC check commands
// set and the driver never does. Without it the file registers one skipped test, which keeps the ordinary suite from rerunning itself;
// the driver counts that skip (and `P-9.4 regeneration` outside a git checkout) as the only allowed ones.
//
// Pins: P-5.1 to P-5.8 and P-8.1 (each test title starts with its pin). Expected values come from the plan: the run inventory and the
// D7 failure fixture (test/fixtures/d7-base-failures.json, generated from a detached worktree of the base commit), never from the driver.
// R-child: the driver is started with childEnv(); scratch folders live under os.tmpdir() (never in test/, which the mutant runner copies).
//
// Run-once cache: every pin below runs in the same container on the same snapshot, so the suite runs once per container. The first check that
// needs it runs the whole driver and saves its output under /tmp/s01-ordinary-cache/<cache key>/ (helpers/ordinary-cache.mjs: atomic save,
// completion marker last, mkdir lock with stale-lock detection); every later check, and a second whole-file run, loads the saved run and asserts
// only its own pin against it. A check reruns the suite when the revision (HEAD, uncommitted tracked changes, plugins/ tree) differs, the saved summary.head names another commit, the marker is missing or the saved run is incomplete.
// Each check prints one line, `S01-ORDINARY run=<run-id> tree=<hash> reused|ran`.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv, execGuard } from "./helpers/node-report.mjs";
import { CACHE_ROOT, cacheKey, headOf, obtain, save } from "./helpers/ordinary-cache.mjs";
import { s01Out } from "./helpers/s01-out.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const R = path.resolve(HERE, "..");
const DRIVER = path.join(HERE, "ordinary-suite.sh");
const HEAVY = process.env.RT_S01_HEAVY === "1";
const HEAVY_SKIP = "P-5.6 clean-controls is skipped without RT_S01_HEAVY=1";

if (!HEAVY) {
  test(HEAVY_SKIP, { skip: "RT_S01_HEAVY=1 is not set: this file runs the whole ordinary suite" }, () => {});
} else {
  const RTP = "plugins/spec-workflow/review-tracker";
  const TESTDIR = `${RTP}/test`;
  const SUITES = ["zero-test-property", "preflight-generation-model"];
  const SEEDS = [101, 202];
  const SHARDS = ["impl-seq", "mutants", "reliability", "orchestration", "state-dir", "experiment"];
  // the plan's run inventory (step 8), stated here independently of the driver
  const INVENTORY = [
    ...SHARDS.map((s) => ({ id: `shard-${s}`, cwd: ".", command: `RT_ONLY=${s} zsh ${TESTDIR}/run-all.sh` })),
    { id: "node-tests-root", cwd: ".", command: `RT_ONLY=node-tests RT_NODE_TAP=<out>/node-tests-root.tap zsh ${TESTDIR}/run-all.sh` },
    { id: "node-tests-testdir", cwd: TESTDIR, command: "RT_ONLY=node-tests RT_NODE_TAP=<out>/node-tests-testdir.tap zsh ./run-all.sh" },
    { id: "node-test-glob-root", cwd: ".", command: `node --test --test-reporter=tap ${TESTDIR}/*.test.mjs` },
    ...SUITES.flatMap((suite) => SEEDS.map((seed) => ({
      id: `property-${suite}-seed-${seed}`, cwd: ".",
      command: `RT_PBT_SEED=${seed} node --import ${TESTDIR}/helpers/todo-body-marker.mjs --import <out>/pbt-observe.mjs --test --test-reporter=tap ${TESTDIR}/${suite}.test.mjs`,
    }))),
    ...[1, 2].map((gen) => ({
      id: `impl-seq-gen${gen}`, cwd: ".",
      command: `node ${TESTDIR}/impl-seq.mjs --server <work>/tracker/srv --work <work>/work-gen${gen} --mode inproc --from 5001 --count 40 --gen ${gen}`,
    })),
  ];
  const NODE_TESTS = ["node-tests-root", "node-tests-testdir"];
  const EXCLUDED_NAMES = /^(?:ANTHROPIC_|OPENAI_|TYPESAFE_|CODEX_|CLAUDE_|MUSE_|GROK_|RT_PBT_)|_API_KEY$|_COMPANION_MODEL$|^(?:RT_TD|RT_TRACKER_ROOT|RT_ALLOW_TRACKER_ROOT|SEQ_INPROC|SEQ_REAL)$/;
  const ALLOWED_NAMES = ["__CF_USER_TEXT_ENCODING", "HOME", "PATH", "SEQ_PATHENV", "TMPDIR", "LANG", "REVIEW_TRACKER_JEV_FAKE", "RT_ORDINARY_DRIVER", "PWD", "OLDPWD", "SHLVL", "_"];
  const MODEL_AND_RUST_TOOLS = ["claude", "codex", "muse", "grok", "cargo", "rustc"];
  const fixture = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures", "d7-base-failures.json"), "utf8"));

  // R-exec: a test counts as run only when its body reaches its last statement, which calls end()
  const guard = execGuard();
  const t = (name, fn) => test(name, { timeout: 2_700_000 }, guard.wrap(name, fn));

  let outDir;
  let running;
  let freshDirEmpty = null;
  const driverLines = []; // what the driver's own s01Out call printed
  const REPO = path.resolve(R, "..", "..", "..");
  // one driver run into `dir`; resolves with its exit code, signal and output, which it also writes to the directory
  const runDriver = (dir) => new Promise((resolve) => {
    const child = spawn("bash", ["-c", 'exec zsh "$@"', "ordinary-suite", DRIVER, dir], { cwd: REPO, env: childEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("close", (code, signal) => {
      fs.writeFileSync(path.join(dir, "driver-output.log"), output);
      fs.writeFileSync(path.join(dir, "driver-result.json"), `${JSON.stringify({ code, signal })}\n`);
      resolve({ code, signal, output });
    });
  });
  // the one driver run of this process: its artifacts go to the R-out directory, whose S01-OUT line is printed first. The run itself is the
  // container's saved one when the tree is the same and the saved run is complete; otherwise it is made here and saved.
  function driver(ctx) {
    outDir ??= s01Out("AC-5", { t: { diagnostic: (line) => { driverLines.push(line); ctx.diagnostic(line); } } });
    running ??= (async () => {
      freshDirEmpty = fs.readdirSync(outDir).length === 0;
      const hash = cacheKey(REPO), head = headOf(REPO);
      let result;
      const got = await obtain({
        hash, head,
        produce: async (runId) => {
          result = await runDriver(outDir);
          fs.writeFileSync(path.join(outDir, "ordinary-run.json"), `${JSON.stringify({ run_id: runId, tree: hash })}\n`);
          if (cacheKey(REPO) === hash) save(CACHE_ROOT, hash, outDir, runId);
          else ctx.diagnostic(`S01-CACHE-SKIPPED tree=${hash} the revision changed while the suite ran; the run is not saved`);
        },
      });
      if (got.mode === "reused") {
        for (const f of fs.readdirSync(got.dir)) if (f !== "COMPLETE") fs.cpSync(path.join(got.dir, f), path.join(outDir, f), { recursive: true });
        const saved = JSON.parse(fs.readFileSync(path.join(outDir, "driver-result.json"), "utf8"));
        result = { ...saved, output: fs.readFileSync(path.join(outDir, "driver-output.log"), "utf8") };
      }
      ctx.diagnostic(`S01-ORDINARY run=${got.run_id} tree=${hash} ${got.mode}`);
      return result;
    })();
    return running;
  }
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(outDir, rel), "utf8"));
  const summaryOf = async (ctx) => { await driver(ctx); return readJson("summary.json"); };
  const byId = (summary, id) => summary.runs.find((r) => r.id === id);

  // the test file named by a stack frame (relative to the test directory when it is inside it)
  const testFileOfFrame = (line) => { const m = /(\/[^\s:'"()]*?\.test\.mjs):\d+:\d+/.exec(line); return m ? m[1].split("review-tracker/test/")[1] ?? path.basename(m[1]) : null; };
  // the failing tests of a TAP report: each top-level `not ok` with the file of its `location:`
  function failuresOf(tap) {
    const lines = tap.split("\n"), out = [];
    lines.forEach((line, i) => {
      const m = /^not ok \d+ - (.*)$/.exec(line);
      if (!m || / # (?:TODO|SKIP)\b/.test(m[1])) return; // a known-issue todo prints `not ok` but is not a failure
      let file = null, stackFile = null;
      for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]); j++) {
        const l = /^  location: '(.*?)(?::\d+:\d+)?'$/.exec(lines[j]);
        if (l) file = l[1].split("review-tracker/test/")[1] ?? path.basename(l[1]);
        else stackFile ??= testFileOfFrame(lines[j]);
      }
      // a test registered through the todo-body preload reports that helper as its location: its test file is the first one in its stack
      if (file?.startsWith("helpers/") && stackFile) file = stackFile;
      out.push({ file: file ?? m[1], name: m[1].replace(/ # (?:SKIP|TODO)\b.*$/, "") });
    });
    return out.sort((a, b) => `${a.file}\t${a.name}`.localeCompare(`${b.file}\t${b.name}`, "en"));
  }
  const identities = (list) => list.map((x) => `${x.file}\t${x.name}`).sort();
  const expectedFailures = (cwd) => fixture.runs[cwd].failures;

  // what the bundle of a driver directory must list for the inventory (P-5.8), and the problems of a directory against it
  function requiredFiles(ids) {
    const files = ["summary.json", "bundle.json", "probe.log"];
    for (const id of ids) {
      files.push(`${id}.log`, `${id}.receipt.json`);
      if (id.startsWith("shard-")) files.push(`logs/${id}/${id.slice("shard-".length)}.log`);
      if (NODE_TESTS.includes(id)) files.push(`logs/${id}/node-tests.log`, `${id}.tap`);
    }
    return files;
  }
  function bundleProblems(dir, ids = INVENTORY.map((r) => r.id)) {
    let bundle;
    try { bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8")); } catch (e) { return [`bundle.json: ${e.message}`]; }
    const problems = [];
    const listed = Array.isArray(bundle.files) ? bundle.files : [];
    if (!listed.length) problems.push("bundle.json lists no files");
    for (const f of listed) {
      if (typeof f !== "string" || path.isAbsolute(f) || f.split("/").includes("..")) { problems.push(`bundle.json lists an unsafe path ${JSON.stringify(f)}`); continue; }
      let size = 0;
      try { size = fs.statSync(path.join(dir, f)).size; } catch { /* missing */ }
      if (size === 0) problems.push(`${f} is listed in bundle.json but is missing or empty`);
    }
    for (const f of requiredFiles(ids)) if (!listed.includes(f)) problems.push(`${f} is not listed in bundle.json`);
    return problems;
  }

  // P-5.7: the artifact producers are judged by the S01-OUT line each one EMITTED in the saved run (the node-tests TAP files and the glob run's log), never by
  // its source text. The directories the lines name were the driver's private ones and are gone with it, so what each held is read from summary.json's s01_out,
  // which the driver filled while they still existed: a fresh s01-<ac> directory of the private TMPDIR, a non-empty bundle.json, and every file it lists non-empty.
  const PRODUCERS = [["counterexample-replay", "AC-1"], ["shrink-predicate", "AC-2"], ["mutants-tuning", "AC-3"], ["mutants-history", "AC-4"], ["refused-state", "AC-7"]];
  const S01_OUT_SOURCES = ["node-tests-root.tap", "node-tests-testdir.tap", "node-test-glob-root.log"];
  const S01_OUT_LINE = /^\s*(?:#|ℹ)\s*S01-OUT (AC-[A-Za-z0-9._-]+) (\S+) (\S+) (clean|dirty|no-git)$/;
  function producerProblems(dir, summary) {
    const problems = [];
    const emitted = [];
    for (const source of S01_OUT_SOURCES) {
      let text = "";
      try { text = fs.readFileSync(path.join(dir, source), "utf8"); } catch { problems.push(`${source} is missing from the saved run`); }
      for (const line of text.split("\n")) { const m = S01_OUT_LINE.exec(line); if (m) emitted.push({ source, ac: m[1], dir: m[2], head: m[3], state: m[4] }); }
    }
    const recorded = Array.isArray(summary.s01_out) ? summary.s01_out : [];
    const named = new Set();
    for (const [name, ac] of PRODUCERS) {
      for (const source of S01_OUT_SOURCES) {
        const lines = emitted.filter((e) => e.source === source && e.ac === ac);
        if (lines.length === 0) problems.push(`${name}: no S01-OUT ${ac} line in ${source}`);
        for (const e of lines) {
          const who = `${name} (${source}, ${e.dir})`;
          if (named.has(e.dir)) problems.push(`${who}: the directory was named by more than one line`);
          named.add(e.dir);
          if (e.head !== summary.head) problems.push(`${who}: the line names the head ${e.head}, the saved run's is ${summary.head}`);
          const rec = recorded.find((r) => r.source === source && r.ac === ac && r.dir === e.dir);
          if (!rec) { problems.push(`${who}: the driver recorded nothing for the directory`); continue; }
          if (!rec.exists) { problems.push(`${who}: the directory did not exist when the driver looked`); continue; }
          if (!rec.fresh) problems.push(`${who}: not a fresh s01-${ac} directory of the run's private TMPDIR`);
          if (!(rec.bundle_bytes > 0)) problems.push(`${who}: bundle.json is missing or empty`);
          if (!Array.isArray(rec.listed) || rec.listed.length === 0) problems.push(`${who}: bundle.json lists no files`);
          for (const f of rec.listed ?? []) if (!(f.bytes > 0)) problems.push(`${who}: ${JSON.stringify(f.file)} is listed in bundle.json but is missing or empty`);
        }
      }
    }
    return problems;
  }

  t("P-5.1 summary.json lists exactly the run inventory of step 8, each with its cwd and at least 1 passed", async (ctx, end) => {
    const summary = await summaryOf(ctx);
    assert.deepEqual(summary.runs.map(({ id, cwd, command }) => ({ id, cwd, command })), INVENTORY);
    assert.equal(summary.runs.length, 6 + 2 + 1 + SUITES.length * SEEDS.length + 2);
    for (const run of summary.runs) assert.ok(run.pass >= 1, `${run.id}: ${run.pass} passed`);
    assert.ok(freshDirEmpty, "the driver started in a fresh, empty R-out directory");
    end();
  });

  t("P-5.2 each node-tests run's failures equal the committed base fixture's set for its cwd, and every other run reports 0 failed", async (ctx, end) => {
    const summary = await summaryOf(ctx);
    // the fixture itself: 5 failures across 4 files from the test directory, none from the repository root
    assert.equal(expectedFailures(TESTDIR).length, 5);
    assert.equal(new Set(expectedFailures(TESTDIR).map((f) => f.file)).size, 4);
    assert.equal(expectedFailures(".").length, 0);
    for (const id of NODE_TESTS) {
      const run = byId(summary, id);
      assert.deepEqual(identities(run.failing), identities(expectedFailures(run.cwd)), `${id} fails with the fixture's set for ${run.cwd}`);
      assert.equal(run.fail, expectedFailures(run.cwd).length, `${id}: the failed count`);
      assert.equal(run.exit, expectedFailures(run.cwd).length ? 1 : 0, `${id}: the exit code`);
    }
    const glob = byId(summary, "node-test-glob-root");
    assert.deepEqual(glob.failing, [], "the root node --test run fails nothing");
    assert.equal(glob.fail, 0);
    for (const run of summary.runs.filter((r) => !NODE_TESTS.includes(r.id) && r.id !== "node-test-glob-root")) {
      assert.equal(run.fail, 0, `${run.id}: ${run.fail} failed`);
      assert.equal(run.exit, 0, `${run.id}: exit ${run.exit}`);
    }
    end();
  });

  t("P-5.3 the property suites at seeds 101 and 202, and impl-seq seeds 5001-5040 under gen 1 and gen 2, report 0 failed", async (ctx, end) => {
    const summary = await summaryOf(ctx);
    for (const suite of SUITES) {
      for (const seed of SEEDS) {
        const run = byId(summary, `property-${suite}-seed-${seed}`);
        assert.equal(run.fail, 0, `${run.id}: ${run.fail} failed`);
        // the driver's own verdict: credited only when every declared property has its receipt at this seed and its named ok line
        assert.deepEqual(run.problems, [], `${run.id}: the driver did not credit this seed run: ${JSON.stringify(run.problems)}`);
        assert.equal(run.ok, true, `${run.id}: the driver's verdict is not ok`);
        assert.ok(run.cases > 0, `${run.id}: no cases`);
        // the seed is the one the suite's own process resolved, not the one the driver asked for
        assert.ok(run.observed.some((o) => o.suite === `${suite}.test.mjs` && o.seed === seed), `${run.id}: the suite never reported seed ${seed}`);
        assert.ok(run.observed.every((o) => o.seed === seed && o.error === null), `${run.id}: a process ran at another seed: ${JSON.stringify(run.observed)}`);
      }
    }
    const seeds = Array.from({ length: 40 }, (_, i) => 5001 + i);
    for (const gen of [1, 2]) {
      const run = byId(summary, `impl-seq-gen${gen}`);
      assert.equal(run.fail, 0);
      assert.equal(run.sequences, 40, `generator ${gen}: sequences`);
      assert.deepEqual(run.seeds, seeds, `generator ${gen}: the seeds its process completed`);
      assert.equal(run.generator, gen, `generator ${gen}: the generator the sequences exercised`);
    }
    end();
  });

  t("P-5.4 the driver runs in an env -i allowlisted environment with a private HOME and SEQ_PATHENV equal to its private PATH, and a probe child reports no excluded name", async (ctx, end) => {
    const summary = await summaryOf(ctx);
    const source = fs.readFileSync(DRIVER, "utf8");
    assert.match(source, /env -i HOME=\$WORK\/home PATH=\$PRIV_PATH SEQ_PATHENV=\$PRIV_PATH TMPDIR=\$WORK\/tmp LANG=\S+ REVIEW_TRACKER_JEV_FAKE=1 RT_ORDINARY_DRIVER=1 "\$@"/);
    assert.match(source, /^PRIV_PATH=\$WORK\/bin:\/usr\/bin:\/bin$/m);
    assert.match(source, /for tool in node git zsh jq perl npm; do/);
    // the probe child's own report: every name it holds is on the allowlist, none is excluded
    const probe = fs.readFileSync(path.join(outDir, "probe.log"), "utf8").split("\n");
    const names = probe.filter((l) => l.startsWith("KEY ")).map((l) => l.slice(4));
    assert.ok(probe.includes("END"), "the probe finished");
    assert.deepEqual(names.filter((n) => EXCLUDED_NAMES.test(n)), []);
    assert.deepEqual(names.filter((n) => !ALLOWED_NAMES.includes(n)), []);
    for (const n of ["HOME", "PATH", "SEQ_PATHENV", "TMPDIR", "LANG", "REVIEW_TRACKER_JEV_FAKE", "RT_ORDINARY_DRIVER"]) assert.ok(names.includes(n), `${n} is passed`);
    assert.deepEqual(summary.probe.problems, []);
    assert.deepEqual([...summary.tools_checked].sort(), [...MODEL_AND_RUST_TOOLS].sort());
    assert.deepEqual(probe.filter((l) => l.startsWith("RESOLVED ")), [], "no tool resolved in the probe child");
    // the impl-seq shard reports at least 400 in-process sequences, and every extra seed and generator run has a positive count
    assert.ok(byId(summary, "shard-impl-seq").sequences >= 400, `${byId(summary, "shard-impl-seq").sequences} in-process sequences`);
    for (const run of summary.runs.filter((r) => r.id.startsWith("property-"))) assert.ok(run.cases > 0, `${run.id} cases`);
    for (const run of summary.runs.filter((r) => r.id.startsWith("impl-seq-gen"))) assert.ok(run.sequences > 0, `${run.id} sequences`);
    end();
  });

  t("P-5.5 failure identities come from each node-tests invocation's own full TAP, and the base fixture records the command and base SHA", async (ctx, end) => {
    const summary = await summaryOf(ctx);
    for (const id of NODE_TESTS) {
      const tap = fs.readFileSync(path.join(outDir, `${id}.tap`), "utf8");
      assert.match(tap, /^# fail \d+$/m, `${id}: the TAP is the unfiltered report`);
      assert.match(tap, /duration_ms:/, `${id}: the TAP holds the runner's own detail lines`);
      assert.deepEqual(identities(byId(summary, id).failing), identities(failuresOf(tap)), `${id}: the summary's failures are the TAP file's`);
    }
    // the base fixture
    assert.match(fixture.base_sha, /^4c6a4fb[0-9a-f]{33}$/);
    for (const [cwd, run] of Object.entries(fixture.runs)) {
      assert.equal(run.cwd, cwd);
      assert.match(run.command, /^node --test --test-reporter=tap .*\*\.test\.mjs$/, `the command of ${cwd}`);
      assert.ok(Array.isArray(run.failures) && run.failures.every((f) => f.file.endsWith(".test.mjs") && f.name), `the failures of ${cwd} are file and test name`);
    }
    // test/node-tests.sh: RT_NODE_TAP also writes the full TAP, and what it prints and its exit code do not change
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clean-controls-nodetap-")));
    try {
      fs.writeFileSync(path.join(dir, "a.test.mjs"), 'import { test } from "node:test";\ntest("a passes", () => {});\n');
      fs.writeFileSync(path.join(dir, "b.test.mjs"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("b fails", () => { assert.equal(1, 2); });\n');
      const tap = path.join(dir, "full.tap");
      const run = (extra) => spawnSync("bash", ["-c", 'exec zsh "$@"', "node-tests", path.join(HERE, "node-tests.sh")], { cwd: dir, env: childEnv({ RT_TD: dir, ...extra }), encoding: "utf8" });
      const plain = run({}), tapped = run({ RT_NODE_TAP: tap });
      assert.equal(plain.status, 1);
      assert.equal(tapped.status, plain.status, "the exit code is unchanged");
      assert.equal(tapped.stdout, plain.stdout, "the filtered output is unchanged");
      assert.match(plain.stdout, /^1 passed, 1 failed$/m);
      assert.ok(!plain.stdout.includes("duration_ms"), "the printed output is filtered");
      const full = fs.readFileSync(tap, "utf8");
      assert.match(full, /duration_ms:/);
      assert.match(full, /^# tests 2$/m);
      assert.match(full, /^not ok \d+ - b fails$/m);
      assert.match(full, /^ok \d+ - a passes$/m);
      assert.deepEqual(identities(failuresOf(full)), [`b.test.mjs\tb fails`]);
      assert.equal(fs.existsSync(path.join(dir, "none.tap")), false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    end();
  });

  t("P-5.6 clean-controls registers one skipped test without RT_S01_HEAVY=1, and runs in full with it", async (ctx, end) => {
    const env = childEnv();
    delete env.RT_S01_HEAVY;
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", path.join(HERE, "clean-controls.test.mjs")], { cwd: HERE, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^# tests 1$/m);
    assert.match(r.stdout, /^# skipped 1$/m);
    assert.match(r.stdout, /^# pass 0$/m);
    assert.match(r.stdout, /^# fail 0$/m);
    assert.ok(r.stdout.split("\n").some((l) => l.startsWith(`ok 1 - ${HEAVY_SKIP} # SKIP`)), `the one test is ${HEAVY_SKIP}: ${r.stdout}`);
    // the driver counted that skip, in each node:test run it made, and nothing else (P-9.4 regeneration only outside a git checkout)
    const summary = await summaryOf(ctx);
    const expected = [HEAVY_SKIP, ...(summary.in_git ? [] : ["P-9.4 regeneration"])].sort();
    for (const id of [...NODE_TESTS, "node-test-glob-root"]) assert.deepEqual(byId(summary, id).skipped, expected, `${id}: skipped tests`);
    // and runs in full with it: this very run is the proof, since the pins above ran
    assert.equal(HEAVY, true);
    end();
  });

  t("P-5.7 every artifact-producing AC test prints an S01-OUT line naming a fresh directory that holds its artifacts, and two runs name different directories", async (ctx, end) => {
    await driver(ctx);
    // the driver's directory: made by s01Out for this run, empty when the driver started, now holding the artifacts
    assert.ok(path.isAbsolute(outDir) && path.basename(outDir).startsWith("s01-AC-5-"), outDir);
    for (const f of ["summary.json", "bundle.json", ...NODE_TESTS.map((id) => `${id}.tap`), ...SHARDS.map((s) => `logs/shard-${s}/${s}.log`)]) {
      assert.ok(fs.statSync(path.join(outDir, f)).size > 0, `${f} is in the artifact directory`);
    }
    for (const suite of SUITES) for (const seed of SEEDS) assert.ok(fs.statSync(path.join(outDir, `property-${suite}-seed-${seed}.receipt.json`)).size > 0);
    for (const gen of [1, 2]) assert.ok(fs.statSync(path.join(outDir, `impl-seq-gen${gen}.receipt.json`)).size > 0);
    // two consecutive calls name different, empty directories
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "clean-controls-out-"));
    try {
      const lines = [];
      const first = s01Out("AC-5", { base, t: { diagnostic: (l) => lines.push(l) } });
      const second = s01Out("AC-5", { base, t: { diagnostic: (l) => lines.push(l) } });
      assert.notEqual(first, second);
      assert.deepEqual([fs.readdirSync(first), fs.readdirSync(second)], [[], []]);
      assert.equal(lines.length, 2);
      for (const [i, dir] of [first, second].entries()) assert.match(lines[i], new RegExp(`^S01-OUT AC-5 ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\S+ (?:clean|dirty|no-git)$`));
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
    // the driver itself: the line its own s01Out call emitted names this directory, and the directory holds its artifacts
    assert.equal(driverLines.length, 1, `the driver's directory was named by one S01-OUT line: ${driverLines}`);
    assert.match(driverLines[0], new RegExp(`^S01-OUT AC-5 ${outDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\S+ (?:clean|dirty|no-git)$`));
    // the other artifact producers (counterexample-replay AC-1, shrink-predicate AC-2, mutants-tuning AC-3, mutants-history AC-4, refused-state AC-7):
    // each emitted its S01-OUT line in every node:test run of the saved ordinary suite, naming a fresh directory with a non-empty bundle.json of non-empty files
    const summary = readJson("summary.json");
    assert.deepEqual(producerProblems(outDir, summary), [], "an artifact producer of the saved run");
    // negative controls: a saved run whose log lacks one producer's S01-OUT line, or whose recorded directory was empty or not fresh, fails
    const control = fs.mkdtempSync(path.join(os.tmpdir(), "clean-controls-producers-"));
    try {
      const fresh = (name) => { const d = path.join(control, name); fs.mkdirSync(d); for (const f of [...S01_OUT_SOURCES, "summary.json"]) fs.copyFileSync(path.join(outDir, f), path.join(d, f)); return d; };
      for (const [name, ac] of PRODUCERS) {
        const d = fresh(`no-${ac}`);
        const tap = path.join(d, "node-tests-testdir.tap");
        fs.writeFileSync(tap, fs.readFileSync(tap, "utf8").split("\n").filter((l) => !new RegExp(`S01-OUT ${ac} `).test(l)).join("\n"));
        assert.match(producerProblems(d, summary).join("\n"), new RegExp(`${name}: no S01-OUT ${ac} line in node-tests-testdir\\.tap`), `${name}: a log without its S01-OUT line fails`);
      }
      const mutated = (change) => { const copy = JSON.parse(JSON.stringify(summary)); change(copy.s01_out.find((r) => r.ac === "AC-3")); return producerProblems(outDir, { ...copy }).join("\n"); };
      assert.match(mutated((r) => { r.exists = false; }), /mutants-tuning .*did not exist/);
      assert.match(mutated((r) => { r.fresh = false; }), /mutants-tuning .*not a fresh s01-AC-3 directory/);
      assert.match(mutated((r) => { r.bundle_bytes = 0; }), /mutants-tuning .*bundle\.json is missing or empty/);
      assert.match(mutated((r) => { r.listed = []; }), /mutants-tuning .*bundle\.json lists no files/);
      assert.match(mutated((r) => { r.listed = [{ file: "x.log", bytes: 0 }]; }), /"x\.log" is listed in bundle\.json but is missing or empty/);
      assert.match(producerProblems(outDir, { ...summary, s01_out: [] }).join("\n"), /the driver recorded nothing for the directory/);
      assert.match(producerProblems(outDir, { ...summary, head: "0".repeat(40) }).join("\n"), /the saved run's is 0{40}/);
    } finally { fs.rmSync(control, { recursive: true, force: true }); }
    // refused-state (AC-7) too: run it twice, each run prints one S01-OUT AC-7 line naming a fresh directory that holds a non-empty
    // bundle.json and every file it lists, and the two runs name different directories
    const refusedBase = fs.mkdtempSync(path.join(os.tmpdir(), "clean-controls-refused-"));
    try {
      const dirs = [];
      for (const n of [1, 2]) {
        const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", path.join(HERE, "refused-state.test.mjs")], { cwd: REPO, env: childEnv({ RT_S01_OUT: refusedBase }), encoding: "utf8", timeout: 900_000 });
        assert.equal(r.status, 0, `refused-state run ${n}: ${r.stdout.slice(-800)}${r.stderr.slice(-400)}`);
        const lines = r.stdout.split("\n").map((l) => /^\s*# (S01-OUT AC-7 .*)$/.exec(l)?.[1]).filter(Boolean);
        assert.equal(lines.length, 1, `run ${n} printed exactly one S01-OUT AC-7 line: ${lines}`);
        const m = /^S01-OUT AC-7 (\S+) (\S+) (clean|dirty|no-git)$/.exec(lines[0]);
        assert.ok(m, lines[0]);
        const dir = m[1];
        assert.ok(path.isAbsolute(dir) && fs.realpathSync(dir).startsWith(fs.realpathSync(refusedBase)) && path.basename(dir).startsWith("s01-AC-7-"), `a fresh directory under the output base: ${dir}`);
        const listed = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8")).files;
        assert.ok(fs.statSync(path.join(dir, "bundle.json")).size > 0 && listed.length > 1 && listed.includes("bundle.json"), "a non-empty bundle.json that lists files");
        for (const f of listed) assert.ok(fs.statSync(path.join(dir, f)).size > 0, `${f} is listed and non-empty in ${dir}`);
        dirs.push(dir);
      }
      assert.notEqual(dirs[0], dirs[1], "two runs name different directories");
    } finally { fs.rmSync(refusedBase, { recursive: true, force: true }); }
    end();
  });

  t("P-5.8 the driver's bundle.json lists one receipt and one log per run plus summary.json and both TAP files, and a bundle missing one file makes the check fail", async (ctx, end) => {
    await driver(ctx);
    const ids = INVENTORY.map((r) => r.id);
    assert.deepEqual(bundleProblems(outDir), []);
    const bundle = readJson("bundle.json");
    for (const id of ids) {
      assert.ok(bundle.files.includes(`${id}.receipt.json`), `${id}: its receipt`);
      assert.ok(bundle.files.includes(`${id}.log`), `${id}: its log`);
    }
    for (const f of ["summary.json", "node-tests-root.tap", "node-tests-testdir.tap", "bundle.json"]) assert.ok(bundle.files.includes(f), f);
    for (const s of SHARDS) assert.ok(bundle.files.includes(`logs/shard-${s}/${s}.log`), `the ${s} shard log`);
    // negative fixtures: copies of the directory with one file removed, one emptied, one entry dropped from the bundle
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "clean-controls-bundle-"));
    try {
      const variant = (name, mutate) => {
        const dir = path.join(copy, name);
        fs.cpSync(outDir, dir, { recursive: true });
        mutate(dir);
        return bundleProblems(dir);
      };
      const seedReceipt = `property-${SUITES[0]}-seed-${SEEDS[0]}.receipt.json`;
      assert.deepEqual(variant("same", () => {}), []);
      assert.match(variant("no-receipt", (d) => fs.rmSync(path.join(d, seedReceipt)))[0], new RegExp(`${seedReceipt} is listed in bundle.json but is missing or empty`));
      assert.match(variant("no-shard-log", (d) => fs.rmSync(path.join(d, "logs/shard-impl-seq/impl-seq.log")))[0], /shard-impl-seq\/impl-seq\.log is listed/);
      assert.match(variant("no-tap", (d) => fs.rmSync(path.join(d, "node-tests-testdir.tap")))[0], /node-tests-testdir\.tap is listed/);
      assert.match(variant("empty-summary", (d) => fs.writeFileSync(path.join(d, "summary.json"), ""))[0], /summary\.json is listed/);
      assert.match(variant("unlisted", (d) => {
        const b = JSON.parse(fs.readFileSync(path.join(d, "bundle.json"), "utf8"));
        b.files = b.files.filter((f) => f !== `impl-seq-gen2.receipt.json`);
        fs.writeFileSync(path.join(d, "bundle.json"), JSON.stringify(b));
      })[0], /impl-seq-gen2\.receipt\.json is not listed in bundle\.json/);
      assert.match(variant("unsafe", (d) => {
        const b = JSON.parse(fs.readFileSync(path.join(d, "bundle.json"), "utf8"));
        b.files.push("../escape");
        fs.writeFileSync(path.join(d, "bundle.json"), JSON.stringify(b));
      })[0], /unsafe path/);
    } finally { fs.rmSync(copy, { recursive: true, force: true }); }
    end();
  });

  t("P-8.1 under the driver's environment the model CLIs and the Rust tools do not resolve, no key or companion variable is set, and the run passes with only the 5 D7 failures", async (ctx, end) => {
    const result = await driver(ctx);
    const summary = readJson("summary.json");
    assert.equal(result.signal, null);
    assert.equal(result.code, 0, `the driver exited ${result.code}:\n${result.output.slice(-4000)}`);
    assert.equal(summary.ok, true, JSON.stringify(summary.runs.filter((r) => !r.ok).map((r) => [r.id, r.problems])));
    assert.deepEqual(summary.probe.resolved, []);
    assert.deepEqual(summary.probe.problems, []);
    assert.deepEqual([...summary.tools_checked].sort(), [...MODEL_AND_RUST_TOOLS].sort());
    assert.deepEqual(summary.probe.keys.filter((n) => EXCLUDED_NAMES.test(n)), []);
    // the private bin dir holds node, git, zsh, jq and perl, and `npm` as the one addition (orchestrator-approved 2026-11-29): the S01 container
    // has no `make` and npm sits outside /usr/bin:/bin, so without it only 13 of the 18 wrappers of the P-6.4 calibration in
    // zero-test-property.test.mjs reach a real shell and its threshold of 14 is not met (no threshold is lowered). No model CLI and no Rust tool is in it.
    const BASE_BIN = ["node", "git", "zsh", "jq", "perl"];
    const ADDED_BIN = "npm";
    assert.deepEqual(summary.probe.bin, [...BASE_BIN, ADDED_BIN].sort(), "the probe child's listing of the private bin dir: the five allowlisted tools and npm, nothing else");
    assert.deepEqual(summary.probe.bin.filter((n) => MODEL_AND_RUST_TOOLS.includes(n)), [], "no model CLI and no Rust tool is linked into the bin dir");
    assert.match(fs.readFileSync(DRIVER, "utf8"), new RegExp(`^for tool in ${[...BASE_BIN, ADDED_BIN].join(" ")}; do$`, "m"), "the driver links exactly these");
    // the ordinary suite passed without a toolchain: every run is ok, and the only failures anywhere are the 5 known D7 ones
    assert.ok(summary.runs.every((r) => r.ok));
    const failing = summary.runs.flatMap((r) => r.failing.map((f) => `${r.id}\t${f.file}\t${f.name}`));
    assert.equal(failing.length, 5, failing.join("\n"));
    assert.ok(failing.every((f) => f.startsWith("node-tests-testdir\t")));
    end();
  });

  // R-exec: every declared test reached its last statement
  test("guard: executed-count", () => {
    assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
    assert.equal(guard.declared.length, 9);
    assert.deepEqual(guard.declared.map((d) => d.name.split(" ")[0]), ["P-5.1", "P-5.2", "P-5.3", "P-5.4", "P-5.5", "P-5.6", "P-5.7", "P-5.8", "P-8.1"]);
  });
}
