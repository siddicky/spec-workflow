// S03 step 2: Doctor, called directly on a deployment started through deploymentStore with the stateful fake docker.
// Test names that start with a pin id (P-3.n) are the pins the AC-3 check requires; each id names exactly one test.
// P-3.7 and P-3.9 (the same failures through the runner's hooks.beforeDoctor) belong to step 5.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { tmpRoot, write, read, git, recipeFor, installRecipe } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, HELPER_PATH, FIXTURE_FEATURE, PROJECT_LABEL } from "./helpers/verification-map-fixture.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { approvedRecipe, recordApproval, recipePath } from "../server/environment.mjs";
import { loadMap } from "../server/verification-map.mjs";
import { doctor } from "../server/verification-doctor.mjs";

const root = tmpRoot("vmap-doctor-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const uuid = () => `i-${crypto.randomUUID()}`;
const clone = (v) => JSON.parse(JSON.stringify(v));
const DRIVE_ARGV = /vmap\/drive\.mjs (drive|precondition|before|after|visible)\b/;

// A launched deployment: the operator repo, a linked worktree at its HEAD (what Launch snapshots), and a deployment started
// through the store from the approved recipe, with `launchRepo` exactly as handed to store.start.
async function launched({ services = ["app"], exclude = [], prepare, repoOpts = {} } = {}) {
  const n = ++counter;
  const h = makeMapRepo(root, `repo-${n}`, { stateDir: path.join(root, `state-${n}`), services, ...repoOpts });
  const worktree = path.join(root, `wt-${n}`);
  git(h.repo, "worktree", "add", "--detach", worktree, "HEAD");
  const dir = fs.realpathSync(worktree);
  prepare?.({ ...h, worktree: dir });
  const launchRepo = { dir, exclude: exclude.map((rel) => path.join(dir, rel)) };
  const store = deploymentStore(h.stateDir);
  const executionId = uuid();
  const approved = approvedRecipe(h.stateDir, h.repo);
  assert.equal(approved.approved, true);
  const deployment = await store.start(executionId, { key: "verification-map", repos: [launchRepo] },
    { approved: { compose: approved.recipe.compose, services: approved.recipe.services, environment_sha256: approved.sha256 } });
  assert.equal(deployment.status, "ready");
  const entry = loadMap(h.repo).features.find((f) => f.id === FIXTURE_FEATURE).entry;
  const revision = git(dir, "rev-parse", "HEAD");
  const depFile = path.join(h.stateDir, "orbstack", executionId, deployment.deployment_id, "deployment.json");
  const run = (over = {}) => doctor({ stateDir: h.stateDir, repo: h.repo, launchRepo, executionId, deployment, feature: entry, store, revision, ...over });
  const receipts = () => fs.readdirSync(path.join(h.stateDir, "orbstack", executionId)).filter((f) => /^E-/.test(f)).map((f) => read(path.join(h.stateDir, "orbstack", executionId, f)));
  return { ...h, worktree: dir, launchRepo, store, executionId, deployment, entry, revision, depFile, run, receipts };
}

// no step of Drive ran: no receipt for a drive or evidence claim, and no `compose exec` of any such argv
function assertNoDrive(l, since) {
  const drive = new Set([...l.entry.drive, ...l.entry.evidence].map((s) => `${FIXTURE_FEATURE}.${s.name}`));
  assert.deepEqual(l.receipts().filter((r) => drive.has(r.claim)), [], "no drive or evidence receipt exists");
  const execs = dock.calls().slice(since).filter((c) => c.sub === "exec" && DRIVE_ARGV.test((c.argv ?? []).join(" ")));
  assert.deepEqual(execs, [], "no drive step was exec'd");
}

test("P-3.1 a deployment whose source.heads['.'] differs from the requested revision fails revision and no drive receipt exists", async () => {
  const l = await launched();
  const since = dock.calls().length;
  const info = read(l.depFile);
  info.source.heads["."] = "0".repeat(40);
  write(l.depFile, info);
  const result = await l.run();
  assert.equal(result.ok, false);
  assert.equal(result.failed, "revision");
  assert.ok(result.problems.length > 0);
  assert.deepEqual(result.steps, []);
  assertNoDrive(l, since);
  // the revision asked for is what differs: the same deployment passes when asked for the revision it recorded
  write(l.depFile, { ...info, source: { ...info.source, heads: { ".": l.revision } } });
  assert.equal((await l.run()).ok, true);
});

test("P-3.2 a container of the second listed service labelled for another project fails ownership", async () => {
  dock.setControl({ labelOverride: { db: `specwf-${"b".repeat(32)}` } });
  try {
    const l = await launched({ services: ["app", "db"] });
    const labels = dock.registry().containers.filter((c) => c.project === l.deployment.project).map((c) => [c.service, c.labels[PROJECT_LABEL]]);
    assert.deepEqual(labels, [["app", l.deployment.project], ["db", `specwf-${"b".repeat(32)}`]], "only the second service's container carries another project's label");
    const since = dock.calls().length;
    const result = await l.run();
    assert.equal(result.ok, false);
    assert.equal(result.failed, "ownership");
    assert.match(result.problems.join("\n"), /db/);
    assert.deepEqual(result.steps, [], "no doctor step ran: ownership failed first");
    assertNoDrive(l, since);
    assert.equal(l.receipts().length, 0, "a health-only doctor would have verified the doctor step on the healthy first service");
  } finally {
    dock.setControl({});
  }
});

test("P-3.3 healthy containers but the doctor step's expected line absent fails readiness", async () => {
  const l = await launched();
  const since = dock.calls().length;
  dock.setControl({ exec: [{ when: "vmap/drive.mjs doctor", stdout: "fixture-helper: not ready\n" }] });
  try {
    const result = await l.run();
    assert.equal(result.ok, false);
    assert.equal(result.failed, "readiness");
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].claim, `${FIXTURE_FEATURE}.helper-ready`);
    assert.notEqual(result.steps[0].outcome, "verified");
  } finally {
    dock.setControl({});
  }
  assertNoDrive(l, since);
});

test("P-3.4 the approved recipe re-approved with other bytes after launch fails environment", async () => {
  const l = await launched();
  const since = dock.calls().length;
  const recipe = read(recipePath(l.repo));
  write(recipePath(l.repo), { ...recipe, setup_cmds: ["true"] });
  recordApproval(l.stateDir, l.repo);
  assert.equal(approvedRecipe(l.stateDir, l.repo).approved, true, "the new recipe is approved");
  const result = await l.run();
  assert.equal(result.ok, false);
  assert.equal(result.failed, "environment");
  assert.deepEqual(result.steps, []);
  assertNoDrive(l, since);
  // putting the launched recipe back and approving it again passes; an edit with no new approval fails too
  write(recipePath(l.repo), recipe);
  recordApproval(l.stateDir, l.repo);
  assert.equal((await l.run()).ok, true, "the launched recipe approved again passes");
  write(recipePath(l.repo), { ...recipe, setup_cmds: ["false"] });
  assert.equal((await l.run()).failed, "environment", "an unapproved edit fails too");
});

test("P-3.5 a helper whose worktree bytes differ from its manifest digest fails helpers", async () => {
  // the worktree's helper was edited before launch, so the snapshot matches the worktree; the manifest digest is the old one
  const l = await launched({ prepare: ({ worktree }) => fs.appendFileSync(path.join(worktree, HELPER_PATH), "// edited in the worktree\n") });
  const since = dock.calls().length;
  const result = await l.run();
  assert.equal(result.ok, false);
  assert.equal(result.failed, "helpers");
  assert.match(result.problems.join("\n"), new RegExp(HELPER_PATH.replace(".", "\\.")));
  assert.deepEqual(result.steps, []);
  assertNoDrive(l, since);
  // a missing helper fails the same check
  const gone = clone(l.entry);
  gone.helpers[0].path = "vmap/missing.mjs";
  assert.equal((await l.run({ feature: gone })).failed, "helpers");
});

test("P-3.6 every check passing returns ok with one verified receipt per doctor step, also with a secret file the worktree does not ignore", async () => {
  const plain = await launched();
  const ok = await plain.run();
  assert.deepEqual([ok.ok, ok.failed, ok.problems], [true, null, []]);
  assert.deepEqual(ok.steps.map((s) => [s.name, s.claim, s.outcome]), plain.entry.doctor.map((s) => [s.name, `${FIXTURE_FEATURE}.${s.name}`, "verified"]));
  const mine = plain.receipts();
  assert.equal(mine.length, plain.entry.doctor.length, "writes nothing but one receipt per doctor step");
  assert.deepEqual(mine.map((r) => [r.claim, r.outcome, r.run_id]), plain.entry.doctor.map((s) => [`${FIXTURE_FEATURE}.${s.name}`, "verified", plain.executionId]));
  assert.deepEqual(ok.steps.map((s) => s.evidence_id), mine.map((r) => r.evidence_id));

  // a recipe secret_files entry the operator checkout ignores through an untracked .gitignore, so the recipe approves; the
  // worktree at the revision lacks that file, so it does not ignore the copied secret. Launch excludes it by absolute path.
  const SECRET = "secrets/local.env";
  const prepare = ({ repo, stateDir, worktree }) => {
    write(path.join(repo, ".gitignore"), `${SECRET}\n`);
    write(path.join(repo, SECRET), "TOKEN=operator\n");
    const recipe = read(recipePath(repo));
    installRecipe(repo, stateDir, { recipe: { ...recipe, secret_files: [SECRET] } });
    assert.equal(approvedRecipe(stateDir, repo).approved, true, "the recipe with a secret file approves");
    write(path.join(worktree, SECRET), "TOKEN=operator\n");
    assert.equal(fs.existsSync(path.join(worktree, ".gitignore")), false, "the worktree has no .gitignore for the secret");
  };
  const secret = await launched({ exclude: [SECRET], prepare });
  assert.equal(fs.existsSync(path.join(secret.worktree, SECRET)), true, "the copied secret exists in the worktree");
  assert.equal(fs.existsSync(path.join(secret.stateDir, "orbstack", secret.executionId, secret.deployment.deployment_id, "source", SECRET)), false, "and not in the snapshot");
  const withSecret = await secret.run();
  assert.deepEqual([withSecret.ok, withSecret.failed, withSecret.problems], [true, null, []]);
  assert.equal(withSecret.steps.length, secret.entry.doctor.length);
  // the exclusion is what makes both sides agree: a launchRepo without it sees a different tree
  assert.equal((await secret.run({ launchRepo: { dir: secret.worktree, exclude: [] } })).failed, "revision");
});

test("P-3.8 same source.heads['.'] but a tracked file changed in the worktree after launch fails revision", async () => {
  const l = await launched();
  const since = dock.calls().length;
  const headBefore = git(l.worktree, "rev-parse", "HEAD");
  fs.appendFileSync(path.join(l.worktree, "app.mjs"), "// changed after launch\n");
  assert.equal(git(l.worktree, "rev-parse", "HEAD"), headBefore, "HEAD is unchanged");
  assert.equal(read(l.depFile).source.heads["."], l.revision, "the deployment's recorded head is still the requested revision");
  const result = await l.run();
  assert.equal(result.ok, false);
  assert.equal(result.failed, "revision");
  assert.deepEqual(result.steps, []);
  assertNoDrive(l, since);
});

test("Doctor refuses a deployment reached through another execution's symlink", async () => {
  const l = await launched();
  const other = uuid();
  const root = path.join(l.stateDir, "orbstack");
  fs.symlinkSync(path.join(root, l.executionId), path.join(root, other));
  const since = dock.calls().length;
  const result = await l.run({ executionId: other });
  assert.equal(result.failed, "ownership");
  assert.deepEqual(result.steps, []);
  assert.equal(dock.calls().length, since, "ownership was decided before any Docker call");
});
