// S03 step 5 (AC-3, runner level): the Doctor failures of step 2, reached through runFeature's test-only hooks.beforeDoctor, and the
// secret-file Launch of P-3.9. Direct `doctor` calls (P-3.1 to P-3.6, P-3.8) are step 2's test file.
// Test names that start with a pin id (P-3.n) are the pins the AC-3 check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { tmpRoot, write, read, git, recipeFor, installRecipe } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, commitBroken, FIXTURE_FEATURE, PROJECT_LABEL } from "./helpers/verification-map-fixture.mjs";
import { readExecution } from "../server/verification-map.mjs";
import { runFeature } from "../server/verification-run.mjs";

const root = tmpRoot("vmap-run-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const fresh = (opts = {}) => { const n = ++counter; return makeMapRepo(root, `repo-${n}`, { stateDir: path.join(root, `state-${n}`), ...opts }); };
const run = (h, extra = {}) => runFeature({ stateDir: h.stateDir, repo: h.repo, featureId: FIXTURE_FEATURE, ...extra });
const DRIVE_ARGV = /vmap\/drive\.mjs (drive|precondition|before|after|visible)\b/;
const depFile = (h, info) => path.join(h.stateDir, "orbstack", info.executionId, info.deployment.deployment_id, "deployment.json");
const approvedRecipe = (overrides = {}) => recipeFor({ compose: { services: { app: { build: { context: "." } } } }, services: ["app"], ...overrides });

// One run with a tamper hook: the classification, a record whose Drive never ran, and no `exec` of any Drive or evidence argv
async function tampered(h, expected, beforeDoctor, extra = {}) {
  const since = dock.calls().length;
  const result = await run(h, { ...extra, hooks: { beforeDoctor } });
  const record = readExecution(h.stateDir, h.repo, result.execution_id);
  assert.equal(result.classification, expected.classification);
  assert.equal(record.phases.doctor.ran, true);
  assert.equal(record.phases.doctor.ok, false);
  assert.ok(record.phases.doctor.steps.some((s) => s.name === `check:${expected.check}`), `the failed check is ${expected.check}`);
  assert.equal(record.phases.drive.ran, false, "Drive never ran");
  assert.equal(record.phases.evidence.ran, false, "no evidence step ran");
  const execs = dock.calls().slice(since).filter((c) => c.sub === "exec" && DRIVE_ARGV.test((c.argv ?? []).join(" ")));
  assert.deepEqual(execs, [], "no drive step was exec'd");
  assert.equal(record.control_execution_id, null);
  return { result, record };
}

test("P-3.7 through hooks.beforeDoctor, the Doctor failures classify as instance_mismatch, environment_blocked and procedure_drift and Drive never runs", async () => {
  dock.setControl({});

  // P-3.1: the deployment records another revision
  const a = fresh();
  await tampered(a, { classification: "instance_mismatch", check: "revision" }, (info) => {
    const file = depFile(a, info);
    const stored = read(file);
    stored.source.heads["."] = "0".repeat(40);
    write(file, stored);
  });

  // P-3.2: the container of the second listed service carries another project's label
  const otherProject = `specwf-${"b".repeat(32)}`;
  dock.setControl({ labelOverride: { db: otherProject } });
  try {
    const b = fresh({ services: ["app", "db"] });
    const { record } = await tampered(b, { classification: "instance_mismatch", check: "ownership" }, () => {});
    assert.match(record.phases.doctor.steps.find((s) => s.name === "check:ownership").reason, /db/);
  } finally {
    dock.setControl({});
  }

  // P-3.3: healthy containers, but the doctor step's expected line is absent
  dock.setControl({ exec: [{ when: "vmap/drive.mjs doctor", stdout: "fixture-helper: broken\n" }] });
  try {
    const c = fresh();
    const since = dock.calls().length;
    const result = await run(c, { hooks: { beforeDoctor: () => {} } });
    assert.equal(result.classification, "environment_blocked");
    const record = readExecution(c.stateDir, c.repo, result.execution_id);
    assert.equal(record.phases.doctor.ok, false);
    assert.equal(record.phases.doctor.steps.find((s) => s.name === "helper-ready").outcome, "blocked");
    assert.equal(record.phases.drive.ran, false);
    assert.deepEqual(dock.calls().slice(since).filter((x) => x.sub === "exec" && DRIVE_ARGV.test((x.argv ?? []).join(" "))), []);
  } finally {
    dock.setControl({});
  }

  // P-3.4: the approved recipe is re-approved with other bytes after launch
  const d = fresh();
  await tampered(d, { classification: "environment_blocked", check: "environment" }, () => {
    installRecipe(d.repo, d.stateDir, { recipe: approvedRecipe({ setup_cmds: ["true"] }) });
  });

  // P-3.5: a helper whose bytes at the run's revision are not the manifest's digest (the manifest follows the helper's newer version)
  const e = fresh();
  const r1 = git(e.repo, "rev-parse", "HEAD");
  commitBroken(e.repo, "procedure");
  const { record: helperRecord } = await tampered(e, { classification: "procedure_drift", check: "helpers" }, () => {}, { revision: r1 });
  assert.equal(helperRecord.revision, r1);

  // P-3.8: a tracked file in the worktree changes after launch (same HEAD, other content digest)
  const f = fresh();
  await tampered(f, { classification: "instance_mismatch", check: "revision" }, (info) => {
    fs.appendFileSync(path.join(info.worktree, "app.mjs"), "// changed after launch\n");
  });

  // two more ownership cases: deployment.json naming another project, and another execution's deployment.json copied over it
  const g = fresh();
  const ownershipRuns = [];
  ownershipRuns.push((await tampered(g, { classification: "instance_mismatch", check: "ownership" }, (info) => {
    const file = depFile(g, info);
    write(file, { ...read(file), project: `specwf-${crypto.randomBytes(16).toString("hex")}` });
  })).record);
  const earlier = await run(g);
  assert.equal(earlier.classification, "pass");
  const earlierRecord = readExecution(g.stateDir, g.repo, earlier.execution_id);
  const foreignCopy = path.join(g.stateDir, "orbstack", earlier.execution_id, earlierRecord.deployment.deployment_id, "deployment.json");
  const copied = read(foreignCopy);
  ownershipRuns.push((await tampered(g, { classification: "instance_mismatch", check: "ownership" }, (info) => {
    assert.notEqual(copied.deployment_id, info.deployment.deployment_id);
    write(depFile(g, info), copied);
  })).record);
  // Cleanup stops what it can prove is the execution's own. The two runs whose deployment.json was rewritten to name another project
  // are not provable, so their containers stay (reported as residual with reason ownership) and every other run's are gone.
  const left = dock.registry().containers.filter((c) => c.project !== null && !dock.registry().projects[c.project]?.foreign).map((c) => c.project);
  assert.deepEqual([...new Set(left)].sort(), ownershipRuns.map((r) => r.deployment.project).sort());
});

test("P-3.9 hooks.beforeDoctor finds the copied secret in the worktree and absent from the deployment's source, and the run is a pass", async () => {
  dock.setControl({});
  const h = fresh();
  // ignored by an untracked .gitignore: the recipe approves, while the worktree at the revision lacks that file and does not ignore it
  write(path.join(h.repo, ".gitignore"), ".env\n");
  write(path.join(h.repo, ".env"), "TOKEN=throwaway-secret-value\n");
  installRecipe(h.repo, h.stateDir, { recipe: approvedRecipe({ secret_files: [".env"] }) });
  assert.equal(git(h.repo, "status", "--porcelain").includes(".env"), false, "the operator checkout ignores .env");

  let seen = null;
  const result = await run(h, {
    hooks: {
      beforeDoctor: (info) => {
        const source = path.join(h.stateDir, "orbstack", info.executionId, info.deployment.deployment_id, "source");
        seen = {
          inWorktree: fs.existsSync(path.join(info.worktree, ".env")),
          inSource: fs.existsSync(path.join(source, ".env")),
          sourceHasFiles: fs.existsSync(path.join(source, "app.mjs")),
          excluded: info.launchRepo.exclude,
          worktree: info.worktree,
        };
      },
    },
  });
  assert.deepEqual({ inWorktree: seen.inWorktree, inSource: seen.inSource, sourceHasFiles: seen.sourceHasFiles }, { inWorktree: true, inSource: false, sourceHasFiles: true });
  assert.deepEqual(seen.excluded, [path.join(seen.worktree, ".env")], "the exclusion is the absolute path under the worktree");
  assert.equal(result.classification, "pass");
  const text = fs.readFileSync(result.record_path, "utf8");
  assert.equal(text.includes("throwaway-secret-value"), false, "the secret's value is not in the record");
  assert.ok(read(result.record_path).phases.launch.steps.some((s) => s.name === "secret:.env" && s.outcome === "verified"));
});
