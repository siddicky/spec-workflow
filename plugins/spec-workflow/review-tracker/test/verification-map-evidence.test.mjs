// S03 step 3: evidence steps (visible and two-sided side effects) and artifact collection, on a deployment started through
// deploymentStore with the stateful fake docker, whose `exec` really runs the fixture helper.
// Test names that start with a pin id (P-4.n) are the pins the AC-4 check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpRoot, write, git } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, commitBroken, HELPER_PATH, FIXTURE_FEATURE, FIXTURE_ITEM, RAW_SENTINEL, sha256 } from "./helpers/verification-map-fixture.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { approvedRecipe } from "../server/environment.mjs";
import { loadMap } from "../server/verification-map.mjs";
import { runEvidence, collectArtifacts } from "../server/verification-evidence.mjs";

const root = tmpRoot("vmap-evidence-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const claimOf = (step) => `${FIXTURE_FEATURE}.${step.name}`;

// A launched deployment at the repo's HEAD (commit any R2 first, or seed files in `prepare`, which sees the worktree), plus
// `drive()`: the feature's drive steps through store.check, as the runner does between the two evidence phases.
async function launched({ prepare, breakWith } = {}) {
  const n = ++counter;
  const h = makeMapRepo(root, `repo-${n}`, { stateDir: path.join(root, `state-${n}`) });
  if (breakWith) commitBroken(h.repo, breakWith);
  const worktree = path.join(root, `wt-${n}`);
  git(h.repo, "worktree", "add", "--detach", worktree, "HEAD");
  const dir = fs.realpathSync(worktree);
  prepare?.(dir);
  const store = deploymentStore(h.stateDir);
  const executionId = `i-${crypto.randomUUID()}`;
  const approved = approvedRecipe(h.stateDir, h.repo);
  const deployment = await store.start(executionId, { key: "verification-map", repos: [{ dir, exclude: [] }] },
    { approved: { compose: approved.recipe.compose, services: approved.recipe.services, environment_sha256: approved.sha256 } });
  assert.equal(deployment.status, "ready");
  const entry = loadMap(h.repo).features.find((f) => f.id === FIXTURE_FEATURE).entry;
  const bundleDir = path.join(root, `bundle-${n}`);
  const base = { stateDir: h.stateDir, repo: h.repo, executionId, deployment, feature: entry, store, bundleDir };
  const drive = async () => {
    const out = [];
    for (const s of entry.drive) {
      out.push(await store.check(executionId, { deployment_id: deployment.deployment_id, claim: claimOf(s), service: s.service, argv: s.argv, expected: s.expected, observation: s.observation }));
    }
    return out;
  };
  const receiptFiles = () => fs.readdirSync(path.join(h.stateDir, "orbstack", executionId)).filter((f) => /^E-.*\.json$/.test(f));
  return { ...h, worktree: dir, store, executionId, deployment, entry, bundleDir, base, drive, receiptFiles };
}

// the whole sequence the runner will follow: before, Drive, after, collect
async function sequence(l) {
  const before = await runEvidence({ ...l.base, phase: "before" });
  const drive = await l.drive();
  const after = await runEvidence({ ...l.base, phase: "after" });
  const collected = await collectArtifacts({ ...l.base, receipts: [...before.receipts, ...after.receipts] });
  return { before, drive, after, collected };
}

test("P-4.1 a passing run has a verified receipt for every visible step and for both the before and the after step of every side_effect effect, and the before receipt was finished before the first drive receipt", async () => {
  const l = await launched();
  const since = dock.calls().length;
  const s = await sequence(l);
  assert.deepEqual(s.before.problems, []);
  assert.deepEqual(s.after.problems, []);
  assert.equal(s.before.ok && s.after.ok && s.collected.ok, true);
  const verified = [...s.before.receipts, ...s.after.receipts];
  // every evidence step of the manifest has a verified receipt, so both sides of `item-file` and the visible step are covered
  for (const step of l.entry.evidence) {
    const r = verified.find((x) => x.claim === claimOf(step));
    assert.ok(r, `a receipt for ${step.name}`);
    assert.equal(r.outcome, "verified", step.name);
  }
  assert.deepEqual(s.before.steps.map((x) => x.name), ["item-file-before"], "the before phase runs only the before steps");
  assert.deepEqual(s.after.steps.map((x) => x.name), ["item-file-after", "item-visible"], "the after phase runs only the after steps");
  // the before receipt finished before the first drive receipt, by receipt time and by the order the container saw the calls
  const beforeReceipt = s.before.receipts[0];
  assert.ok(Date.parse(beforeReceipt.finished_at) <= Date.parse(s.drive[0].finished_at));
  const execs = dock.calls().slice(since).filter((c) => c.sub === "exec").map((c) => (c.argv ?? []).join(" "));
  const at = (re) => execs.findIndex((a) => re.test(a));
  assert.ok(at(/drive\.mjs before\b/) >= 0 && at(/drive\.mjs drive\b/) > at(/drive\.mjs before\b/), "before ran ahead of drive");
  assert.ok(at(/drive\.mjs after\b/) > at(/drive\.mjs drive\b/), "after ran behind drive");
});

test("P-4.2 each declared artifact is saved under the bundle dir, and its host sha256 equals the receipt's artifact_sha256", async () => {
  const l = await launched();
  const s = await sequence(l);
  assert.equal(s.collected.ok, true, s.collected.problems.join("\n"));
  const visible = s.after.receipts.find((r) => r.claim === `${FIXTURE_FEATURE}.item-visible`);
  assert.equal(visible.artifact_path, `.data/${FIXTURE_ITEM}.json`);
  assert.equal(s.collected.artifacts.length, 1);
  const [artifact] = s.collected.artifacts;
  assert.equal(artifact.saved_as, `item-visible-${FIXTURE_ITEM}.json`);
  const saved = fs.readFileSync(path.join(l.bundleDir, artifact.saved_as));
  assert.equal(saved.toString(), JSON.stringify({ name: FIXTURE_ITEM }) + "\n", "the bytes the app wrote");
  assert.equal(sha256(saved), visible.artifact_sha256);
  assert.equal(artifact.sha256, visible.artifact_sha256);
  const bundle = JSON.parse(fs.readFileSync(path.join(l.bundleDir, "bundle.json"), "utf8"));
  assert.deepEqual(bundle, {
    execution_id: l.executionId,
    receipts: [...s.before.receipts, ...s.after.receipts].map((r) => r.evidence_id),
    artifacts: [{ step: "item-visible", artifact_path: `.data/${FIXTURE_ITEM}.json`, sha256: visible.artifact_sha256, saved_as: `item-visible-${FIXTURE_ITEM}.json` }],
  });
  // the copy goes through `compose exec -T <service> base64 -- <path>` against this deployment's project
  const copy = dock.calls().filter((c) => c.sub === "exec" && (c.argv ?? [])[0] === "base64");
  assert.ok(copy.length >= 1);
  assert.deepEqual(copy.at(-1).argv, ["base64", "--", `.data/${FIXTURE_ITEM}.json`]);

  // bytes that differ from the receipt's hash fail the step, and the mismatching file is not left in the bundle
  const other = path.join(root, `bundle-mismatch-${counter}`);
  dock.setControl({ exec: [{ when: "base64 -- ", stdout: Buffer.from("not what the app wrote").toString("base64") + "\n" }] });
  try {
    const bad = await collectArtifacts({ ...l.base, bundleDir: other, receipts: s.after.receipts });
    assert.equal(bad.ok, false);
    assert.match(bad.problems.join("\n"), /item-visible/);
    assert.deepEqual(bad.artifacts, []);
    assert.equal(fs.existsSync(path.join(other, `item-visible-${FIXTURE_ITEM}.json`)), false);
  } finally {
    dock.setControl({});
  }
});

test("P-4.3 an R2 where drive prints created x but writes no .data/x.json fails the after side-effect step, and the run is not pass", async () => {
  const l = await launched({ breakWith: "silent" });
  const s = await sequence(l);
  assert.equal(s.before.ok, true, "the item did not exist before Drive");
  assert.equal(s.drive.every((r) => r.outcome === "verified"), true, "Drive itself saw `created x`");
  assert.equal(s.after.ok, false);
  const after = s.after.steps.find((x) => x.name === "item-file-after");
  assert.notEqual(after.outcome, "verified");
  assert.match(s.after.problems.join("\n"), /item-file-after/);
  const visible = s.after.steps.find((x) => x.name === "item-visible");
  assert.notEqual(visible.outcome, "verified", "nothing visible either");
  assert.equal(s.collected.ok && s.before.ok && s.after.ok, false);
  assert.deepEqual(s.collected.artifacts, []);
});

test("P-4.4 a fixture whose side effect already exists before Drive (seeded .data/x.json) fails the before step, and the run is not pass", async () => {
  const l = await launched({ prepare: (dir) => write(path.join(dir, ".data", `${FIXTURE_ITEM}.json`), JSON.stringify({ name: FIXTURE_ITEM }) + "\n") });
  const s = await sequence(l);
  assert.equal(s.before.ok, false);
  assert.notEqual(s.before.steps[0].outcome, "verified");
  assert.match(s.before.problems.join("\n"), /item-file-before/);
  // an implementation that checked only `after` would pass here: the after side is satisfied by the seeded file
  assert.equal(s.after.ok, true, "the after step alone cannot tell a seeded file from a created one");
  assert.equal(s.before.ok && s.after.ok, false, "the run is not a pass");
});

test("P-4.5 no file under the bundle dir or the execution record contains the fixture's stdout marker line RAW-OUTPUT-SENTINEL, which the helper prints on every call but no step expects", async () => {
  const l = await launched();
  // the helper really prints the marker on every call (so its absence below is the code's doing, not the fixture's)
  const direct = spawnSync("node", [HELPER_PATH, "before"], { cwd: l.worktree, encoding: "utf8" });
  assert.ok(direct.stdout.split("\n").includes(RAW_SENTINEL));
  const s = await sequence(l);
  assert.equal(s.collected.ok, true);
  const files = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name)) : [];
  const scanned = [
    ...files(l.bundleDir),
    // the receipts the store wrote and any execution or evidence record under this repo's map state (never the snapshot, which holds the helper's source)
    ...l.receiptFiles().map((f) => path.join(l.stateDir, "orbstack", l.executionId, f)),
    ...files(path.join(l.stateDir, "verification-maps")),
  ];
  assert.ok(scanned.length >= 4, "the bundle and the receipts were scanned");
  for (const file of scanned) assert.equal(fs.readFileSync(file, "utf8").includes(RAW_SENTINEL), false, `${file} holds raw output`);
});

test("P-4.6 an evidence step that declares artifact_path for a file it creates itself is blocked (store.check finds no file to hash before the step), and the run is not pass", async () => {
  const l = await launched();
  const made = ".data/made.txt";
  const creating = {
    name: "item-made", service: "app", argv: ["sh", "-c", `mkdir -p .data && echo made > ${made} && echo item made`],
    expected: "item made", observation: "the step makes its own artifact", kind: "visible", phase: "after", artifact_path: made,
  };
  const feature = { ...l.entry, evidence: [...l.entry.evidence, creating] };
  await sequence(l);
  const r = await runEvidence({ ...l.base, feature, phase: "after" });
  const step = r.steps.find((x) => x.name === "item-made");
  assert.equal(step.outcome, "blocked");
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /item-made/);
  const receipt = r.receipts.find((x) => x.claim === claimOf(creating));
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.artifact_sha256, undefined, "no hash was taken");
  const collected = await collectArtifacts({ ...l.base, feature, bundleDir: path.join(root, `bundle-made-${counter}`), receipts: r.receipts });
  assert.equal(collected.artifacts.some((a) => a.step === "item-made"), false, "a blocked step's artifact is not collected");
});
