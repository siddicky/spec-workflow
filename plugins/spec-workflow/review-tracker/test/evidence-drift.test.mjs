import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  drivers,
  read,
  write,
  refused,
  specText,
  contractPlanText,
  outsideRunner,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-evidence-drift-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = async (name, args) => D.call(name, args);

const plainWordCheck = (claim) => ({ service: "web", argv: ["echo", `${claim}:ok`], expected: `${claim}:ok`, observation: `${claim} holds` });
const plainWordRuntime = (claims) => ({ checks: Object.fromEntries(claims.map((claim) => [claim, plainWordCheck(claim)])) });
const plainWordExecRules = (claims) => claims.map((claim) => ({ when: `echo ${claim}:ok`, stdout: `${claim}:ok\n` }));

const C1 = "test -f seed.txt";
const C2 = "test -s seed.txt";
const AC1_CONTRACT = { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" }, assumes: ["A-1"] } };
const AC2_CONTRACT = { ac: "AC-2", contract: { ensures: { E1: "src/b.mjs exists" } } };

let seq = 0;
function freshDir(label) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function assumptionsSection(registry) {
  if (!Object.keys(registry).length) return "";
  const body = Object.entries(registry)
    .map(([id, entry]) => [`${id}:`, ...Object.entries(entry).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`)].join("\n"))
    .join("\n");
  return `\n## Assumptions\n\n\`\`\`assumptions\n${body}\n\`\`\`\n`;
}

async function driftBuild(label, registry = { "A-1": { claim: "x", check: C1 } }) {
  const dir = freshDir(label);
  const claims = ["AC-1", "AC-2", "P-1.1", "P-2.1"];
  installFakeDocker(dir, { exec: plainWordExecRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "seed.txt": "seed\n" } });
  const plan = path.join(dir, "build.plan.md");
  const specFile = path.join(dir, "build.md");
  write(
    plan,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/a.mjs"] },
        { n: 2, files: ["src/b.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f src/a.mjs" },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: "test -f src/b.mjs" },
      ],
      pins: ["P-1.1 [AC-1.E1] src/a.mjs exists", "P-2.1 [AC-2.E1] src/b.mjs exists"],
    }),
  );
  const writeRegistry = (reg) => write(specFile, specText([AC1_CONTRACT, AC2_CONTRACT]) + assumptionsSection(reg));
  writeRegistry(registry);
  const runtime = plainWordRuntime(claims);
  const run = await createNewRulesBuild(tools, dir, { repo, plan, runtime });
  const resume = () =>
    call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime });
  return { run, specFile, writeRegistry, resume };
}

const iterateOutside = (run, taskId, executor) => outsideRunner(() => D.iterate(run, taskId, executor));
const mergeOutside = (run) => outsideRunner(() => D.merge(run));
const status = (run) => call("impl_status", { run_id: run.run_id });
const assumption = (st, id) => st.assumptions.find((a) => a.id === id);
const changesFor = (st, id) => st.contract_changes.filter((c) => c.assumption === id);
const storedRegistry = (run) => read(run.state_file).contract.assumptions;
const approve = (run, change_id, extra = {}) =>
  call("approve_contract_change", { run_id: run.run_id, change_id, reason: "operator agreed", decision_ref: "sid-2026-12-20", ...extra });

async function iterateAndAttest(run, task, executor) {
  const it = await iterateOutside(run, task, executor);
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  await D.attest(run, it.lane.lane_id, task, "FIXED");
}

async function landWave(run, task, executor) {
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  await iterateAndAttest(run, task, executor);
  const merged = await mergeOutside(run);
  D.gateOpen(run);
  return merged;
}

test("P-7.1 a changed claim holds route_wave until approve_contract_change; an added assumption is permitted", async () => {
  const { run, writeRegistry, resume } = await driftBuild("p71");
  writeRegistry({ "A-1": { claim: "y", check: C1 } });

  const err = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(err, /contract change C-1 is held for an operator decision: approve_contract_change/);

  const held = await status(run);
  assert.equal(held.contract_changes.length, 1);
  assert.deepEqual(
    (({ id, assumption, kind, disposition, before, after, status }) => ({ id, assumption, kind, disposition, before, after, status }))(held.contract_changes[0]),
    { id: "C-1", assumption: "A-1", kind: "assumption_claim_changed", disposition: "pending_approval", before: "x", after: "y", status: "held" },
  );
  assert.equal(assumption(held, "A-1").claim, "x");

  const approved = await approve(run, "C-1");
  assert.equal(approved.contract_changes[0].status, "approved");
  assert.equal(approved.contract_changes[0].reason, "operator agreed");
  assert.equal(approved.contract_changes[0].decision_ref, "sid-2026-12-20");

  const routed = await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  assert.equal(routed.routed, true);
  assert.equal(assumption(await status(run), "A-1").claim, "y");

  writeRegistry({ "A-1": { claim: "y", check: C1 }, "A-4": { claim: "the clock is monotonic" } });
  await resume();
  const st = await status(run);
  const added = changesFor(st, "A-4");
  assert.equal(added.length, 1);
  assert.equal(added[0].kind, "assumption_added");
  assert.equal(added[0].disposition, "permitted");
  assert.equal(added[0].status, "permitted");
  assert.deepEqual(added[0].after, { claim: "the clock is monotonic" });
  assert.equal(assumption(st, "A-4").claim, "the clock is monotonic");
  assert.deepEqual(storedRegistry(run)["A-4"], { claim: "the clock is monotonic" });

  await resume();
  assert.equal((await status(run)).contract_changes.length, 2);
});

test("P-7.2 removing an assumption a contract names blocks assign_wave_merge until restored; auto approval is refused", async () => {
  const { run, writeRegistry } = await driftBuild("p72");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  await iterateAndAttest(run, "T-1", "mkdir -p src && echo a > src/a.mjs");

  writeRegistry({});
  const err = await refused(call("assign_wave_merge", { run_id: run.run_id }));
  assert.match(err, /contract change C-1 blocks the build: assumption_removed A-1; restore it in .*build\.md/);

  const blocked = changesFor(await status(run), "A-1");
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].kind, "assumption_removed");
  assert.equal(blocked[0].disposition, "block");
  assert.equal(blocked[0].status, "blocked");
  assert.deepEqual(storedRegistry(run)["A-1"], { claim: "x", check: C1 });

  await refused(call("assign_wave_merge", { run_id: run.run_id }));
  assert.equal((await status(run)).contract_changes.length, 1);

  writeRegistry({ "A-1": { claim: "x", check: C1 } });
  const merged = await mergeOutside(run);
  assert.ok(merged.head_sha);
  const restored = await status(run);
  assert.equal(restored.contract_changes.length, 1);
  assert.equal(restored.contract_changes[0].status, "restored");
  D.gateOpen(run);

  writeRegistry({ "A-1": { claim: "x changed", check: C1 } });
  await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] }));
  const heldId = changesFor(await status(run), "A-1").find((c) => c.status === "held").id;
  const autoErr = await refused(approve(run, heldId, { auto: true }));
  assert.match(autoErr, /never under --auto/);
  assert.equal((await status(run)).contract_changes.find((c) => c.id === heldId).status, "held");
  assert.match(await refused(approve(run, heldId, { reason: "  " })), /reason/);
  assert.match(await refused(approve(run, "C-1")), /contract change C-1 is restored, not held/);
});

test("P-7.3 a claim and check edited together are two held changes, each applying only its own field", async () => {
  const { run, writeRegistry } = await driftBuild("p73");
  const m1 = await landWave(run, "T-1", "mkdir -p src && echo a > src/a.mjs");
  const afterWave1 = assumption(await status(run), "A-1");
  assert.equal(afterWave1.status, "validated");
  assert.deepEqual(afterWave1.evidence, [{ wave: 1, head_sha: m1.head_sha, cmd: C1, exit: 0 }]);

  writeRegistry({ "A-1": { claim: "y", check: C2 } });
  await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] }));
  const held = changesFor(await status(run), "A-1");
  assert.deepEqual(
    held.map((c) => [c.kind, c.disposition, c.before, c.after, c.status]),
    [
      ["assumption_claim_changed", "pending_approval", "x", "y", "held"],
      ["assumption_check_changed", "pending_approval", C1, C2, "held"],
    ],
  );
  const claimChange = held[0].id;
  const checkChange = held[1].id;

  await approve(run, claimChange);
  assert.deepEqual(storedRegistry(run)["A-1"], { claim: "y", check: C1 });
  const stillHeld = await status(run);
  assert.equal(stillHeld.contract_changes.find((c) => c.id === checkChange).status, "held");
  const err = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] }));
  assert.match(err, new RegExp(`contract change ${checkChange} is held for an operator decision`));
  assert.equal(changesFor(await status(run), "A-1").length, 2);

  await approve(run, checkChange);
  assert.deepEqual(storedRegistry(run)["A-1"], { claim: "y", check: C2 });
  const afterApproval = assumption(await status(run), "A-1");
  assert.equal(afterApproval.status, "unverified");
  assert.equal(afterApproval.reason, "no tracker-run result yet");
  assert.equal(afterApproval.claim, "y");

  await landWave(run, "T-2", "mkdir -p src && echo b > src/b.mjs");
  const wave2Rows = read(run.state_file).waves[1].merge.assumption_checks;
  assert.deepEqual(wave2Rows.map((r) => [r.assumption, r.cmd]), [["A-1", C2]]);
  assert.equal(assumption(await status(run), "A-1").status, "validated");
});

test("P-7.4 a removed check stays in force until approved, then the assumption is unverified with no check", async () => {
  const { run, writeRegistry, resume } = await driftBuild("p74");
  await landWave(run, "T-1", "mkdir -p src && echo a > src/a.mjs");
  assert.equal(assumption(await status(run), "A-1").status, "validated");

  writeRegistry({ "A-1": { claim: "x" } });
  await resume();
  const held = changesFor(await status(run), "A-1");
  assert.equal(held.length, 1);
  assert.equal(held[0].kind, "assumption_check_removed");
  assert.equal(held[0].disposition, "pending_approval");
  assert.equal(held[0].status, "held");
  assert.equal(held[0].before, C1);
  assert.equal(held[0].after, null);
  assert.equal(storedRegistry(run)["A-1"].check, C1);
  assert.equal(assumption(await status(run), "A-1").status, "validated");

  await approve(run, held[0].id);
  assert.deepEqual(storedRegistry(run)["A-1"], { claim: "x" });
  const after = assumption(await status(run), "A-1");
  assert.equal(after.status, "unverified");
  assert.equal(after.reason, "no check");
});

test("an added check is held and applies only the check; an unnamed assumption's removal is permitted and applied", async () => {
  const { run, writeRegistry, resume } = await driftBuild("added-check", {
    "A-1": { claim: "x" },
    "A-2": { claim: "unused", check: C1 },
  });
  writeRegistry({ "A-1": { claim: "x", check: C2 } });
  await resume();
  const st = await status(run);
  const removed = changesFor(st, "A-2");
  assert.deepEqual(removed.map((c) => [c.kind, c.disposition, c.status]), [["assumption_removed", "permitted", "permitted"]]);
  assert.equal(Object.hasOwn(storedRegistry(run), "A-2"), false);
  assert.equal(assumption(st, "A-2"), undefined);

  const addedCheck = changesFor(st, "A-1");
  assert.deepEqual(addedCheck.map((c) => [c.kind, c.disposition, c.before, c.after, c.status]), [["assumption_check_added", "pending_approval", null, C2, "held"]]);
  assert.deepEqual(storedRegistry(run)["A-1"], { claim: "x" });
  await approve(run, addedCheck[0].id);
  assert.deepEqual(storedRegistry(run)["A-1"], { claim: "x", check: C2 });
  const routed = await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  assert.equal(routed.routed, true);
});

test("a registry that no longer parses is one blocked change until it parses again", async () => {
  const { run, specFile, writeRegistry, resume } = await driftBuild("parse-error");
  write(specFile, specText([AC1_CONTRACT, AC2_CONTRACT]) + "\n## Assumptions\n\n```assumptions\nA-1: [unclosed\n```\n");

  const err = await refused(call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] }));
  assert.match(err, /contract change C-1 blocks the build: assumptions_parse_error .*invalid YAML/);
  await resume();
  const st = await status(run);
  assert.equal(st.contract_changes.length, 1);
  assert.equal(st.contract_changes[0].kind, "assumptions_parse_error");
  assert.equal(st.contract_changes[0].disposition, "block");
  assert.equal(st.contract_changes[0].status, "blocked");
  assert.match(st.contract_changes[0].after, /invalid YAML/);

  writeRegistry({ "A-1": { claim: "x", check: C1 } });
  const routed = await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  assert.equal(routed.routed, true);
  const after = await status(run);
  assert.equal(after.contract_changes.length, 1);
  assert.equal(after.contract_changes[0].status, "restored");
});

test("a build stored without an assumptions sha sees a registry edit against the empty registry", async () => {
  const { run, resume } = await driftBuild("no-sha");
  const st0 = read(run.state_file);
  delete st0.contract.assumptions_sha256;
  delete st0.contract.assumptions;
  write(run.state_file, st0);

  await resume();
  const st = await status(run);
  assert.deepEqual(changesFor(st, "A-1").map((c) => [c.kind, c.status]), [["assumption_added", "permitted"]]);
  assert.deepEqual(storedRegistry(run), { "A-1": { claim: "x", check: C1 } });
});
