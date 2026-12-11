#!/bin/zsh
# The ordinary suite under restriction (S01 step 8). Usage: zsh ordinary-suite.sh <out-dir>
#
# Runs the spec's ordinary suite with only an allowlist of the environment: every run is started with `env -i` and gets
#   HOME                 a private temp dir
#   PATH, SEQ_PATHENV    both a private bin dir of symlinks to node, git, zsh, jq, perl and npm, then /usr/bin:/bin
#                        (npm is the one addition to the node, git, zsh, jq, perl allowlist, orchestrator-approved 2026-11-29: the S01 container has no
#                        `make` and npm sits outside /usr/bin:/bin, so without it only 13 of the 18 wrappers of the P-6.4 calibration in
#                        zero-test-property.test.mjs reach a real shell and its threshold of 14 (`seen.real >= WRAPS.length - 4`) is not met;
#                        no threshold is lowered. No model CLI and no Rust tool is linked: the probe lists the bin dir and looks them up)
#                        (impl-seq hands SEQ_PATHENV to its tracker as path_env, so the tracker's children get the same restriction)
#   TMPDIR, LANG, REVIEW_TRACKER_JEV_FAKE=1, RT_ORDINARY_DRIVER=1
# and nothing else: no API key, no companion or model variable, no RT_TD, RT_TRACKER_ROOT, RT_ALLOW_TRACKER_ROOT, RT_PBT_* (a property
# run adds its own RT_PBT_SEED), no SEQ_INPROC or SEQ_REAL. The model CLIs and the Rust tools must not resolve, in this driver and in a
# probe child started the way the tracker starts its children (`sh -c` with PATH set to the run's path_env); the probe also prints its
# environment's key names, and none of the excluded names may be among them.
#
# The run inventory (stated once in the plan, asserted by clean-controls.test.mjs):
#   run-all.sh with RT_ONLY for impl-seq, mutants, reliability, orchestration, state-dir and experiment, from the repository root;
#   run-all.sh with RT_ONLY=node-tests from the repository root and from the test directory (the D7 failures depend on the cwd);
#   node --test over test/*.test.mjs from the repository root;
#   every property suite at RT_PBT_SEED=101 and at RT_PBT_SEED=202;
#   impl-seq in-process seeds 5001-5040 under generator 1 and generator 2.
# Each run gets RT_LOGS under <out-dir>/logs/<run id> and an explicit cwd. node-tests runs also get RT_NODE_TAP (their full TAP):
# failure identities (file and test name) are read from those files only and compared with test/fixtures/d7-base-failures.json.
#
# S01-OUT: the artifact directories the AC tests of the node:test runs named (their `S01-OUT <ac> <dir> ...` lines) are inspected before the
# driver removes its private TMPDIR, and summary.json's s01_out holds, per line, the directory, whether it is a fresh one and its bundle.json.
# <out-dir> receives, per run, <id>.log, <id>.rc, <id>.receipt.json (and <id>.tap for node-tests, the shard log under logs/<id>/),
# and summary.json, bundle.json (every file the directory must hold), probe.log, inventory.ndjson and pbt-observe.mjs.
# KI-38: the diagnostics `KI-38 hang: ...` that node-redirection-target-words.test.mjs prints when a deep parse hung and was retried are
# counted across the run logs and TAP files; the count is summary.json's ki38_hangs and the line `S01-KI38-HANGS <n>` on this driver's output.
# Exit code: 0 only when every run is judged ok (see summary.json) and every file listed in bundle.json exists and is non-empty.
set -u
zmodload zsh/datetime
DRIVER_T0=$EPOCHREALTIME
(( $# == 1 )) || { print -u2 "usage: zsh ordinary-suite.sh <out-dir>"; exit 2 }
mkdir -p -- "$1" || exit 2
OUT=${1:A}
TD=${0:A:h}
R=${TD:h}
REPO=${R:h:h:h}
RT=plugins/spec-workflow/review-tracker
SUITES=(zero-test-property preflight-generation-model)
PBT_SEEDS=(101 202)
absent_tools=(claude codex muse grok agy cargo rustc)

temp_root=$(cd -- "${TMPDIR:-/tmp}" && pwd -P) || exit 2
WORK=$(mktemp -d "$temp_root/rt-ordinary.XXXXXX") || exit 2
[[ -n $WORK && -d $WORK ]] || exit 2
trap 'rm -rf -- "$WORK"' EXIT
mkdir -p $WORK/home $WORK/bin $WORK/tmp $WORK/tracker/srv $WORK/tracker/bin $OUT/logs || exit 2
for tool in node git zsh jq perl npm; do
  src=$(command -v -- $tool) || { print -u2 "ordinary-suite: $tool is not on the PATH of the driver"; exit 2 }
  ln -s -- $src $WORK/bin/$tool
done
PRIV_PATH=$WORK/bin:/usr/bin:/bin
export PATH=$PRIV_PATH SEQ_PATHENV=$PRIV_PATH   # the driver's own commands are restricted too

# every run starts here: an empty environment and the allowlist
renv() { env -i HOME=$WORK/home PATH=$PRIV_PATH SEQ_PATHENV=$PRIV_PATH TMPDIR=$WORK/tmp LANG=en_US.UTF-8 REVIEW_TRACKER_JEV_FAKE=1 RT_ORDINARY_DRIVER=1 "$@"; }

# ---- the model CLIs and the Rust tools do not resolve: in the driver, and in a probe child started like the tracker's children
unresolved_here=()
for tool in $absent_tools; do command -v -- $tool > /dev/null 2>&1 && unresolved_here+=($tool); done
probe_js='import { spawnSync } from "node:child_process"; const r = spawnSync("sh", ["-c", process.argv[1]], { env: { ...process.env, PATH: process.env.SEQ_PATHENV }, encoding: "utf8" }); process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status ?? 1);'
probe_sh="for t in ${absent_tools[*]}; do echo \"CHECKED \$t\"; p=\$(command -v -- \$t) && echo \"RESOLVED \$t \$p\"; done; for f in \$(ls -1 \"\${PATH%%:*}\"); do echo \"BINENTRY \$f\"; done; env | cut -d= -f1 | sed 's/^/KEY /'; echo END"
renv node --input-type=module -e "$probe_js" "$probe_sh" > $OUT/probe.log 2>&1

# ---- what a property run reports about itself: the seed its own process resolved (through the helper, from its own environment)
IFS= read -r -d '' observe_js <<'JS'
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const { readPbtEnv, RECEIPTS } = await import(pathToFileURL("@PBT@").href);
let seed = null, runs = null, error = null;
const suite = String(process.argv[1] ?? "").split("/").pop();
try { const c = readPbtEnv(process.env); seed = c.seed ?? null; runs = c.runs ?? null; } catch (e) { error = String(e?.message ?? e); }
console.log(`S01-PBT-OBSERVED ${JSON.stringify({ suite, seed, runs, error })}`);
// at exit: every receipt runProperty recorded in this process (S01-PBT-RECEIPTS). The driver credits a property run from these and from the
// named tests of the TAP, never from the TAP pass count (a file whose tests register no body still passes once).
process.on("exit", () => {
  const receipts = RECEIPTS.map(({ name, kind, seed: s, numRuns, evaluated, failed }) => ({ name, kind, seed: s, numRuns, evaluated, failed }));
  try { fs.writeSync(1, `\nS01-PBT-RECEIPTS ${JSON.stringify({ suite, receipts })}\n`); } catch { /* stdout closed */ }
});
JS
print -r -- ${observe_js//@PBT@/$TD/helpers/pbt.mjs} > $OUT/pbt-observe.mjs

# the server copy the in-process impl-seq runs drive (as test-impl-seq.sh does)
cp $R/server/*.mjs $R/server/routing-menu.json $WORK/tracker/srv/ && ln -s $R/server/node_modules $WORK/tracker/srv/node_modules || exit 2

cp $R/bin/check-delta.mjs $WORK/tracker/bin/ || exit 2

# ---- the runs
INV=$OUT/inventory.ndjson
: > $INV
LENV=()   # extra environment of the next run, not part of its displayed command
# The runs start in the order below, each when the load already running leaves room: a run has a weight (about the number of
# processes it keeps busy), and the weights of the runs in flight never add up to more than the CPU count. A run heavier than the
# whole capacity still starts, alone. This keeps the timing-sensitive node:test runs from being starved by the other shards.
CPUS=$(sysctl -n hw.ncpu 2> /dev/null || getconf _NPROCESSORS_ONLN 2> /dev/null || print 4)
(( CPUS >= 1 )) || CPUS=4
mkdir -p $WORK/gate/weights $WORK/gate/done
typeset -i NEXT=0
# wait_for_room <sequence number> <weight>: returns once every earlier run has started and the runs in flight leave room for this one
wait_for_room() {
  local n=$1 w=$2 f cur
  local -i running_weight
  while (( n > 0 )) && [[ ! -e $WORK/gate/started.$((n - 1)) ]]; do sleep 0.2; done
  while true; do
    cur=0
    # Weights are immutable after the corresponding started marker is published.
    for f in $WORK/gate/weights/*(N); do
      [[ -e $WORK/gate/done/${f:t} ]] && continue
      running_weight=$(< $f)
      (( cur += running_weight ))
    done
    (( cur == 0 || cur + w <= CPUS )) && break
    sleep 0.5
  done
  print -r -- $w > $WORK/gate/weights/$n
  : > $WORK/gate/started.$n
}
# launch <id> <kind> <cwd, relative to the repository root> <displayed command> <extra json> <weight> -- <argv...>
launch() {
  local id=$1 kind=$2 cwd=$3 display=$4 extra=$5 weight=$6; shift 7
  local n=$NEXT; NEXT+=1
  display=${display//$OUT/<out>}; display=${display//$WORK/<work>}
  mkdir -p -- $OUT/logs/$id
  jq -cn --arg id $id --arg kind $kind --arg cwd $cwd --arg command $display --argjson extra $extra '{id:$id,kind:$kind,cwd:$cwd,command:$command,extra:$extra}' >> $INV
  ( wait_for_room $n $weight
    local t0=$EPOCHREALTIME
    cd -- $REPO/$cwd && renv RT_LOGS=$OUT/logs/$id ${LENV[@]} "$@" > $OUT/$id.log 2>&1; print -r -- $? > $OUT/$id.rc
    printf '{"start":%.1f,"seconds":%.1f}\n' $((t0 - DRIVER_T0)) $((EPOCHREALTIME - t0)) > $OUT/$id.sec
    : > $WORK/gate/done/$n ) &
  LENV=()
}
# the node:test runs are the heaviest and most timing-sensitive: serialize their runs before starting the other shards
launch node-tests-root node-tests . "RT_ONLY=node-tests RT_NODE_TAP=$OUT/node-tests-root.tap zsh $RT/test/run-all.sh" '{"shard":"node-tests"}' $CPUS -- RT_ONLY=node-tests RT_NODE_TAP=$OUT/node-tests-root.tap zsh $RT/test/run-all.sh
launch node-tests-testdir node-tests $RT/test "RT_ONLY=node-tests RT_NODE_TAP=$OUT/node-tests-testdir.tap zsh ./run-all.sh" '{"shard":"node-tests"}' $CPUS -- RT_ONLY=node-tests RT_NODE_TAP=$OUT/node-tests-testdir.tap zsh ./run-all.sh
launch node-test-glob-root node . "node --test --test-reporter=tap $RT/test/*.test.mjs" '{}' $CPUS -- zsh -c "node --test --test-reporter=tap $RT/test/*.test.mjs"
for shard in mutants impl-seq reliability orchestration state-dir experiment; do
  launch shard-$shard shard . "RT_ONLY=$shard zsh $RT/test/run-all.sh" "{\"shard\":\"$shard\"}" 3 -- RT_ONLY=$shard zsh $RT/test/run-all.sh
done
for suite in $SUITES; do
  for seed in $PBT_SEEDS; do
    launch property-$suite-seed-$seed property . "RT_PBT_SEED=$seed node --import $RT/test/helpers/todo-body-marker.mjs --import <out>/pbt-observe.mjs --test --test-reporter=tap $RT/test/$suite.test.mjs" "{\"suite\":\"$suite.test.mjs\",\"seed\":$seed}" 1 -- RT_PBT_SEED=$seed node --import $REPO/$RT/test/helpers/todo-body-marker.mjs --import $OUT/pbt-observe.mjs --test --test-reporter=tap $RT/test/$suite.test.mjs
  done
done
for gen in 1 2; do
  mkdir -p $WORK/work-gen$gen $WORK/state-gen$gen
  LENV=(REVIEW_TRACKER_STATE_DIR=$WORK/state-gen$gen REVIEW_TRACKER_COMPANION_ROOT=$R/companions SPEC_RALPH_SERVER_ROOT=$R)
  launch impl-seq-gen$gen impl-seq . "node $RT/test/impl-seq.mjs --server $WORK/tracker/srv --work $WORK/work-gen$gen --mode inproc --from 5001 --count 40 --gen $gen" "{\"gen\":$gen,\"from\":5001,\"count\":40}" 1 -- node $RT/test/impl-seq.mjs --server $WORK/tracker/srv --work $WORK/work-gen$gen --mode inproc --from 5001 --count 40 --gen $gen
done
wait
# the inventory lists the runs in the order the plan states them, not in the order they were started
CANON=(shard-impl-seq shard-mutants shard-reliability shard-orchestration shard-state-dir shard-experiment node-tests-root node-tests-testdir node-test-glob-root)
for suite in $SUITES; do for seed in $PBT_SEEDS; do CANON+=(property-$suite-seed-$seed); done; done
CANON+=(impl-seq-gen1 impl-seq-gen2)
for id in $CANON; do jq -c --arg id $id 'select(.id == $id)' $INV; done > $INV.ordered
mv -f -- $INV.ordered $INV

# ---- judge every run from its own output, write the receipts, summary.json and bundle.json
in_git=false
git -C $REPO rev-parse --is-inside-work-tree > /dev/null 2>&1 && in_git=true
IFS= read -r -d '' summary_js <<'JS'
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const [OUT, TD, REPO, IN_GIT, WALL, HERE_UNRESOLVED] = process.argv.slice(1);
const { tapCounts } = await import(pathToFileURL(`${TD}/helpers/node-report.mjs`).href);
const { propertyRunProblems, declaredPropertiesOf } = await import(pathToFileURL(`${TD}/helpers/property-run.mjs`).href);
const inGit = IN_GIT === "true";
const HEAVY_SKIP = "P-5.6 clean-controls is skipped without RT_S01_HEAVY=1";
const REGENERATION = "P-9.4 regeneration";
const MIN_SHARD_SEQUENCES = 400;
const read = (f) => { try { return fs.readFileSync(path.join(OUT, f), "utf8"); } catch { return null; } };
const fixture = JSON.parse(fs.readFileSync(path.join(TD, "fixtures", "d7-base-failures.json"), "utf8"));
const GEN2_COVER = ["pause: paused", "unpause: unpaused", "set_unattended true", "set_unattended false", "retry_wave_verification accepted", "refused: a record for a retired lane"];

// ---- TAP: the counts, the failing top-level tests with the file of each, the skipped tests
function relFile(loc) { const m = /review-tracker\/test\/(.+?)(?::\d+:\d+)?$/.exec(loc ?? ""); return m ? m[1] : null; }
function parseTap(text) {
  const lines = text.split("\n"), failing = [], skipped = [];
  for (let i = 0; i < lines.length; i++) {
    const bad = /^not ok \d+ - (.*)$/.exec(lines[i]);
    if (bad && !/ # (?:TODO|SKIP)\b/.test(bad[1])) { // a known-issue todo prints `not ok` but is not a failure
      const name = bad[1].replace(/ # (?:SKIP|TODO)\b.*$/, "");
      let loc = null, stackFile = null;
      for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]); j++) {
        const l = /^  location: '(.*)'$/.exec(lines[j]);
        if (l) loc = l[1];
        else { const f = /(\/[^\s:'"()]*?\.test\.mjs):\d+:\d+/.exec(lines[j]); if (f) stackFile ??= relFile(f[1]) ?? path.basename(f[1]); }
      }
      // a test registered through the todo-body preload reports that helper as its location: the test file is the first one in its stack
      const located = relFile(loc);
      const file = (located && !located.startsWith("helpers/") ? located : stackFile ?? located) ?? (/\.test\.mjs$/.test(name) ? relFile(name) ?? name : null);
      failing.push({ file: file ?? "(unknown file)", name });
    }
    const skip = /^\s*ok \d+ - (.*?) # SKIP\b.*$/.exec(lines[i]);
    if (skip) skipped.push(skip[1]);
  }
  const key = (x) => `${x.file}\t${x.name}`;
  failing.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return { counts: tapCounts(text), failing, skipped: skipped.sort() };
}
const allowedSkips = () => [HEAVY_SKIP, ...(inGit ? [] : [REGENERATION])].sort();

// ---- one receipt per run
const runs = fs.readFileSync(path.join(OUT, "inventory.ndjson"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const receipts = [];
for (const run of runs) {
  const r = { id: run.id, kind: run.kind, command: run.command, cwd: run.cwd, exit: null, pass: 0, fail: 0, skip: 0, failing: [], skipped: [], problems: [] };
  const bad = (msg) => r.problems.push(msg);
  const rc = read(`${run.id}.rc`);
  try { Object.assign(r, JSON.parse(read(`${run.id}.sec`) ?? "{}")); } catch { /* no timing recorded */ }
  r.exit = rc === null || !/^\d+$/.test(rc.trim()) ? null : Number(rc.trim());
  if (r.exit === null) bad("no exit code was recorded");
  const log = read(`${run.id}.log`);
  if (log === null || log.trim() === "") bad("the run printed nothing");
  const tapOf = (text) => {
    const t = parseTap(text ?? "");
    const c = t.counts;
    if ([c.pass, c.fail, c.skipped].some(Number.isNaN)) { bad("no TAP summary (# pass, # fail, # skipped)"); return t; }
    r.pass = c.pass; r.fail = c.fail; r.skip = c.skipped; r.failing = t.failing; r.skipped = t.skipped;
    if (t.failing.length !== c.fail) bad(`the TAP says ${c.fail} failed but lists ${t.failing.length} failing tests`);
    if (t.skipped.length !== c.skipped) bad(`the TAP says ${c.skipped} skipped but lists ${t.skipped.length}`);
    return t;
  };
  const sameSet = (got, want) => JSON.stringify(got.map((x) => [x.file, x.name])) === JSON.stringify(want.map((x) => [x.file, x.name]));
  if (run.kind === "shard" || run.kind === "node-tests") {
    const name = run.extra.shard;
    const shardLog = read(`logs/${run.id}/${name}.log`);
    if (shardLog === null) bad(`no shard log logs/${run.id}/${name}.log`);
    const last = (shardLog ?? "").split("\n").filter((l) => l.trim() !== "").at(-1) ?? "";
    const m = /^(?:\\n)?(\d+) passed, (\d+) failed$/.exec(last);
    if (!m) bad(`the shard's last line is not a summary: ${last.slice(0, 120)}`);
    else if (run.kind === "shard") { r.pass = Number(m[1]); r.fail = Number(m[2]); }
    if (!new RegExp(`^${name}\\s`, "m").test(log ?? "")) bad(`run-all printed no line for the ${name} shard`);
    if (run.kind === "shard") {
      if (r.fail !== 0) bad(`${r.fail} failed`);
      if (r.exit !== 0) bad(`exit ${r.exit}`);
      if (name === "impl-seq") {
        const inproc = /^in-process: (\d+) sequences/m.exec(shardLog ?? "");
        r.sequences = inproc ? Number(inproc[1]) : 0;
        if (r.sequences < MIN_SHARD_SEQUENCES) bad(`the shard reports ${r.sequences} in-process sequences, at least ${MIN_SHARD_SEQUENCES} are required`);
      }
    } else {
      const tap = read(`${run.id}.tap`);
      if (tap === null || tap.trim() === "") bad("the shard wrote no full TAP (RT_NODE_TAP)");
      tapOf(tap);
      if (m && Number(m[2]) !== r.fail) bad(`the shard line says ${m[2]} failed, its own TAP ${r.fail}`);
      const want = fixture.runs[run.cwd]?.failures;
      if (!want) bad(`the base fixture has no entry for the cwd ${run.cwd}`);
      else if (!sameSet(r.failing, want)) bad(`the failing tests differ from the base fixture's ${want.length} for ${run.cwd}: ${JSON.stringify(r.failing)}`);
      if (r.exit !== (r.failing.length ? 1 : 0)) bad(`exit ${r.exit} with ${r.failing.length} failing tests`);
      if (JSON.stringify(r.skipped) !== JSON.stringify(allowedSkips())) bad(`skipped tests ${JSON.stringify(r.skipped)}, only ${JSON.stringify(allowedSkips())} are allowed`);
    }
  } else if (run.kind === "node") {
    tapOf(log);
    const want = fixture.runs[run.cwd]?.failures;
    if (!want) bad(`the base fixture has no entry for the cwd ${run.cwd}`);
    else if (!sameSet(r.failing, want)) bad(`the failing tests differ from the base fixture's ${want.length}: ${JSON.stringify(r.failing)}`);
    if (r.exit !== (r.failing.length ? 1 : 0)) bad(`exit ${r.exit} with ${r.failing.length} failing tests`);
    if (JSON.stringify(r.skipped) !== JSON.stringify(allowedSkips())) bad(`skipped tests ${JSON.stringify(r.skipped)}, only ${JSON.stringify(allowedSkips())} are allowed`);
  } else if (run.kind === "property") {
    tapOf(log);
    if (r.fail !== 0) bad(`${r.fail} failed`);
    if (r.exit !== 0) bad(`exit ${r.exit}`);
    if (r.skipped.length) bad(`skipped tests ${JSON.stringify(r.skipped)}`);
    const seen = [...(log ?? "").matchAll(/^# S01-PBT-OBSERVED (\{.*\})$/gm)].map((x) => JSON.parse(x[1]));
    r.observed = seen;
    r.seed = run.extra.seed;
    // credited from the runProperty receipts and the named tests, never from the TAP pass count (`r.pass` includes the file's own wrapper test)
    // the declared properties come from the suite's own source, never from the receipts a run printed
    const declaredProperties = declaredPropertiesOf(fs.readFileSync(path.join(TD, run.extra.suite), "utf8"));
    const credit = propertyRunProblems({ log, suite: run.extra.suite, seed: run.extra.seed, declaredProperties });
    r.cases = credit.cases;
    r.receipts = credit.receipts;
    for (const p of credit.problems) bad(p);
    if (!seen.some((o) => o.suite === run.extra.suite)) bad(`the suite's own process never reported its seed (${run.extra.suite})`);
    for (const o of seen) { if (o.error) bad(`${o.suite} could not read its pinned environment: ${o.error}`); else if (o.seed !== run.extra.seed) bad(`${o.suite} ran at seed ${o.seed}, ${run.extra.seed} was requested`); }
  } else if (run.kind === "impl-seq") {
    const out = log ?? "";
    const summary = /^SUMMARY (\{.*\})$/m.exec(out), completed = /^COMPLETED (\{.*\})$/m.exec(out);
    if (!summary || !completed) bad("no SUMMARY or COMPLETED line");
    else {
      const s = JSON.parse(summary[1]), c = JSON.parse(completed[1]);
      r.sequences = s.sequences; r.pass = s.sequences - s.failed; r.fail = s.failed; r.mode = s.mode; r.seeds = c.seeds;
      if (s.mode !== "inproc") bad(`the backend was ${s.mode}, not inproc`);
      if (s.sequences !== run.extra.count) bad(`${s.sequences} sequences ran, ${run.extra.count} were requested`);
      if (s.failed !== 0) bad(`${s.failed} sequences failed`);
      const want = Array.from({ length: run.extra.count }, (_, i) => run.extra.from + i);
      if (JSON.stringify(c.seeds) !== JSON.stringify(want)) bad(`the completed seeds are ${JSON.stringify(c.seeds).slice(0, 80)}, not ${run.extra.from}..${run.extra.from + run.extra.count - 1}`);
    }
    const cover = (names) => [...out.matchAll(/^COVER +(\d+)  (.*)$/gm)].filter((x) => names.includes(x[2])).reduce((n, x) => n + Number(x[1]), 0);
    const gen2 = cover(GEN2_COVER);
    r.generator = gen2 > 0 ? 2 : 1;
    r.generator_cover = gen2;
    if (r.generator !== run.extra.gen) bad(`the sequences show generator ${r.generator}, ${run.extra.gen} was requested`);
    if (r.exit !== 0) bad(`exit ${r.exit}`);
  }
  if (!(r.pass >= 1)) bad(`${r.pass} passed, at least 1 is required`);
  if (r.kind !== "node-tests" && r.kind !== "node" && r.fail !== 0) bad(`${r.fail} failed`);
  r.ok = r.problems.length === 0;
  receipts.push(r);
  fs.writeFileSync(path.join(OUT, `${run.id}.receipt.json`), `${JSON.stringify(r, null, 1)}\n`);
}

// ---- the probe
const probeText = read("probe.log") ?? "";
const probeLines = probeText.split("\n");
const keys = probeLines.filter((l) => l.startsWith("KEY ")).map((l) => l.slice(4));
const probe = { finished: probeLines.includes("END"), bin: probeLines.filter((l) => l.startsWith("BINENTRY ")).map((l) => l.slice(9)).sort(), checked: probeLines.filter((l) => l.startsWith("CHECKED ")).map((l) => l.slice(8)), keys, resolved: probeLines.filter((l) => l.startsWith("RESOLVED ")).map((l) => l.slice(9)), problems: [] };
const EXCLUDED = /^(?:ANTHROPIC_|OPENAI_|TYPESAFE_|CODEX_|CLAUDE_|MUSE_|GROK_|AGY_|RT_PBT_)|_API_KEY$|_COMPANION_MODEL$|^(?:RT_TD|RT_TRACKER_ROOT|RT_ALLOW_TRACKER_ROOT|SEQ_INPROC|SEQ_REAL)$/;
const ALLOWED_KEYS = new Set(["__CF_USER_TEXT_ENCODING", "HOME", "PATH", "SEQ_PATHENV", "TMPDIR", "LANG", "REVIEW_TRACKER_JEV_FAKE", "RT_ORDINARY_DRIVER", "PWD", "OLDPWD", "SHLVL", "_"]);
if (!probe.finished) probe.problems.push("the probe child did not finish");
if (!keys.includes("SEQ_PATHENV") || !keys.includes("PATH")) probe.problems.push("the probe child sees no PATH or SEQ_PATHENV");
for (const k of keys) { if (EXCLUDED.test(k)) probe.problems.push(`excluded name in the probe child's environment: ${k}`); else if (!ALLOWED_KEYS.has(k)) probe.problems.push(`name outside the allowlist in the probe child's environment: ${k}`); }
if (probe.bin.length === 0) probe.problems.push("the probe child listed no entry of the private bin dir");
if (probe.resolved.length) probe.problems.push(`resolved in the probe child: ${probe.resolved.join(", ")}`);
const unresolvedHere = HERE_UNRESOLVED ? HERE_UNRESOLVED.split(",") : [];
if (unresolvedHere.length) probe.problems.push(`resolved in the driver: ${unresolvedHere.join(", ")}`);

// ---- KI-38: every `KI-38 hang` diagnostic of the run logs and TAP files (a retried hang is never silent)
const ki38Files = {};
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else if (/\.(?:log|tap)$/.test(e.name)) { const n = fs.readFileSync(f, "utf8").split("\n").filter((l) => /^\s*(?:#|ℹ)\s*KI-38 hang:/.test(l)).length; if (n) ki38Files[path.relative(OUT, f)] = n; } } };
walk(OUT);
const ki38Hangs = Object.values(ki38Files).reduce((a, b) => a + b, 0);

// ---- S01-OUT: every artifact directory an AC test of the node:test runs named (`S01-OUT <ac> <dir> <head> <state>` in the node-tests TAP files and the
// glob run's log). The directories live under this driver's private TMPDIR, which is removed when the driver exits, so what each one held is
// recorded here, while it still exists: that it is a fresh `s01-<ac>-xxxxxx` directory of the private TMPDIR, and its bundle.json (size, the files it
// lists and each file's size). clean-controls P-5.7 judges the producers from these entries and from the lines themselves.
const S01_OUT_SOURCES = ["node-tests-root.tap", "node-tests-testdir.tap", "node-test-glob-root.log"];
const privateTmp = (() => { try { return fs.realpathSync(process.env.TMPDIR ?? ""); } catch { return null; } })();
const sizeOf = (f) => { try { const st = fs.lstatSync(f); return st.isFile() ? st.size : 0; } catch { return 0; } };
const s01OutDirs = [];
for (const source of S01_OUT_SOURCES) {
  for (const line of (read(source) ?? "").split("\n")) {
    const m = /^\s*(?:#|ℹ)\s*S01-OUT (AC-[A-Za-z0-9._-]+) (\S+) (\S+) (clean|dirty|no-git)$/.exec(line);
    if (!m) continue;
    const [, ac, dir, head, state] = m;
    const e = { source, ac, dir, head, state, exists: false, fresh: false, bundle_bytes: 0, listed: [] };
    try { e.exists = fs.lstatSync(dir).isDirectory(); } catch { /* the directory is gone */ }
    e.fresh = e.exists && privateTmp !== null && path.dirname(dir) === privateTmp && new RegExp(`^s01-${ac.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-[A-Za-z0-9]{6}$`).test(path.basename(dir));
    if (e.exists) {
      e.bundle_bytes = sizeOf(path.join(dir, "bundle.json"));
      let bundle = null;
      try { bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8")); } catch { /* no readable bundle.json */ }
      e.listed = (Array.isArray(bundle?.files) ? bundle.files : []).map((f) => ({ file: f, bytes: typeof f === "string" && !path.isAbsolute(f) && !f.split("/").includes("..") ? sizeOf(path.join(dir, f)) : 0 }));
    }
    s01OutDirs.push(e);
  }
}

// ---- summary.json and bundle.json
const files = ["summary.json", "bundle.json", "probe.log", "inventory.ndjson", "pbt-observe.mjs"];
const perRun = {};
for (const r of receipts) {
  perRun[r.id] = [`${r.id}.log`, `${r.id}.rc`, `${r.id}.sec`, `${r.id}.receipt.json`];
  const run = runs.find((x) => x.id === r.id);
  if (run.kind === "shard" || run.kind === "node-tests") perRun[r.id].push(`logs/${r.id}/${run.extra.shard}.log`);
  if (run.kind === "node-tests") perRun[r.id].push(`${r.id}.tap`);
  files.push(...perRun[r.id]);
}
const summary = {
  out_dir: OUT, in_git: inGit,
  head: spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim() || "no-git",
  wall_seconds: Number(WALL),
  tools_checked: probe.checked, probe, ki38_hangs: ki38Hangs, ki38_hang_files: ki38Files, s01_out: s01OutDirs,
  runs: receipts.map(({ id, kind, command, cwd, start, seconds, exit, pass, fail, skip, failing, skipped, sequences, seed, cases, seeds, generator, observed, receipts: pbtReceipts, ok, problems }) => ({ id, kind, command, cwd, start, seconds, exit, pass, fail, skip, failing, skipped, ...(sequences === undefined ? {} : { sequences }), ...(seed === undefined ? {} : { seed, cases, observed, receipts: pbtReceipts }), ...(generator === undefined ? {} : { generator, seeds }), ok, problems })),
  ok: false, problems: [],
};
const write = () => {
  summary.ok = summary.problems.length === 0 && probe.problems.length === 0 && receipts.every((r) => r.ok);
  fs.writeFileSync(path.join(OUT, "summary.json"), `${JSON.stringify(summary, null, 1)}\n`);
};
write();
fs.writeFileSync(path.join(OUT, "bundle.json"), `${JSON.stringify({ files, runs: perRun }, null, 1)}\n`);
for (const f of files) {
  let size = 0;
  try { size = fs.statSync(path.join(OUT, f)).size; } catch {}
  if (size === 0) summary.problems.push(`bundle.json lists ${f}, which is missing or empty`);
}
write();
for (const r of receipts) for (const p of r.problems) console.log(`FAIL ${r.id}: ${p}`);
for (const p of [...probe.problems, ...summary.problems]) console.log(`FAIL ${p}`);
console.log(`S01-KI38-HANGS ${ki38Hangs}`);
console.log(`${summary.ok ? "PASS" : "FAIL"} ordinary suite: ${receipts.filter((r) => r.ok).length} of ${receipts.length} runs ok`);
process.exit(summary.ok ? 0 : 1);
JS
renv node --input-type=module -e "$summary_js" -- $OUT $TD $REPO $in_git $(printf %.1f $((EPOCHREALTIME - DRIVER_T0))) "${(j:,:)unresolved_here}"
exit $?
