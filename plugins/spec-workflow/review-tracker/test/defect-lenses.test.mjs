import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";
import { FIX_QUESTION, PLAN_LENSES, RATING_LINE, reviewSkeleton } from "../server/prompts.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-defect-lenses-");

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "AC-2", "P-2.1"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const LANES = [{ lane: "codex", role: "verify" }, { lane: "claude-blind", role: "discover" }, { lane: "muse", role: "attack" }];
const PLAN = `# Return the values
> Status: APPROVED by user on 2026-12-24

## Steps

${[1, 2].map((n) => `${n}. **Return value ${n}.**\n   Files: \`src/v${n}.mjs\`, \`test/v${n}.test.mjs\`.\n   Depends on: none`).join("\n")}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
${[1, 2].map((n) => `| AC-${n} | ${n} | [behavioral_test] [new] \`node --test test/v${n}.test.mjs\` |`).join("\n")}

## Pins

${[1, 2].map((n) => `- P-${n}.1 the value is ${n}\n  no twin: absence, nothing runs`).join("\n")}
`;

const asked = (verdict) => `${FIX_QUESTION} Such a fix is ${verdict}.`;
const withoutAttestBlocks = (text) => text.replace(`\n- ${asked("NOT-FIXED")}`, "").replace(`\n- ${RATING_LINE}`, "");
const withoutSkeletonBlocks = (text) => text.replace(`\n\n${asked("COSMETIC")}`, "").replace(`\n\n${PLAN_LENSES.join("\n")}`, "").replace(`\n- ${RATING_LINE}`, "");
const CONFIRMATION_BLOCK = `For each adopted finding: ${asked("PARTIAL")}`;

function setLenses(file, on) {
  const { defect_lenses: _, ...record } = read(file);
  write(file, on ? { ...record, defect_lenses: true } : record);
}

const executorFor = (n) => {
  const file = path.join(T.root, `executor-${n}.mjs`);
  write(file, `#!${process.execPath}
import fs from "node:fs";
for (const dir of ["src", "test"]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync("src/v${n}.mjs", "export const v = () => ${n};\\n");
fs.writeFileSync("test/v${n}.test.mjs", 'import test from "node:test";\\nimport assert from "node:assert/strict";\\nimport { v } from "../src/v${n}.mjs";\\ntest("gives ${n}", () => assert.equal(v(), ${n}));\\n');
`);
  fs.chmodSync(file, 0o755);
  return file;
};

async function startBuild(name) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, PLAN);
  const params = { gate_lanes: LANES, light_gate_max_lines: 0, monotonic_gate: true };
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS), params });
  const gateFile = path.join(path.dirname(run.state_file), run.run_id.slice(2, 10), "gate", "review-run", "tracker.json");
  return { ...run, gateFile };
}

async function implement(run, n) {
  await D.call("route_wave", { run_id: run.run_id, candidates: [`T-${n}`] });
  const { lane } = await D.iterate(run, `T-${n}`, executorFor(n));
  return lane;
}

async function attestPrompt(run, lane) {
  const attest = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  return { attest, prompt: fs.readFileSync(attest.prompt_file, "utf8") };
}

async function mergeWave(run, n, lane, attest) {
  write(attest.output_file, `ATTEST T-${n}: FIXED — checked the diff and ran it\n`);
  await D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  await D.merge(run);
}

const skeletonsOf = (gate) => Object.fromEntries(gate.gate_lanes.map(({ role, prompt_skeleton }) => [role, prompt_skeleton]));
const openGate = async (run) => D.call("open_wave_gate", { run_id: run.run_id });

async function passGate(run, gate) {
  for (const { lane, role, prompt_skeleton: skeleton } of gate.gate_lanes) {
    const names = [...skeleton.matchAll(/\{\{([A-Z_]+)\}\}/g)].map(([, name]) => name);
    const prompt_values = Object.fromEntries(names.map((name) => [name, "fixture"]));
    const task = await D.call("assign_task", { run_id: gate.gate_run_id, lane, prompt_values });
    const review = JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] });
    write(task.output_file, `SPEC_FLOW_REVIEW ${review}\n${role === "attack" ? "" : "VERDICT: SHIP\n"}`);
    await D.call("record_result", { run_id: gate.gate_run_id, lane, exit_code: 0 });
  }
  await D.call("record_wave_gate", { run_id: run.run_id });
}

function markAsFix(run, task) {
  const state = read(run.state_file);
  state.tasks.find((t) => t.id === task).source = "gate-finding";
  write(run.state_file, state);
}

async function startReview(name) {
  const baseDir = path.join(T.root, "reviews", name);
  const review = await D.call("create_run", { name, lanes: LANES, mode: "combo", base_dir: baseDir });
  const skeletons = Object.fromEntries(Object.values(review.lanes).map((l) => [l.role, l.prompt_skeleton]));
  return { ...review, skeletons, file: review.tracker_file };
}

async function adoptFinding(review) {
  const { id } = await D.call("ledger_add", { run_id: review.run_id, lane: "codex", severity: "MAJOR", description: "the step waits longer instead of fixing the slow call", scope_kind: "requirement", scope_ref: "AC-1", trigger: "a slow call", consequence: "the alarm stays silent", evidence: "plan:1" });
  await D.call("adjudicate", { run_id: review.run_id, finding_id: id, disposition: "ADOPTED", evidence: "plan:1" });
  return id;
}

async function confirmationPrompt(review, id) {
  const task = await D.call("assign_task", { run_id: review.run_id, lane: "codex", kind: "attest", finding_ids: [id] });
  return fs.readFileSync(task.prompt_file, "utf8");
}

const fresh = {};
before(async () => {
  const run = await startBuild("new-build");
  const first = await implement(run, 1);
  const { attest, prompt } = await attestPrompt(run, first);
  await mergeWave(run, 1, first, attest);
  const gate = await openGate(run);
  await passGate(run, gate);
  markAsFix(run, "T-2");
  const second = await implement(run, 2);
  await mergeWave(run, 2, second, (await attestPrompt(run, second)).attest);
  const fixOnly = await openGate(run);
  assert.equal(fixOnly.gate_scope.fix_only, true, JSON.stringify(fixOnly.gate_scope));
  Object.assign(fresh, { attest: prompt, gate: skeletonsOf(gate), fixOnly: skeletonsOf(fixOnly).verify });
});

test("P-11.1 a new build and a new plan review ask whether a fix removes the cause", async () => {
  assert.ok(fresh.attest.includes(asked("NOT-FIXED")), "lane attestation");
  assert.ok(fresh.gate.verify.includes(asked("COSMETIC")), "gate verify");
  assert.ok(fresh.fixOnly.includes(asked("COSMETIC")), "fix-only gate verify");
  const review = await startReview("asks-the-question");
  assert.ok(review.skeletons.verify.includes(asked("COSMETIC")), "plan verify");
  assert.ok((await confirmationPrompt(review, await adoptFinding(review))).includes(CONFIRMATION_BLOCK), "confirmation");
});

test("P-11.3 the attestation and every gate skeleton of a new build rate a broken possible row EXPECTED", () => {
  for (const [name, text] of Object.entries({ attestation: fresh.attest, ...fresh.gate, "fix-only": fresh.fixOnly }))
    assert.ok(text.includes(RATING_LINE), name);
});

test("P-3.1 every lane of a new plan review gets the size and failure table lenses and the rating line", async () => {
  const review = await startReview("plan-lenses");
  for (const { role } of LANES) {
    const skeleton = review.skeletons[role];
    assert.ok(skeleton.includes(PLAN_LENSES.join("\n")), role);
    assert.ok(skeleton.includes(RATING_LINE), role);
    const { lane } = LANES.find((l) => l.role === role);
    assert.equal(withoutSkeletonBlocks(skeleton), reviewSkeleton({ stage: "ralplan", role, lane, lens: review.lanes[lane].lens }), role);
  }
});

test("P-11.2 a build and a review run without the field keep their prompts, and so does a gate run created for that build", async () => {
  const run = await startBuild("old-build");
  const first = await implement(run, 1);
  const newAttest = (await attestPrompt(run, first)).prompt;
  setLenses(run.state_file, false);
  const old = await attestPrompt(run, first);
  assert.equal(old.prompt, withoutAttestBlocks(newAttest));
  assert.notEqual(old.prompt, newAttest);
  await mergeWave(run, 1, first, old.attest);

  const compareGate = async () => {
    const gate = await openGate(run);
    assert.equal(read(run.gateFile).defect_lenses, undefined);
    const before = skeletonsOf(gate);
    setLenses(run.gateFile, true);
    const withField = skeletonsOf(await openGate(run));
    setLenses(run.gateFile, false);
    for (const [role, skeleton] of Object.entries(withField)) {
      assert.equal(before[role], withoutSkeletonBlocks(skeleton), role);
      assert.notEqual(before[role], skeleton, role);
    }
    return gate;
  };
  await passGate(run, await compareGate());
  markAsFix(run, "T-2");
  const second = await implement(run, 2);
  await mergeWave(run, 2, second, (await attestPrompt(run, second)).attest);
  assert.equal((await compareGate()).gate_scope.fix_only, true);

  const review = await startReview("old-review");
  const id = await adoptFinding(review);
  const newConfirmation = await confirmationPrompt(review, id);
  setLenses(review.file, false);
  const oldConfirmation = await confirmationPrompt(review, id);
  assert.equal(oldConfirmation, newConfirmation.replace(`\n\n${CONFIRMATION_BLOCK}`, ""));
  assert.notEqual(oldConfirmation, newConfirmation);
});
