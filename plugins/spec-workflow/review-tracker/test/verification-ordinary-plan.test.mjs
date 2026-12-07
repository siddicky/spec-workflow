// Ordinary plans are unchanged by lifecycle-aware verification (plan step 4, AC-3; the parent plan's step 11, AC-17).
// Each pinned body is one function registered twice, once with this plan's id (P-3.n) and once with the parent's (P-17.n).
//
// P-3.1's reference report, fixtures/ordinary-plan-report.main.md, was written by the tracker at commit 448df88 (the parent
// build's base), run from a detached worktree with the same scenario as `ordinaryScenario` below (same plan, repo and
// executor, and the same frozen clock FROZEN_AT; a scratch script imported that commit's server/review-tracker.mjs and
// test/helpers/realign.mjs), then put through `normalizeReport`. The code under test never writes the fixture.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, git, makeRepo, writePlan, claimsOf, runtimeFor, execRules, installFakeDocker, createNewRulesBuild, drivers, refused,
} from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-ordinary-plan-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const dock = installFakeDocker(root, {});
const call = (name, args) => tools[name].run(args);
const verificationRows = (preflight) => preflight.environment.filter((e) => e.kind === "verification");
const execsOf = (calls) => calls.filter((c) => c.sub === "exec");
const reportOf = (run) => fs.readFileSync(path.join(path.dirname(run.state_file), "report.md"), "utf8");
const FIXTURE = path.join(HERE, "fixtures", "ordinary-plan-report.main.md");
const QUALIFIED = "- Preflight verification: qualified";
// The clock P-3.1 runs under, in both the reference run and this one: `Date` is frozen at a fixed past instant, so every
// duration in "## Time waiting" is 0.0 and its longest-waits table (sorted by minutes, then ready time) is in event order.
// File mtimes stay real time, later than the frozen clock, so no output file cuts a worker span short: the
// executor_finished / attester_finished / merge_finished ready rows that a real clock produces drop out on both sides.
// The instant must stay in the past: a future one would put every output's mtime before its assignment (a stale output).
const FROZEN_AT = Date.parse("2026-01-01T00:00:00.000Z");

function runShell(command, env = {}) {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 180000, env: { ...process.env, ...env } });
  assert.equal(ran.status, 0, `${command}\n${ran.stdout}\n${ran.stderr}`);
}

// ---- the ordinary scenario (P-3.1), the same one the fixture was generated from

// Two Verification commands that exit 0 on the base and on every merged head, on the host and (through the fake docker) in
// the container.
const ORDINARY_VERIFICATION = ["test -f README.md", "git --version"];

// The report with everything that changes from run to run replaced by a fixed placeholder: the temp paths (longest first),
// evidence ids, the run id (and its 8-hex form in branch and directory names), timestamps and commit shas. Nothing else is
// masked: "## Time waiting" is compared in full, which the frozen clock (FROZEN_AT) makes possible.
function normalizeReport(text, { dir, runId }) {
  let out = text;
  const paths = [...new Set([dir, fs.realpathSync(dir), path.dirname(dir)])].sort((a, b) => b.length - a.length);
  for (const p of paths) out = out.split(p).join("<root>");
  out = out.replace(/\bE-[0-9a-f]+\b/g, "E-<evidence>");
  if (runId) {
    out = out.split(runId).join("<run>");
    const short = /^i-([0-9a-f]{8})/.exec(runId)?.[1] ?? runId.replace(/^i-/, "").slice(0, 8);
    out = out.split(short).join("<run8>");
  }
  out = out.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, "<time>");
  out = out.replace(/\b[0-9a-f]{40}\b/g, "<sha>");
  return out;
}

// The impl_status.next_actions loop of the incident test, for a build whose every merge passes: each call it names is made.
async function driveByNext(run, executors) {
  const dir = path.dirname(run.state_file);
  for (let step = 0; step < 60; step++) {
    const status = await call("impl_status", { run_id: run.run_id });
    assert.ok(status.next_actions.length, `no next action: ${JSON.stringify(status.next)}`);
    const { tool, args } = status.next_actions[0];
    switch (tool) {
      case "assign_lane_iteration": {
        const lane = await call(tool, args);
        runShell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executors[args.task_id] });
        break;
      }
      case "assign_lane_attest": {
        const attest = await call(tool, args);
        const task = read(run.state_file).lanes.find((l) => l.id === args.lane_id).task_id;
        write(attest.output_file, `ATTEST ${task}: FIXED — checked the diff and ran it\n`);
        break;
      }
      case "assign_wave_merge": runShell((await call(tool, args)).command); break;
      case "record_wave_merge": {
        const recorded = await call(tool, args);
        assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
        break;
      }
      case "open_wave_gate": {
        const gate = await call(tool, args);
        for (const lane of gate.gate_lanes ?? []) {
          const prompt = path.join(dir, `gate-${gate.cycle}-${lane.lane}.md`);
          write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
          const out = path.join(dir, `gate-${gate.cycle}-${lane.lane}.out`);
          const canned = path.join(dir, `gate-${gate.cycle}-${lane.lane}.canned`);
          write(canned, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP\n"}`);
          const assigned = await call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt, command: `cat ${JSON.stringify(canned)} > ${JSON.stringify(out)}`, output_file: out });
          runShell(assigned.command);
          await call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
        }
        break;
      }
      case "close_impl_run":
        assert.equal(args.outcome, "complete", JSON.stringify(status.next));
        return call(tool, { ...args, reason: "fixture" });
      default:
        await call(tool, args);
    }
  }
  assert.fail("the run did not close within 60 calls");
}

// A one-step ordinary plan with the two Verification commands, created with only what createNewRulesBuild passes, built by
// impl_status.next and closed. -> {dir, run, closed, report}
async function ordinaryScenario(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const plan_opts = { steps: 1, verification: ORDINARY_VERIFICATION };
  const repo = makeRepo(dir, "ordinary", { stateDir });
  const plan = writePlan(dir, "ordinary", plan_opts);
  dock.setControl({ exec: execRules(claimsOf(plan_opts)) });
  const run = await createNewRulesBuild(tools, dir, { repo, plan, plan_opts });
  const closed = await driveByNext(run, { "T-1": "mkdir -p src && echo 1 > src/f1.txt" });
  return { dir, repo, run, closed, report: reportOf(run) };
}

async function ordinaryPlanUnchanged(t, label) {
  t.mock.timers.enable({ apis: ["Date"], now: FROZEN_AT });
  const { dir, run, closed, report } = await ordinaryScenario(path.join(root, label));
  for (const row of verificationRows(run.preflight)) assert.equal(row.disposition, "ready", JSON.stringify(row));
  assert.deepEqual(verificationRows(run.preflight).map((r) => r.item).sort(), [...ORDINARY_VERIFICATION].sort());
  assert.equal(run.preflight.ready, true);
  assert.equal(closed.outcome, "complete", JSON.stringify(closed));
  const produced = normalizeReport(report, { dir, runId: run.run_id }).split("\n");
  const reference = fs.readFileSync(FIXTURE, "utf8").split("\n");
  assert.equal(produced.filter((l) => l === QUALIFIED).length, 1, `the report has one qualified line:\n${produced.join("\n")}`);
  assert.deepEqual(produced.filter((l) => l !== QUALIFIED), reference, "the report differs from the 448df88 report by more than the qualified line");
  assert.equal(produced.length, reference.length + 1);
}

// ---- P-3.2: the forms an existing plan uses are all active

const ORDINARY_FORMS = [
  "node --test test/*.test.mjs",
  "/opt/tools/bin/lint src",
  "./vendor/bin/pest",
  "./node_modules/.bin/eslint src",
  "git show HEAD:docs/plan-format.md",
  "\"tools/missing-check\" src",
  "$TOOLS/bin/check src",
  "node --test test/$SUITE.test.mjs",
  "~/bin/check src",
  "./tools/*/check",
  "node -e \"require('./lib/a.js')\"",
  "curl http://localhost:3000/health",
  "cd sub && ./run.sh",
  "npx tsc -p . --outDir build/generated",
  "node scripts/gen.mjs --out=build/gen.json",
  "cp src/a.json build/out/a.json",
];
const ESLINT_SETUP = "mkdir -p node_modules/.bin && printf '#!/bin/sh\\nexit 0\\n' > node_modules/.bin/eslint && chmod +x node_modules/.bin/eslint";

async function ordinaryFormsActive(label) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir, { recursive: true });
  const repo = makeRepo(dir, "forms", {
    stateDir,
    recipeOverrides: { setup_cmds: [ESLINT_SETUP] },
    files: { ".gitignore": "vendor/\nnode_modules/\n", "docs/plan-format.md": "# plan format\n", "src/a.json": "{}\n", "lib/a.js": "module.exports = 1;\n" },
  });
  // gitignored and present in the checkout, never committed
  write(path.join(repo, "vendor", "bin", "pest"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(repo, "vendor", "bin", "pest"), 0o755);
  assert.equal(git(repo, "status", "--porcelain"), "", "the checkout is clean");
  assert.ok(!fs.existsSync(path.join(repo, "node_modules")), "eslint is absent from the clean checkout");
  for (const p of ["build/generated", "build/gen.json", "build/out/a.json"]) assert.ok(!fs.existsSync(path.join(repo, p)), `${p} is absent`);
  const plan_opts = { steps: 2, verification: ORDINARY_FORMS };
  const run = await createNewRulesBuild(tools, dir, { repo, plan: writePlan(dir, "forms", plan_opts), plan_opts });
  assert.equal(run.preflight.ready, true);
  const rows = verificationRows(run.preflight);
  assert.deepEqual(rows.map((r) => r.item).sort(), [...ORDINARY_FORMS].sort());
  for (const row of rows) {
    assert.equal(row.disposition, "ready", JSON.stringify(row));
    assert.equal(row.ok, true);
  }
  const obligations = (await call("impl_status", { run_id: run.run_id })).verification_obligations;
  assert.deepEqual(obligations.map((o) => o.cmd).sort(), [...ORDINARY_FORMS].sort());
  for (const o of obligations) {
    assert.equal(o.state, "active", JSON.stringify(o));
    assert.deepEqual(o.waiting_on ?? [], []);
  }
  assert.ok(run.run_id, "the build is created");
  assert.ok(fs.existsSync(run.state_file));
}

// ---- P-3.3: a manual procedure or an operator reason makes the item ready without a probe, not complete

// A one-step build whose one Verification command is covered by a manual procedure ("manual"), an operator reason
// ("reason") or nothing ("none", the control: its command keeps its runtime check). Probing is left at its default.
// `execs` is every exec the build's preflight and creation made: the preflight's own fake docker and the one on PATH.
async function coveredBuild(dir, name, cover, verification) {
  const claim = commandClaim(verification[0]);
  const plan_opts = { steps: 1, verification };
  const claims = claimsOf(plan_opts);
  const repo = makeRepo(dir, name, { stateDir });
  const runtime = runtimeFor(claims, cover === "manual" ? { manual: [claim] } : cover === "reason" ? { skip: [claim] } : {});
  const unprovable = cover === "reason" ? { [claim]: "the operator checks this by hand on a phone" } : undefined;
  dock.setControl({ exec: execRules(cover === "none" ? claims : claims.filter((c) => c !== claim)) });
  const before = dock.calls().length;
  const run = await createNewRulesBuild(tools, dir, { repo, plan: writePlan(dir, name, plan_opts), plan_opts, runtime, unprovable });
  const execs = [...execsOf(run.preflight.dockerCalls), ...execsOf(dock.calls().slice(before))];
  return { repo, run, claim, execs };
}

async function landWave(run, { recordMerge = true } = {}) {
  const d = drivers(tools);
  await d.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await d.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await d.attest(run, lane.lane_id, "T-1");
  if (recordMerge) await d.merge(run);
  return d;
}

async function coveredItemsReady(label) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir, { recursive: true });

  // the control: the same kind of plan with the command uncovered is probed once at preflight, so zero execs below means the
  // covered command was not probed, not that probing was off
  const control = await coveredBuild(dir, "control", "none", ["test -f README.md"]);
  assert.equal(verificationRows(control.run.preflight).find((r) => r.item === "test -f README.md").disposition, "ready");
  assert.deepEqual(control.execs.map((c) => c.argv), [["echo", `${control.claim}: ok`]], "the uncovered command is probed once");

  // a manual procedure covers the passing command: ready, no probe, created, and complete still needs the manual receipt
  const manual = await coveredBuild(dir, "manual", "manual", ["test -f README.md"]);
  const manualRow = verificationRows(manual.run.preflight).find((r) => r.item === "test -f README.md");
  assert.equal(manualRow.disposition, "ready", JSON.stringify(manualRow));
  assert.equal(manualRow.detail, "ready: manual procedure");
  assert.equal(manual.run.preflight.ready, true);
  assert.deepEqual(manual.execs, [], "nothing is probed: the plan's one command is covered");
  assert.ok(manual.run.run_id, "creation succeeds");
  const d1 = await landWave(manual.run, { recordMerge: false });
  await d1.assignMerge(manual.run);
  // the host check passes, but the merge is not recorded without the manual receipt, and the run cannot close complete
  const mergeRefusal = await refused(call("record_wave_merge", { run_id: manual.run.run_id }));
  assert.match(mergeRefusal, /OrbStack evidence required/);
  assert.ok(mergeRefusal.includes(manual.claim), mergeRefusal);
  const manualObligation = (await call("impl_status", { run_id: manual.run.run_id })).verification_obligations.find((o) => o.claim === manual.claim);
  assert.equal(manualObligation.disposition, "pending", JSON.stringify(manualObligation));
  await refused(call("close_impl_run", { run_id: manual.run.run_id, outcome: "complete", reason: "fixture" }));

  // an operator reason covers the command: ready, no probe, created, and complete still needs the host pass
  const reason = await coveredBuild(dir, "reason", "reason", ["test -f docs/never.md"]);
  const reasonRow = verificationRows(reason.run.preflight).find((r) => r.item === "test -f docs/never.md");
  assert.equal(reasonRow.disposition, "ready", JSON.stringify(reasonRow));
  assert.equal(reasonRow.detail, "ready: operator reason");
  assert.equal(reason.run.preflight.ready, true);
  assert.deepEqual(reason.execs, [], "nothing is probed: the plan's one command is covered");
  assert.ok(reason.run.run_id, "creation succeeds");
  const d2 = await landWave(reason.run, { recordMerge: false });
  await d2.assignMerge(reason.run);
  const merged = await call("record_wave_merge", { run_id: reason.run.run_id });
  assert.equal(merged.all_checks_passed, false, "the host check fails on the merged head");
  const hostRow = read(reason.run.state_file).waves.at(-1).merge.verification.find((c) => c.cmd === "test -f docs/never.md");
  assert.ok(hostRow && hostRow.exit !== 0, JSON.stringify(hostRow));
  d2.gateOpen(reason.run);
  const reasonObligation = (await call("impl_status", { run_id: reason.run.run_id })).verification_obligations.find((o) => o.claim === reason.claim);
  assert.equal(reasonObligation.disposition, "pending", JSON.stringify(reasonObligation));
  assert.match(reasonObligation.reason, /host check failed/);
  await refused(call("close_impl_run", { run_id: reason.run.run_id, outcome: "complete", reason: "fixture" }));

  // a manually covered bullet whose program is missing and that no step produces stays blocked
  const missing = "./tools/missing.sh";
  const missingClaim = commandClaim(missing);
  const plan_opts = { steps: 1, verification: [missing] };
  const repo = makeRepo(dir, "missing", { stateDir });
  const result = await call("preflight_impl_run", {
    plan_path: writePlan(dir, "missing", plan_opts), repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null },
    runtime: runtimeFor(claimsOf(plan_opts), { manual: [missingClaim] }),
  });
  const row = verificationRows(result).find((r) => r.item === missing);
  assert.equal(row.disposition, "blocked", JSON.stringify(row));
  assert.equal(row.ok, false);
  assert.match(row.detail, /no declared producer for tools\/missing\.sh/);
  assert.notEqual(result.ready, true);
}

// ---- P-3.4: the pin gate refuses a pin on a describe() suite

function pinGate(pins, file) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [path.join(HERE, "helpers", "require-pins.mjs"), "--pins", pins, file], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
}

function pinGatePrerequisite(label) {
  const dir = path.join(root, label);
  const suite = path.join(dir, "suite.test.mjs");
  write(suite, `import { test, describe } from "node:test";\ndescribe("P-9.9 a suite named with the pin", () => {\n  test.skip("a skipped test inside it", () => {});\n});\ntest("an unrelated passing test", () => {});\n`);
  const onSuite = pinGate("P-9.9", suite);
  assert.equal(onSuite.status, 1, `${onSuite.stdout}\n${onSuite.stderr}`);
  assert.match(`${onSuite.stdout}${onSuite.stderr}`, /pin P-9\.9 names a describe\(\) suite, not a test/);

  const passing = path.join(dir, "passing.test.mjs");
  write(passing, `import { test } from "node:test";\ntest("P-9.9 a passing top-level test", () => {});\n`);
  const onTest = pinGate("P-9.9", passing);
  assert.equal(onTest.status, 0, `${onTest.stdout}\n${onTest.stderr}`);
}

test("P-3.1 an ordinary plan with two passing Verification commands preflights ready, creates with no new parameter, closes complete, and its report differs from 448df88's only by the qualified line", (t) => ordinaryPlanUnchanged(t, "p31"));
test("P-17.1 an ordinary plan with two passing Verification commands preflights ready, creates with no new parameter, closes complete, and its report differs from 448df88's only by the qualified line", (t) => ordinaryPlanUnchanged(t, "p171"));
test("P-3.2 every ordinary Verification form passing on base is active, preflight is ready and the build is created", () => ordinaryFormsActive("p32"));
test("P-17.2 every ordinary Verification form passing on base is active, preflight is ready and the build is created", () => ordinaryFormsActive("p172"));
test("P-3.3 a manual procedure or an operator reason makes its item ready with no probe and creation succeeds, completion still needs the receipt or the host pass, and an unproduced missing program stays blocked", () => coveredItemsReady("p33"));
test("P-17.3 a manual procedure or an operator reason makes its item ready with no probe and creation succeeds, completion still needs the receipt or the host pass, and an unproduced missing program stays blocked", () => coveredItemsReady("p173"));
test("P-3.4 the pin gate refuses a pin naming a describe() suite with a skipped test and accepts it on a passing test", () => pinGatePrerequisite("p34"));
test("P-17.4 the pin gate refuses a pin naming a describe() suite with a skipped test and accepts it on a passing test", () => pinGatePrerequisite("p174"));
