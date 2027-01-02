import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, initGitRepo, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-labels-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const RECORDER = path.join(SCRIPTS, "guard-record.mjs");
const load = (name) => import(pathToFileURL(path.join(SCRIPTS, name)));
const { nextStatus, withdrawPass } = await load("guard-record.mjs");
const { takeDigests } = await load("guard-replay.mjs");
const { addResult } = await load("replay-results.mjs");

const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const DATE = "\\d{4}-\\d\\d-\\d\\d";
const NO_CONTROL = "- Negative controls:\n  - (not run: the rule already fails with the guard on)";
const COMPARE = /guard-replay\.mjs.*--run-replay/;
const read = (file) => fs.readFileSync(file, "utf8");

const stubBin = path.join(env.root, "stub-bin");
fs.mkdirSync(stubBin);
const stub = (name, body) => fs.writeFileSync(path.join(stubBin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
stub("sha256sum", `echo "${PINNED_JAR_SHA256}  $1"\n`);
stub("java", `if [ "$1" = "-version" ]; then echo 'openjdk version "21.0.1" 2023-10-17' >&2; exit 0; fi
echo started >> "$CHECKER_LOG"
violated() {
  printf '%s\\n' "Error: Invariant $1 is violated." "Error: The behavior up to this point is:" \\
    "State 1: <Initial predicate>" '/\\ left = 4' "" \\
    "State 2: <Spend line 17, col 1 to line 19, col 34 of module Budget>" "/\\\\ left = $2" "" \\
    "3 states generated, 2 distinct states found, 1 states left on queue." "Finished in 00s"
  exit 12
}
clean() {
  printf '%s\\n' "Model checking completed. No error has been found." \\
    "3 states generated, 2 distinct states found, 0 states left on queue." "Finished in 00s"
  exit 0
}
case " $* " in
  *" Witness.cfg "*)
    case "$WITNESS" in
      never) clean ;;
      hang) exec sleep 30 ;;
      *) violated NotWitness 0 ;;
    esac ;;
  *" Broken.cfg "*) violated NeverOverdrawn -2 ;;
esac
[ -n "$MOVE_FROM" ] && mv "$MOVE_FROM" "$MOVE_TO"
[ "$NORMAL" = violation ] && violated NeverOverdrawn -1
clean
`);
const stubJar = path.join(env.root, "tla2tools.jar");
fs.writeFileSync(stubJar, "not a real jar\n");
const checkerLog = path.join(env.root, "checker.log");

function run(args, extra) {
  const childEnv = cleanChildEnv({ PATH: `${stubBin}${path.delimiter}${process.env.PATH}`, TLA2TOOLS_JAR: stubJar, CHECKER_LOG: checkerLog, ...extra });
  for (const name of ["TLC_CMD", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW"]) delete childEnv[name];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: env.root, env: childEnv });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (exit) => resolve({ exit, output }));
  });
}

function recorderOf(specsDir, modelDir) {
  const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
  const known = path.join(specsDir, "demo.known-issues.md");
  const attempts = () => (fs.existsSync(entryDir) ? fs.readdirSync(entryDir).sort() : []);
  return {
    known,
    async record(binding, { violation = false, witness = "reached", args = [], extraEnv = {} } = {}) {
      fs.rmSync(checkerLog, { force: true });
      const before = attempts();
      const { exit, output } = await run([RECORDER, specsDir, "demo", "KI-1", modelDir, ...binding, ...args], {
        NORMAL: violation ? "violation" : "", WITNESS: witness, MOVE_FROM: "", ...extraEnv,
      });
      const added = attempts().filter((name) => !before.includes(name));
      assert.equal(added.length, 1, output);
      const result = JSON.parse(read(path.join(entryDir, added[0], "result.json")));
      return { exit, output, result, started: fs.existsSync(checkerLog) };
    },
    status: () => read(known).split("\n").find((line) => line.startsWith("| KI-1 |")).split("|").at(-2).trim(),
    setStatus: (status) => fs.writeFileSync(known, read(known).replace(/^(\| KI-1 \|[^|]*\|)[^|]*\|/m, `$1 ${status} |`)),
    section: () => /<!-- guard:KI-1:begin -->\n[^]*?<!-- guard:KI-1:end -->/.exec(read(path.join(specsDir, "demo.guards.md")))[0],
  };
}

let guards = 0;
function makeGuard() {
  const guard = createReplayGuard(path.join(env.root, `repo-${++guards}`));
  const { repo, specsDir, modelDir, conformanceDir } = guard;
  const recorder = recorderOf(specsDir, modelDir);
  const coverageFile = path.join(modelDir, "Coverage.json");
  const store = (result) => {
    const digests = takeDigests({ folder: conformanceDir, modelDir, repo: repo.dir, commit: repo.head() });
    return addResult(conformanceDir, { commit: repo.head(), repo: repo.dir, date: new Date().toISOString(), digests, ...result });
  };
  return {
    ...guard,
    ...recorder,
    record: (options) => recorder.record(["--commit", repo.head()], options),
    agree: () => store({ verdict: "agrees", reason: null, facts: { runs: 120, first_rejected: null } }),
    disagree: () => store({ verdict: "disagrees", reason: "the code took another step", facts: { runs: 1, first_rejected: { run: 1, line: 1 } } }),
    editModel: () => fs.appendFileSync(path.join(modelDir, "Budget.tla"), "\\* a note\n"),
    declareReplay(script) {
      const coverage = JSON.parse(read(coverageFile));
      coverage.replay = { argv: ["sh", "-c", script], reproduces_exit: 1 };
      fs.writeFileSync(coverageFile, JSON.stringify(coverage));
    },
  };
}

const line = (section, name) => section.split("\n").find((one) => one.startsWith(`- ${name}: `))?.slice(name.length + 4);

function assertConfirmed(guard, recorded) {
  assert.equal(recorded.exit, 1, recorded.output);
  assert.equal(guard.status(), `guard failed ${recorded.result.date}: demo-ki-1`);
  assert.equal(line(guard.section(), "Disposition"), "product defect; next: fix spec demo-ki-1 through /spec-flow");
}

function assertModelOnly(guard, recorded, why, next) {
  assert.equal(recorded.exit, 1, recorded.output);
  assert.equal(guard.status(), `guard failed (model only) ${recorded.result.date}: demo-ki-1`);
  const disposition = line(guard.section(), "Disposition");
  const parts = /^fails in the model, not confirmed \((.*)\); next: (.*)$/.exec(disposition);
  assert.ok(parts, disposition);
  assert.match(parts[1], why);
  assert.match(parts[2], next);
  assert.doesNotMatch(disposition, /product defect|fix spec/);
}

test("P-2.1 a pass reads guarded only when the model was compared with the code as it is", async () => {
  const guard = makeGuard();
  const plain = await guard.record();
  assert.equal(guard.status(), `guarded (model only) ${plain.result.date}`, plain.output);
  guard.agree();
  const compared = await guard.record();
  assert.equal(guard.status(), `guarded ${compared.result.date}`, compared.output);
  guard.editModel();
  const edited = await guard.record();
  assert.equal(edited.exit, 0, edited.output);
  assert.equal(guard.status(), `guarded (model only) ${edited.result.date}`);
});

test("P-2.2 the date of the last pass is read out of both forms of a pass", () => {
  const blocked = [{ outcome: "blocked", date: "2026-03-04" }];
  const stale = [{ outcome: "stale", date: "2026-03-04" }];
  for (const status of ["guarded (model only) 2026-01-02", "guarded 2026-01-02"]) {
    assert.equal(nextStatus(status, blocked, "fix"), "guard blocked 2026-03-04 (last pass 2026-01-02)");
    assert.equal(nextStatus(status, stale, "fix"), "guard stale 2026-03-04 (last pass 2026-01-02)");
  }
  assert.equal(nextStatus("guard blocked 2026-02-01 (last pass 2026-01-02)", stale, "fix"), "guard stale 2026-03-04 (last pass 2026-01-02)");
});

test("P-3.1 the section of a failure shows the scenario state beside the counterexample", async () => {
  for (const [witness, state] of [["reached", "reached"], ["never", "not reached"]]) {
    const guard = makeGuard();
    const recorded = await guard.record({ violation: true, witness });
    assert.equal(recorded.exit, 1, recorded.output);
    assert.equal(recorded.result.scenario.state, state);
    assert.equal(line(guard.section(), "Scenario"), state);
    assert.match(guard.section(), /State 2: \[Spend\] left = -1/);
    assert.doesNotMatch(guard.section(), /left = 0/);
  }
});

test("P-3.2 an attempt whose witness run hits the limit is failed with the scenario not established", async () => {
  const guard = makeGuard();
  const recorded = await guard.record({ violation: true, witness: "hang", extraEnv: { TLC_SCENARIO_LIMIT_SEC: "1" } });
  assert.equal(recorded.result.outcome, "failed", recorded.output);
  assert.equal(recorded.result.scenario.state, "not established");
  assert.match(recorded.result.scenario.why, /the limit of this run is 1 seconds/);
  assertModelOnly(guard, recorded, /scenario is not established/, /^record again/);
  assert.match(guard.section(), /State 2: \[Spend\] left = -1/);
});

test("P-3.3 a reached scenario with an agreeing replay, or a reproduced counterexample, is a product defect", async () => {
  const compared = makeGuard();
  compared.agree();
  assertConfirmed(compared, await compared.record({ violation: true }));

  const reproduced = makeGuard();
  reproduced.declareReplay("echo 'replay: reproduced'; exit 1");
  assertConfirmed(reproduced, await reproduced.record({ violation: true, witness: "never", args: ["--run-replay"] }));
});

test("P-3.4 a review never confirms a failure, and each unconfirmed one names its own reason and next step", async () => {
  const reviewed = makeGuard();
  fs.writeFileSync(path.join(reviewed.modelDir, "Review.md"), [
    "| Step | Action | Code | Verdict | Note |",
    "|---|---|---|---|---|",
    "| 1 | Spend | src/spend.mjs:3 | Real bug | |",
    "",
    "Not modeled: nothing",
    "Bounds: one account",
    "",
  ].join("\n"));
  assertModelOnly(reviewed, await reviewed.record({ violation: true }), /not compared with the code/, COMPARE);
  assert.match(reviewed.section(), /^- Review: 1 steps: 1 Real bug/m);

  const unreached = makeGuard();
  unreached.agree();
  assertModelOnly(unreached, await unreached.record({ violation: true, witness: "never" }), /scenario is not reached/, /^correct the model$/);

  const outdated = makeGuard();
  outdated.agree();
  outdated.editModel();
  assertModelOnly(outdated, await outdated.record({ violation: true }), /out of date.*the model changed/, COMPARE);

  const disagreeing = makeGuard();
  disagreeing.disagree();
  const blocked = await disagreeing.record({ violation: true });
  assert.equal(blocked.exit, 2, blocked.output);
  assert.match(blocked.result.reason, /disagrees with the code/);
  assert.equal(blocked.started, false);
});

test("P-3.4 a disagreement stored while the checker runs leaves the failure unconfirmed", async () => {
  const guard = makeGuard();
  const file = path.join(guard.conformanceDir, "results", `${guard.disagree()}.json`);
  const aside = path.join(env.root, "late-result.json");
  fs.renameSync(file, aside);
  const recorded = await guard.record({ violation: true, extraEnv: { MOVE_FROM: aside, MOVE_TO: file } });
  assertModelOnly(guard, recorded, /disagrees with the code/, COMPARE);
});

test("P-3.5 the section of a failure says why no negative control ran", async () => {
  const guard = makeGuard();
  await guard.record({ violation: true });
  assert.ok(guard.section().includes(NO_CONTROL), guard.section());
});

test("P-3.6 a replay that did not reproduce, or was inconclusive, confirms nothing and changes no reason", async () => {
  for (const [script, verdict] of [["echo 'replay: not reproduced'", "not reproduced"], ["exit 7", "inconclusive"]]) {
    const guard = makeGuard();
    guard.declareReplay(script);
    const recorded = await guard.record({ violation: true, args: ["--run-replay"] });
    assert.equal(recorded.result.replay.verdict, verdict, recorded.output);
    assertModelOnly(guard, recorded, /^model not compared with the code$/, COMPARE);
  }
});

test("P-3.7 a confirmed failure that a later replay contradicts reads blocked", async () => {
  const afterFailure = (fix, date = "2026-01-02") => new RegExp(`^guard blocked ${DATE} \\(last failure ${date}: ${fix}\\)$`);
  const confirmed = "guard failed 2026-01-02: demo-ki-1";
  const guard = makeGuard();
  const withdraw = () => assert.deepEqual(withdrawPass({ specsDir: guard.specsDir, slug: "demo", id: "KI-1", reason: "the replay disagreed" }), { problem: null });
  guard.declareReplay("echo 'replay: reproduced'; exit 1");
  assertConfirmed(guard, await guard.record({ violation: true, args: ["--run-replay"] }));

  for (const status of [confirmed, "guard failed (model only) 2026-01-02: demo-ki-1"]) {
    guard.setStatus(status);
    withdraw();
    assert.match(guard.status(), afterFailure("demo-ki-1"));
    assert.equal(line(guard.section(), "Current result"), "blocked");
  }
  const withdrawn = guard.status();
  withdraw();
  assert.equal(guard.status(), withdrawn);

  guard.setStatus(confirmed);
  const broken = path.join(guard.modelDir, "Broken.cfg");
  const config = read(broken);
  fs.rmSync(broken);
  assert.equal((await guard.record()).result.outcome, "blocked");
  assert.equal(guard.status(), confirmed);
  fs.writeFileSync(broken, config);

  const passed = await guard.record();
  assert.equal(guard.status(), `guarded (model only) ${passed.result.date}`);
  guard.disagree();
  guard.setStatus(confirmed);
  assert.equal((await guard.record()).result.outcome, "blocked");
  assert.match(guard.status(), afterFailure("demo-ki-1"));
  guard.agree();
  const agreed = await guard.record({ violation: true });
  assertConfirmed(guard, agreed);
  assert.equal(agreed.result.replay, undefined);
  guard.disagree();
  withdraw();
  assert.match(guard.status(), afterFailure("demo-ki-1", agreed.result.date));
  assert.equal(line(guard.section(), "Current result"), "blocked");
  guard.agree();
  const recovered = await guard.record();
  assert.equal(guard.status(), `guarded ${recovered.result.date}`, recovered.output);

  const bare = path.join(env.root, "withdrawn-specs");
  fs.mkdirSync(bare);
  const known = path.join(bare, "demo.known-issues.md");
  fs.writeFileSync(known, "| KI-1 | An account can be overdrawn | guard failed 2026-01-02: demo-fix |\n");
  assert.deepEqual(withdrawPass({ specsDir: bare, slug: "demo", id: "KI-1", reason: "the replay disagreed" }), { problem: null });
  assert.match(read(known).split("|").at(-2).trim(), afterFailure("demo-fix"));
});

test("P-4.7 a recording blocked on a squash-merged checkout names the --commit form that binds it", async () => {
  const gone = (repo) => repo.git("commit-tree", "HEAD^{tree}", "-m", "The branch that was squashed");
  const tracker = (run) => {
    const file = path.join(env.root, `tracker-${++guards}.json`);
    fs.writeFileSync(file, JSON.stringify({ slug: "demo", status: "closed", outcome: "complete", ...run }));
    return file;
  };
  const inRepo = makeGuard();
  const recorder = recorderOf(inRepo.specsDir, inRepo.modelDir);
  const blocked = await recorder.record([tracker({ repo: inRepo.repo.dir, final_head: gone(inRepo.repo) })]);
  assert.equal(blocked.result.outcome, "blocked", blocked.output);
  assert.ok(blocked.result.reason.endsWith(`record it with --commit ${inRepo.repo.head()}`), blocked.result.reason);

  const members = path.join(env.root, "members");
  const holding = createReplayGuard(path.join(members, "app"));
  const other = initGitRepo(path.join(members, "other"));
  fs.rmSync(path.join(holding.modelDir, "Coverage.json"));
  const held = recorderOf(holding.specsDir, holding.modelDir);
  const twoMembers = tracker({
    repos: { app: { path: holding.repo.dir }, other: { path: other.dir } },
    final_heads: { app: gone(holding.repo), other: other.head() },
  });
  for (const hasWorkspace of [false, true]) {
    if (hasWorkspace) fs.writeFileSync(path.join(members, ".spec-workspace.json"), JSON.stringify({ id: "demo" }));
    const hinted = await held.record([twoMembers]);
    assert.equal(hinted.result.outcome, "blocked", hinted.output);
    assert.ok(hinted.result.reason.endsWith(`record it with --commit ${holding.repo.head()}`), hinted.result.reason);
  }

  const root = path.join(env.root, "workspace");
  const app = createReplayGuard(path.join(root, "app"));
  fs.renameSync(path.join(app.repo.dir, ".claude"), path.join(root, ".claude"));
  const specsDir = path.join(root, ".claude", "specs");
  const modelDir = path.join(specsDir, "demo.guards", "KI-1");
  fs.rmSync(path.join(modelDir, "Coverage.json"));
  const workspace = recorderOf(specsDir, modelDir);
  const head = app.repo.head();
  const final = gone(app.repo);
  const form = `--commit app=${head}`;
  const unnamed = await workspace.record([tracker({ repo: app.repo.dir, final_head: final })]);
  assert.equal(unnamed.result.outcome, "blocked", unnamed.output);
  assert.ok(unnamed.result.reason.endsWith(`the build head ${final}`), unnamed.result.reason);
  fs.writeFileSync(path.join(root, ".spec-workspace.json"), JSON.stringify({ id: "demo" }));
  for (const build of [{ repos: { app: { path: app.repo.dir } }, final_heads: { app: final } }, { repo: app.repo.dir, final_head: final }]) {
    const refused = await workspace.record([tracker(build)]);
    assert.equal(refused.result.outcome, "blocked", refused.output);
    assert.ok(refused.result.reason.endsWith(`record it with ${form}`), refused.result.reason);
  }
  const bound = await workspace.record(form.split(" "));
  assert.equal(bound.result.outcome, "pass", bound.output);
});

test("P-8.1 the reason with six missing control files is stored whole", async () => {
  const guard = makeGuard();
  const rules = ["One", "Two", "Three", "Four", "Five", "Six"].map((n) => `NeverOverdrawnInCase${n}`);
  const write = (name, change) => fs.writeFileSync(path.join(guard.modelDir, name), change(read(path.join(guard.modelDir, name))));
  write("Rules.tla", (text) => text.replace("NeverOverdrawn == ~Overdrawn", rules.map((rule) => `${rule} == ~Overdrawn`).join("\n")));
  for (const name of ["Normal.cfg", "Broken.cfg"]) write(name, (text) => text.replace("INVARIANT NeverOverdrawn", `INVARIANTS ${rules.join(" ")}`));
  write("Property.md", (text) => text.replace("Rules: NeverOverdrawn", `Rules: ${rules.join(", ")}`));
  const recorded = await guard.record();
  assert.equal(recorded.result.outcome, "blocked", recorded.output);
  assert.ok(recorded.result.reason.length > 200, recorded.result.reason);
  for (const rule of rules) assert.ok(recorded.result.reason.includes(`Broken.${rule}.cfg`), recorded.result.reason);
});

test("P-9.1 no section names an implementation verifier, whatever the result", async () => {
  const guard = makeGuard();
  const sectionAfter = async (outcome, options) => {
    const recorded = await guard.record(options);
    assert.equal(recorded.result.outcome, outcome, recorded.output);
    assert.doesNotMatch(guard.section(), /implementation verifier/);
  };
  await sectionAfter("pass");
  await sectionAfter("failed", { violation: true });
  const broken = path.join(guard.modelDir, "Broken.cfg");
  const config = read(broken);
  fs.rmSync(broken);
  await sectionAfter("blocked");
  fs.writeFileSync(broken, config);
  fs.writeFileSync(path.join(guard.repo.dir, "src/spend.mjs"), "export function spend() {\n  return false;\n}\n");
  guard.repo.git("commit", "-qm", "Change the covered code", "--", "src/spend.mjs");
  await sectionAfter("stale");
});
