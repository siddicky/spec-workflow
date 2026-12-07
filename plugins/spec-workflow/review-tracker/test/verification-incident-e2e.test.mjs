// The incident end to end (parent plan step 11, AC-1), every call taken from impl_status.next_actions.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, makeRepo, checkFor, execRules, installFakeDocker, receiptsOf, createNewRulesBuild } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-incident-e2e-");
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

const TYPECHECK = "npm run typecheck";
const SCRIPT = "bash scripts/x/check.sh";
const SCRIPT_PATH = "scripts/x/check.sh";
const TYPECHECK_CLAIM = commandClaim(TYPECHECK);
const SCRIPT_CLAIM = commandClaim(SCRIPT);
const RED_TSC = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\nFound 1 error.\n";
const DEPENDENCY_FILES = { "package.json": "{\"name\":\"fixture\",\"version\":\"1.0.0\"}\n", "package-lock.json": "{\"name\":\"fixture\",\"lockfileVersion\":3}\n" };

// Each launch records the git HEAD it ran at and its arguments, so a test can tell `npm run typecheck` (not some other npm call) ran on the merged head.
const NPM_LAUNCHES = path.join(root, "npm-red", "launches.log");
const npmLaunches = () => (fs.existsSync(NPM_LAUNCHES) ? fs.readFileSync(NPM_LAUNCHES, "utf8").split("\n").filter(Boolean) : []);

function installRedNpm() {
  const dir = path.join(root, "npm-red");
  write(path.join(dir, "npm"), `#!/bin/sh\nprintf '%s %s\\n' "$(git rev-parse HEAD 2>/dev/null || echo no-git)" "$*" >> '${NPM_LAUNCHES}'\nprintf '%s' '${RED_TSC}'\nexit 2\n`);
  fs.chmodSync(path.join(dir, "npm"), 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
}
installRedNpm();

function checkScript(name) {
  const dir = path.join(root, `script-${name}`);
  const log = path.join(dir, "runs.log");
  const template = path.join(dir, "check.sh");
  write(template, `#!/bin/sh\necho run >> '${log}'\nif grep -qxF '${SCRIPT_PATH}' "$SPEC_RALPH_CHANGED_FILES"; then echo check ok; exit 0; fi\necho "check: ${SCRIPT_PATH} is not among the changed files"\nexit 1\n`);
  return { template, runs: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0) };
}

function incidentPlan(name, steps) {
  const body = steps.map((st, i) => `### Step ${i + 1}. ${st.title}\nDepends on: ${st.depends ?? "none"}\nFiles: ${st.files.map((f) => `\`${f}\``).join(", ")}\n`).join("\n");
  const rows = steps.map((st, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] \`test -f ${st.files[0]}\` |`).join("\n");
  const file = path.join(root, `${name}.plan.md`);
  write(file, `# incident fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n${body}\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows}\n\n## Verification\n\n- \`${TYPECHECK}\`\n- \`${SCRIPT}\`\n`);
  return file;
}

async function createIncidentBuild(name, steps, files = {}) {
  const repo = makeRepo(root, name, { stateDir, files });
  const plan = incidentPlan(name, steps);
  const claims = [...steps.map((_, i) => `AC-${i + 1}`), TYPECHECK_CLAIM, SCRIPT_CLAIM];
  const run = await createNewRulesBuild(tools, root, {
    repo, plan, runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) },
    params: { preflight_verification: true }, probes: { [TYPECHECK_CLAIM]: { exit: 2, output: RED_TSC } },
  });
  const row = (item) => run.preflight.environment.find((e) => e.kind === "verification" && e.item === item);
  assert.equal(row(TYPECHECK).disposition, "baseline-captured", JSON.stringify(run.preflight));
  assert.equal(row(SCRIPT).disposition, "deferred");
  assert.deepEqual(row(SCRIPT).waiting_on, ["T-1"]);
  dock.setControl({ exec: [{ when: `web echo ${TYPECHECK_CLAIM}: ok`, status: 2, stdout: RED_TSC }, ...execRules(claims.filter((c) => c !== TYPECHECK_CLAIM))] });
  return { repo, run };
}

function runShell(command, env = {}) {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 180000, env: { ...process.env, ...env } });
  assert.equal(ran.status, 0, `${command}\n${ran.stdout}\n${ran.stderr}`);
}

const call = (name, args) => tools[name].run(args);

async function runGateLanes(run, gate) {
  const dir = path.dirname(run.state_file);
  for (const lane of gate.gate_lanes ?? []) {
    const prompt = path.join(dir, `gate-${gate.cycle}-${lane.lane}.md`);
    write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const out = path.join(dir, `gate-${gate.cycle}-${lane.lane}.out`);
    const reviewFile = path.join(dir, `gate-${gate.cycle}-${lane.lane}.canned`);
    write(reviewFile, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP\n"}`);
    const assigned = await call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt, command: `cat ${JSON.stringify(reviewFile)} > ${JSON.stringify(out)}`, output_file: out });
    runShell(assigned.command);
    await call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
  }
}

async function driveByNext(run, executors, { onMerged = async () => {} } = {}) {
  const calls = [];
  const manifests = [];
  for (let step = 0; step < 60; step++) {
    const status = await call("impl_status", { run_id: run.run_id });
    assert.ok(status.next_actions.length, `no next action: ${JSON.stringify(status.next)}`);
    const { tool, args } = status.next_actions[0];
    calls.push(tool);
    switch (tool) {
      case "route_wave":
        assert.ok(Array.isArray(args.candidates) && args.candidates.length, `route_wave with nothing to route: ${JSON.stringify(status.next)}`);
        await call(tool, args);
        break;
      case "assign_lane_iteration": {
        assert.ok(Object.hasOwn(executors, args.task_id), `a task outside the plan was routed: ${args.task_id}`);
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
      case "assign_wave_merge": {
        const merge = await call(tool, args);
        manifests.push(read(merge.manifest_file));
        runShell(merge.command);
        break;
      }
      case "record_wave_merge": {
        const recorded = await call(tool, args);
        assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
        await onMerged(read(run.state_file).waves.at(-1));
        break;
      }
      case "open_wave_gate":
        await runGateLanes(run, await call(tool, args));
        break;
      case "record_lane_iteration":
      case "record_lane_attest":
      case "record_wave_gate":
        await call(tool, args);
        break;
      case "close_impl_run": {
        assert.equal(args.outcome, "complete", JSON.stringify(status.next));
        const closed = await call(tool, { ...args, reason: "fixture" });
        return { calls, manifests, closed };
      }
      default:
        assert.fail(`impl_status named ${tool}, outside the incident's happy path: ${JSON.stringify(status.next)}`);
    }
  }
  assert.fail(`the run did not close within 60 calls: ${calls.join(", ")}`);
}

const writeFile = (n) => `mkdir -p src && echo ${n} > src/f${n}.txt`;
const landScript = (fx) => `${writeFile(1)} && mkdir -p scripts/x && cp '${fx.template}' ${SCRIPT_PATH} && chmod +x ${SCRIPT_PATH}`;
const reportOf = (run) => fs.readFileSync(path.join(path.dirname(run.state_file), "report.md"), "utf8");
const obligationOf = async (run, claim) => (await call("impl_status", { run_id: run.run_id })).verification_obligations.find((o) => o.claim === claim);
const STEP_1 = { title: "Add the check script", files: ["src/f1.txt", SCRIPT_PATH] };

function assertWaveOneRanScript(manifest, { wave, scriptRuns }) {
  assert.deepEqual(manifest.checks.activated_verification.map((o) => o.claim), [SCRIPT_CLAIM], JSON.stringify(manifest.checks));
  assert.ok(!(manifest.deferred_verification ?? []).some((o) => o.claim === SCRIPT_CLAIM), "the script is not left deferred in wave 1");
  const row = wave.merge.activated_verification.find((c) => c.claim === SCRIPT_CLAIM);
  assert.ok(row, `wave 1's merge has no row for the script: ${JSON.stringify(wave.merge)}`);
  assert.equal(row.exit, 0);
  assert.match(fs.readFileSync(row.log, "utf8"), /^check ok$/m);
  assert.equal(scriptRuns, 1, "wave 1's merge ran the script once on the host");
}

function assertTypecheckStillRed(wave) {
  const row = wave.merge.verification.find((c) => c.cmd === TYPECHECK);
  assert.equal(row.exit, 2);
  const launch = `${wave.merge.head_sha} ${TYPECHECK.replace(/^npm /, "")}`;
  assert.ok(npmLaunches().includes(launch), `no host \`${TYPECHECK}\` launch at the merged head ${wave.merge.head_sha}: ${npmLaunches().join(" | ")}`);
  assert.ok(row.log, `the typecheck row kept no log: ${JSON.stringify(row)}`);
  assert.equal(fs.readFileSync(row.log, "utf8"), RED_TSC, "the merged head's typecheck log reproduces the base diagnostic byte for byte");
  assert.equal(row.preexisting, true, JSON.stringify(row));
  assert.ok(wave.merge.preexisting.some((p) => p.cmd === TYPECHECK));
}

test("P-1.4 the incident plan as a one-step build, driven by impl_status.next alone: wave 1 runs the script T-1 lands, the typecheck stays red, and the run closes complete with preflight qualified", async () => {
  const fx = checkScript("p14");
  const { run } = await createIncidentBuild("p14", [STEP_1]);
  const waves = [];
  const { calls, manifests, closed } = await driveByNext(run, { "T-1": landScript(fx) }, {
    onMerged: async (wave) => { waves.push({ wave, scriptRuns: fx.runs(), obligation: await obligationOf(run, SCRIPT_CLAIM) }); },
  });
  assert.equal(waves.length, 1, calls.join(", "));
  assertWaveOneRanScript(manifests[0], waves[0]);
  assert.equal(waves[0].obligation.disposition, "verified", JSON.stringify(waves[0].obligation));
  assertTypecheckStillRed(waves[0].wave);
  assert.deepEqual(read(run.state_file).tasks.map((t) => t.id), ["T-1"]);
  assert.equal(closed.outcome, "complete");
  assert.match(reportOf(run), /^(- )?Preflight verification: qualified$/m);
});

test("P-1.5 the incident build with a second step changing package.json and package-lock.json: the red typecheck stays credited pre-existing on host and container, the receipt lists the dependency changes, no fix task, and the run closes complete", async () => {
  const fx = checkScript("p15");
  const step2 = { title: "Bump the dependencies", depends: "step 1", files: ["src/f2.txt", "package.json", "package-lock.json"] };
  const { run } = await createIncidentBuild("p15", [STEP_1, step2], DEPENDENCY_FILES);
  const bump = `${writeFile(2)} && printf '%s\\n' '{"name":"fixture","version":"1.1.0"}' > package.json && printf '%s\\n' '{"name":"fixture","lockfileVersion":3,"packages":{}}' > package-lock.json`;
  const waves = [];
  const { calls, manifests, closed } = await driveByNext(run, { "T-1": landScript(fx), "T-2": bump }, {
    onMerged: async (wave) => { waves.push({ wave, scriptRuns: fx.runs() }); },
  });
  assert.equal(waves.length, 2, calls.join(", "));
  assertWaveOneRanScript(manifests[0], waves[0]);
  assertTypecheckStillRed(waves[0].wave);
  const { wave: wave2, scriptRuns } = waves[1];
  assert.equal(scriptRuns, 2, "wave 2's merge ran the script again");
  assert.equal(wave2.merge.merged.length, 1);
  assertTypecheckStillRed(wave2);
  const receipt = receiptsOf(stateDir, run.run_id).find((r) => r.claim === TYPECHECK_CLAIM && Object.values(r.source.heads).includes(wave2.merge.head_sha));
  assert.ok(receipt, "the typecheck has a container receipt for wave 2's head");
  assert.equal(receipt.outcome, "verified", JSON.stringify(receipt));
  assert.equal(receipt.reason, "pre-existing failures only");
  assert.deepEqual(receipt.dependency_changes, ["package-lock.json", "package.json"]);
  assert.deepEqual(read(run.state_file).tasks.map((t) => t.id), ["T-1", "T-2"], "no fix task was created");
  assert.equal(closed.outcome, "complete");
  assert.match(reportOf(run), /^(- )?Preflight verification: qualified$/m);
});
