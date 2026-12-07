// Baseline integrity (AC-15): an edited baseline is never used for delta credit. The host baseline log is bound to the
// digest the first wave merge recorded; a container baseline is the run's own copy, made at creation and bound to its
// digest, so editing it refuses credit and editing the preflight's file afterwards changes nothing.
// In-process, with the fake docker in the container and a fake `npm` on the host.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, makeRepo, checkFor, installFakeDocker, receiptsOf, createNewRulesBuild, drivers } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";
import { readBaselines, writeBaselines } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-baseline-integrity-");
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
const { call } = drivers(tools);
const dock = installFakeDocker(root, {});

const TYPECHECK = "npm run typecheck";
const CLAIM = commandClaim(TYPECHECK);
const TS2590 = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.";
const RED_TSC = `${TS2590}\nFound 1 error.\n`;

// a fake `npm` first on PATH that prints the red-on-base log on every run, exit 2
function fakeNpm(name) {
  const dir = path.join(root, `npm-${name}`);
  write(path.join(dir, "npm"), `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(TS2590)} 'Found 1 error.'\nexit 2\n`);
  fs.chmodSync(path.join(dir, "npm"), 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
}
async function redBuild(name) {
  fakeNpm(name);
  const repo = makeRepo(root, name, { stateDir });
  const plan = path.join(root, `${name}.plan.md`);
  write(plan, `# fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n### Step 1. Keep the readme\nDepends on: none\nFiles: \`src/f1.txt\`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`${TYPECHECK}\`\n`);
  const claims = ["AC-1", CLAIM];
  const build = await createNewRulesBuild(tools, root, {
    repo, plan, runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) },
    params: { preflight_verification: true }, probes: { [CLAIM]: { exit: 2, output: RED_TSC } },
  });
  return { repo, build, claims };
}
const containerAnswers = (claims) => dock.setControl({ exec: claims.map((c) => (c === CLAIM ? { when: `web echo ${c}: ok`, status: 2, stdout: RED_TSC } : { when: `web echo ${c}: ok`, stdout: `${c}: ok\n` })) });
// a wave that lands nothing (the task is resolved on the base): the merge runs Verification on the integration head
async function mergeWithout(build, task) {
  await call("resolve_task", { run_id: build.run_id, task_id: task, resolution: "on_base", reason: "existing behavior" });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  const assigned = await call("assign_wave_merge", { run_id: build.run_id });
  const ran = spawnSync("/bin/sh", ["-c", assigned.command], { encoding: "utf8", timeout: 120000, env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
}
const receiptOf = (build) => receiptsOf(stateDir, build.run_id).filter((r) => r.claim === CLAIM).sort((a, b) => a.finished_at.localeCompare(b.finished_at)).at(-1);

test("P-15.1 an edited host baseline log gives the red-on-base command no delta credit at the next merge, naming `baseline changed`", async () => {
  const { build, claims } = await redBuild("p151");
  containerAnswers(claims);
  await mergeWithout(build, "T-1");
  const first = await call("record_wave_merge", { run_id: build.run_id });
  assert.equal(first.all_checks_passed, true, JSON.stringify(first));
  const [baselineRow] = read(build.state_file).verification_baseline.checks;
  assert.match(baselineRow.digest, /^[0-9a-f]{64}$/);
  fs.appendFileSync(baselineRow.log, "src/b.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.\n");
  // the next merge: the required checks run again on the integration revision
  const retry = await call("retry_wave_verification", { run_id: build.run_id });
  const ran = spawnSync("/bin/sh", ["-c", retry.command], { encoding: "utf8", timeout: 120000, env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
  const before = dock.calls().length;
  const next = await call("record_wave_merge", { run_id: build.run_id });
  assert.equal(next.all_checks_passed, false);
  assert.ok(!next.preexisting.some((p) => p.cmd === TYPECHECK), "the red-on-base command was credited");
  const row = read(build.state_file).waves.at(-1).merge.verification.find((c) => c.cmd === TYPECHECK);
  assert.equal(row.delta_refused, "baseline changed");
  assert.ok(next.failing.some((f) => f.cmd === TYPECHECK && f.kind === "verification"));
  assert.equal(dock.calls().slice(before).filter((c) => c.sub === "exec").length, 0);
  dock.setControl({});
});

test("P-15.2 an edited record in the run's container baselines blocks the check with `baseline changed`; an edited preflight file after creation changes nothing", async () => {
  const edited = await redBuild("p152");
  const state = read(edited.build.state_file);
  assert.equal(state.verification_baseline_container.length, 1);
  state.verification_baseline_container[0].sigs[1] = "compiler:src/a.ts:TS2590:Something else.";
  write(edited.build.state_file, state);
  containerAnswers(edited.claims);
  await mergeWithout(edited.build, "T-1");
  await assert.rejects(call("record_wave_merge", { run_id: edited.build.run_id }), (err) => err.message.includes(CLAIM));
  const blocked = receiptOf(edited.build);
  assert.equal(blocked.outcome, "blocked");
  assert.equal(blocked.reason, "baseline changed");

  const fresh = await redBuild("p152-fresh");
  const records = readBaselines(stateDir, fresh.repo);
  assert.equal(records.length, 1, "the preflight's baselines file holds the typecheck's record");
  records[0].sigs = ["compiler:src/z.ts:TS1:Nothing like the base."];
  writeBaselines(stateDir, fresh.repo, records);
  containerAnswers(fresh.claims);
  await mergeWithout(fresh.build, "T-1");
  const recorded = await call("record_wave_merge", { run_id: fresh.build.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  const credited = receiptOf(fresh.build);
  assert.equal(credited.outcome, "verified");
  assert.equal(credited.reason, "pre-existing failures only");
  dock.setControl({});
});

test("R-8 the preflight's comparison captures edited after creation leave the first container check's verdict unchanged", async () => {
  const fresh = await redBuild("r8");
  const runs = path.join(stateDir, "orbstack");
  const preflightFiles = fs.readdirSync(runs).filter((run) => run !== fresh.build.run_id)
    .map((run) => path.join(runs, run, "baselines.json")).filter((file) => fs.existsSync(file));
  assert.ok(preflightFiles.length, "the preflight saved its comparison captures");
  let rewritten = 0;
  for (const file of preflightFiles) {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const list of Object.values(saved.captures ?? {})) for (const capture of list) {
      capture.digests = capture.digests.map(() => "0".repeat(64));
      rewritten += capture.digests.length;
    }
    fs.writeFileSync(file, JSON.stringify(saved));
  }
  assert.ok(rewritten > 0, "the preflight's comparison digests were edited");
  containerAnswers(fresh.claims);
  await mergeWithout(fresh.build, "T-1");
  const recorded = await call("record_wave_merge", { run_id: fresh.build.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  const credited = receiptOf(fresh.build);
  assert.equal(credited.outcome, "verified");
  assert.equal(credited.reason, "pre-existing failures only");
  dock.setControl({});
});
