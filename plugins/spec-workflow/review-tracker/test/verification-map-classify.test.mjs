// S03 step 5 (AC-8): the runner's classification, through runFeature on a fixture repo whose R1 is genuinely credited (credit written
// by runFeature with `approve`, never by hand) and the R2 variants of commitBroken, plus classify() over the plan's table.
// Test names that start with a pin id (P-8.n) are the pins the AC-8 check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, write, read, git, recipeFor, installRecipe } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, commitBroken, mapFile, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { loadMap, readExecution, readCleanup, mapStateDir, validateExecution } from "../server/verification-map.mjs";
import { classify, runFeature } from "../server/verification-run.mjs";

const root = tmpRoot("vmap-classify-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const fresh = (opts = {}) => { const n = ++counter; return makeMapRepo(root, `repo-${n}`, { stateDir: path.join(root, `state-${n}`), ...opts }); };
const sha8 = (h) => loadMap(h.repo).features.find((f) => f.id === FIXTURE_FEATURE).sha256.slice(0, 8);
const run = (h, extra = {}) => runFeature({ stateDir: h.stateDir, repo: h.repo, featureId: FIXTURE_FEATURE, ...extra });
const creditFile = (h) => path.join(mapStateDir(h.stateDir, h.repo), "credit.json");
const records = (h) => {
  const dir = path.join(mapStateDir(h.stateDir, h.repo), "executions");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.endsWith(".cleanup.json") && f.endsWith(".json")).map((f) => read(path.join(dir, f))) : [];
};
const failedStep = (record, phase) => record.phases[phase].steps.find((s) => s.outcome !== "verified")?.name;
// the project of every successful `compose up` after a mark in the fake's call log
const upProjects = (since) => [...new Set(dock.calls().slice(since).filter((c) => c.sub === "up" && c.status === 0).map((c) => c.project))];

// credit R1 genuinely: a passing run with --approve, then check what it wrote
async function credit(h) {
  const r = await run(h, { approve: true, expect: sha8(h) });
  assert.equal(r.classification, "pass");
  assert.equal(r.credited, true);
  return r;
}

test("P-8.1 credited R1 and an R2 that breaks the app's write is product_defect, with a control at R1 that passed", async () => {
  dock.setControl({});
  const h = fresh();
  const r1 = git(h.repo, "rev-parse", "HEAD");
  await credit(h);
  const r2 = commitBroken(h.repo, "product");
  assert.notEqual(r1, r2);
  const result = await run(h);
  assert.equal(result.classification, "product_defect");
  const record = readExecution(h.stateDir, h.repo, result.execution_id);
  assert.equal(record.classification, "product_defect");
  assert.equal(record.revision, r2);
  assert.equal(failedStep(record, "drive"), "create-item");
  assert.match(record.control_execution_id, /^i-/);
  const control = readExecution(h.stateDir, h.repo, record.control_execution_id);
  assert.equal(control.status, "finished");
  assert.equal(control.revision, r1);
  assert.equal(control.classification, "pass");
  assert.equal(control.control_of, record.execution_id);
  assert.equal(control.control_execution_id, null);
  assert.deepEqual(validateExecution(record), []);
  assert.deepEqual(validateExecution(control), []);
});

test("P-8.2 credited R1 and an R2 that renames the helper's precondition entry point is procedure_drift from the precondition step, with no control run", async () => {
  dock.setControl({});
  const h = fresh();
  await credit(h);
  commitBroken(h.repo, "procedure");
  const since = dock.calls().length;
  const result = await run(h);
  assert.equal(result.classification, "procedure_drift");
  const record = readExecution(h.stateDir, h.repo, result.execution_id);
  assert.equal(record.classification, "procedure_drift");
  assert.equal(failedStep(record, "drive"), "precondition-ready");
  assert.equal(record.phases.drive.steps.find((s) => s.name === "precondition-ready").kind, "precondition");
  assert.equal(record.control_execution_id, null);
  assert.equal(records(h).filter((r) => r.control_of !== null).length, 0, "no control execution exists");
  assert.equal(upProjects(since).length, 1, "only the candidate's deployment was started");
});

test("P-8.3 a wrongly edited after-line with no new commit is procedure_drift: one control at R1 ran the edited procedure and failed at the same step", async () => {
  dock.setControl({});
  const h = fresh();
  const r1 = git(h.repo, "rev-parse", "HEAD");
  await credit(h);
  const creditBytes = fs.readFileSync(creditFile(h));
  const map = read(mapFile(h.repo));
  map.features[0].evidence.find((s) => s.name === "item-file-after").expected = "item file: PRESENT";
  write(mapFile(h.repo), map);
  const since = dock.calls().length;
  const result = await run(h);
  assert.equal(result.classification, "procedure_drift");
  const record = readExecution(h.stateDir, h.repo, result.execution_id);
  assert.equal(record.classification, "procedure_drift");
  assert.equal(failedStep(record, "evidence"), "item-file-after");
  const controls = records(h).filter((r) => r.control_of === record.execution_id);
  assert.equal(controls.length, 1);
  const [control] = controls;
  assert.equal(record.control_execution_id, control.execution_id);
  assert.equal(control.revision, r1);
  assert.equal(control.feature_sha256, record.feature_sha256, "the control ran the edited (current) procedure");
  assert.equal(failedStep(control, "evidence"), "item-file-after");
  assert.equal(control.control_execution_id, null);
  assert.equal(upProjects(since).length, 2, "the candidate's and the control's deployments, and no others");
  assert.deepEqual(fs.readFileSync(creditFile(h)), creditBytes, "credit.json is unchanged");
});

test("P-8.4 a failed Launch, an unhealthy service and a control that cannot launch are each environment_blocked", async () => {
  // (a) the fake's `up` fails
  dock.setControl({ fail: { up: { status: 1, stderr: "boom\n" } } });
  const a = fresh();
  const upFailed = await run(a);
  assert.equal(upFailed.classification, "environment_blocked");
  const upRecord = readExecution(a.stateDir, a.repo, upFailed.execution_id);
  assert.equal(upRecord.classification, "environment_blocked");
  assert.equal(upRecord.phases.launch.ran, true);
  assert.equal(upRecord.phases.launch.ok, false);
  assert.deepEqual(upRecord.phases.doctor, { ran: false });
  assert.equal(upRecord.phases.drive.ran, false);

  // (b) `up` succeeds, `ps` reports the listed service unhealthy
  dock.setControl({ unhealthy: ["app"] });
  const b = fresh();
  const unhealthy = await run(b);
  assert.equal(unhealthy.classification, "environment_blocked");
  const unhealthyRecord = readExecution(b.stateDir, b.repo, unhealthy.execution_id);
  assert.equal(unhealthyRecord.classification, "environment_blocked");
  assert.equal(unhealthyRecord.phases.launch.ok, false);
  assert.deepEqual(unhealthyRecord.phases.doctor, { ran: false });

  // (c) credited R1; the recipe now needs a file only R2 commits, so the control at R1 cannot launch while the candidate fails an action
  dock.setControl({});
  const c = fresh();
  await credit(c);
  installRecipe(c.repo, c.stateDir, { recipe: recipeFor({ compose: { services: { app: { build: { context: "." } } } }, services: ["app"], setup_cmds: ["test -f vmap-setup-ok"] }) });
  commitBroken(c.repo, "setup");
  const result = await run(c);
  assert.equal(result.classification, "environment_blocked");
  const record = readExecution(c.stateDir, c.repo, result.execution_id);
  assert.equal(record.classification, "environment_blocked");
  assert.equal(record.environment_changed_since_credit, true);
  assert.equal(failedStep(record, "drive"), "create-item", "the candidate got as far as the action step");
  const control = readExecution(c.stateDir, c.repo, record.control_execution_id);
  assert.equal(control.phases.launch.ok, false);
  assert.deepEqual(control.phases.doctor, { ran: false });
  assert.equal(control.classification, "environment_blocked");
});

test("P-8.5 a never-credited feature that fails an action step is unclassified and runs no control", async () => {
  dock.setControl({});
  const h = fresh();
  commitBroken(h.repo, "product");
  const since = dock.calls().length;
  const result = await run(h);
  assert.equal(result.classification, "unclassified");
  const record = readExecution(h.stateDir, h.repo, result.execution_id);
  assert.equal(record.classification, "unclassified");
  assert.equal(failedStep(record, "drive"), "create-item");
  assert.equal(record.control_execution_id, null);
  assert.equal(records(h).length, 1, "no control execution exists");
  assert.equal(upProjects(since).length, 1);
  assert.equal(fs.existsSync(creditFile(h)), false);
});

test("P-8.6 classify returns the Context table's value for one synthetic record per row", () => {
  const phase = (ok, steps = []) => ({ ran: true, ok, steps, problems: [] });
  const good = () => ({ launch: phase(true, [{ name: "deployment", outcome: "verified" }]), doctor: phase(true), drive: phase(true), evidence: phase(true) });
  const record = (phases = {}, over = {}) => ({ environment_sha256: "a".repeat(64), phases: { ...good(), ...phases }, ...over });
  const check = (kind) => phase(false, [{ name: `check:${kind}`, outcome: "failed" }]);
  const driveFails = (kind) => phase(false, [{ name: "step", kind, outcome: "blocked" }]);
  const controlOf = (phases = {}, over = {}) => record(phases, over);
  const rows = [
    ["launch failed", record({ launch: phase(false, [{ name: "deployment", outcome: "failed" }]) }), null, "environment_blocked"],
    ["no approved recipe", record({ launch: { ran: false }, doctor: { ran: false }, drive: { ran: false }, evidence: { ran: false } }, { environment_sha256: null }), null, "environment_blocked"],
    ["doctor ownership", record({ doctor: check("ownership") }), null, "instance_mismatch"],
    ["doctor revision", record({ doctor: check("revision") }), null, "instance_mismatch"],
    ["doctor environment", record({ doctor: check("environment") }), null, "environment_blocked"],
    ["doctor readiness", record({ doctor: phase(false, [{ name: "helper-ready", outcome: "blocked" }]) }), null, "environment_blocked"],
    ["doctor helpers", record({ doctor: check("helpers") }), null, "procedure_drift"],
    ["precondition", record({ drive: driveFails("precondition") }), controlOf(), "procedure_drift"],
    ["action, never credited", record({ drive: driveFails("action") }), null, "unclassified"],
    ["evidence, never credited", record({ evidence: phase(false, [{ name: "e", outcome: "blocked" }]) }), undefined, "unclassified"],
    ["control passes", record({ drive: driveFails("action") }), controlOf(), "product_defect"],
    ["control passes (evidence)", record({ evidence: phase(false, [{ name: "e", outcome: "blocked" }]) }), controlOf(), "product_defect"],
    ["control launch fails", record({ drive: driveFails("action") }), controlOf({ launch: phase(false) }), "environment_blocked"],
    ["control has no recipe hash", record({ drive: driveFails("action") }), controlOf({}, { environment_sha256: null }), "environment_blocked"],
    ["control doctor ownership", record({ drive: driveFails("action") }), controlOf({ doctor: check("ownership") }), "environment_blocked"],
    ["control doctor helpers", record({ drive: driveFails("action") }), controlOf({ doctor: check("helpers") }), "environment_blocked"],
    ["control doctor readiness", record({ drive: driveFails("action") }), controlOf({ doctor: phase(false, [{ name: "h", outcome: "blocked" }]) }), "environment_blocked"],
    ["control fails elsewhere (drive)", record({ drive: driveFails("action") }), controlOf({ drive: driveFails("action") }), "procedure_drift"],
    ["control fails elsewhere (evidence)", record({ drive: driveFails("action") }), controlOf({ evidence: phase(false) }), "procedure_drift"],
    ["every phase ok", record(), null, "pass"],
  ];
  for (const [name, rec, control, want] of rows) assert.equal(classify(rec, control), want, name);
  assert.equal(classify(record({ drive: driveFails("action") })), "unclassified", "the control argument is optional");
});

test("P-8.7 a failing setup command is environment_blocked with that command as a launch step and no deployment; a missing secret file is too", async () => {
  dock.setControl({});
  const since = dock.calls().length;
  const a = fresh({ recipeOverrides: { setup_cmds: ["exit 1"] } });
  const failed = await run(a);
  assert.equal(failed.classification, "environment_blocked");
  const record = readExecution(a.stateDir, a.repo, failed.execution_id);
  assert.equal(record.classification, "environment_blocked");
  assert.equal(record.deployment, null);
  assert.equal(record.phases.launch.ok, false);
  const setup = record.phases.launch.steps.find((s) => s.name === "setup:1");
  assert.deepEqual({ outcome: setup.outcome, exit_code: setup.exit_code, timed_out: setup.timed_out }, { outcome: "failed", exit_code: 1, timed_out: false });
  assert.deepEqual(record.phases.doctor, { ran: false });
  assert.equal(upProjects(since).length, 0, "no deployment was started");

  // the secret file is ignored by an untracked .gitignore (so the recipe approves) and absent from the checkout
  const b = fresh();
  write(path.join(b.repo, ".gitignore"), ".env\n");
  installRecipe(b.repo, b.stateDir, { recipe: recipeFor({ compose: { services: { app: { build: { context: "." } } } }, services: ["app"], secret_files: [".env"] }) });
  const missing = await run(b);
  assert.equal(missing.classification, "environment_blocked");
  const missingRecord = readExecution(b.stateDir, b.repo, missing.execution_id);
  assert.equal(missingRecord.classification, "environment_blocked");
  assert.equal(missingRecord.deployment, null);
  assert.deepEqual(missingRecord.phases.launch.steps.find((s) => s.name === "secret:.env").outcome, "missing");
  assert.equal(upProjects(since).length, 0, "no deployment was started");
});

test("P-8.8 a helper changed and committed with a product break makes the control fail Doctor's helper check, so the candidate is environment_blocked (known issue KI-1)", async () => {
  dock.setControl({});
  const h = fresh();
  await credit(h);
  commitBroken(h.repo, "helper-product");
  const result = await run(h);
  assert.equal(result.classification, "environment_blocked");
  const record = readExecution(h.stateDir, h.repo, result.execution_id);
  assert.equal(record.classification, "environment_blocked");
  assert.equal(failedStep(record, "drive"), "create-item", "the candidate passed Doctor and failed the action step");
  const control = readExecution(h.stateDir, h.repo, record.control_execution_id);
  assert.equal(control.phases.doctor.ok, false);
  assert.ok(control.phases.doctor.steps.some((s) => s.name === "check:helpers"), "the control failed the helper-digest check");
  assert.equal(control.phases.drive.ran, false);
  assert.equal(readCleanup(h.stateDir, h.repo, record.execution_id).ok, true);
});
