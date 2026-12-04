// S03 step 5 (AC-7): the map and the environment recipe are approved independently. Through runFeature, featureStatus and the
// records. The CLI face (P-7.5) belongs to step 6.
// Test names that start with a pin id (P-7.n) are the pins the AC-7 check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { tmpRoot, write, read, recipeFor, installRecipe } from "./helpers/realign.mjs";
import {
  makeMapRepo, installVmapDocker, writeMap, mapFile, PROCEDURE_DOC, FIXTURE_FEATURE, RAW_SENTINEL,
} from "./helpers/verification-map-fixture.mjs";
import { approvedRecipe, recipePath } from "../server/environment.mjs";
import { loadMap, featureStatus, readExecution, validateExecution, mapStateDir } from "../server/verification-map.mjs";
import { runFeature } from "../server/verification-run.mjs";

const root = tmpRoot("vmap-independence-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const fresh = (opts = {}) => { const n = ++counter; return makeMapRepo(root, `repo-${n}`, { stateDir: path.join(root, `state-${n}`), ...opts }); };
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const run = (h, extra = {}) => runFeature({ stateDir: h.stateDir, repo: h.repo, featureId: FIXTURE_FEATURE, ...extra });
const creditFile = (h) => path.join(mapStateDir(h.stateDir, h.repo), "credit.json");
const approvalFiles = (h) => {
  const dir = path.join(h.stateDir, "environments");
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f))]) : [];
};
const sameRecipe = (overrides = {}) => recipeFor({ compose: { services: { app: { build: { context: "." } } } }, services: ["app"], ...overrides });
const creditRun = async (h) => {
  const r = await run(h, { approve: true, expect: loadMap(h.repo).features[0].sha256.slice(0, 8) });
  assert.equal(r.credited, true);
  return r;
};

test("P-7.1 changing and re-approving the recipe leaves credit.json byte-identical; the next run still executes, passes and records the change", async () => {
  dock.setControl({});
  const h = fresh();
  const first = await creditRun(h);
  const before = fs.readFileSync(creditFile(h));
  const oldHash = read(creditFile(h)).features[FIXTURE_FEATURE].environment_sha256;

  installRecipe(h.repo, h.stateDir, { recipe: sameRecipe({ setup_cmds: ["true"] }) });
  const newHash = approvedRecipe(h.stateDir, h.repo).sha256;
  assert.notEqual(newHash, oldHash);
  assert.deepEqual(fs.readFileSync(creditFile(h)), before, "re-approving the recipe does not touch credit.json");

  const since = dock.calls().length;
  const second = await run(h);
  assert.equal(second.classification, "pass");
  assert.equal(second.credited, false);
  assert.ok(dock.calls().slice(since).some((c) => c.sub === "up" && c.status === 0), "the run started a deployment");
  const record = readExecution(h.stateDir, h.repo, second.execution_id);
  assert.equal(record.environment_changed_since_credit, true);
  assert.equal(record.environment_sha256, newHash);
  assert.equal(readExecution(h.stateDir, h.repo, first.execution_id).environment_changed_since_credit, false);
  assert.deepEqual(fs.readFileSync(creditFile(h)), before, "credit.json stays byte-identical");
  assert.equal(featureStatus(h.stateDir, h.repo)[0].status, "credited", "the credit is still the feature's");
});

test("P-7.2 editing the manifest leaves the recipe's approval record byte-identical and the recipe approved", async () => {
  dock.setControl({});
  const h = fresh();
  await creditRun(h);
  const approval = approvalFiles(h);
  const approved = approvedRecipe(h.stateDir, h.repo);
  assert.equal(approved.approved, true);
  assert.equal(approval.length, 1);

  const map = read(mapFile(h.repo));
  map.features[0].title = "Create an item, edited";
  write(mapFile(h.repo), map);
  write(path.join(h.repo, ".spec-ralph/verification/features", `${FIXTURE_FEATURE}.md`), `${PROCEDURE_DOC}\nextra\n`);
  const result = await run(h, { approve: true, expect: loadMap(h.repo).features[0].sha256.slice(0, 8) });
  assert.equal(result.credited, true, "the edited feature was credited by its own run");

  assert.deepEqual(approvalFiles(h), approval, "the approval record is byte-identical");
  const after = approvedRecipe(h.stateDir, h.repo);
  assert.deepEqual({ approved: after.approved, sha256: after.sha256 }, { approved: true, sha256: approved.sha256 });
  assert.equal(fs.readFileSync(recipePath(h.repo), "utf8").length > 0, true);
});

// the canonical feature hash, implemented here and not imported: sorted-key JSON, the procedure doc's bytes, each helper's path:sha256
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}
function expectedFeatureHash(repo, feature) {
  const hash = crypto.createHash("sha256");
  hash.update(JSON.stringify(canonical(feature)));
  hash.update(fs.readFileSync(path.join(repo, ".spec-ralph/verification", feature.procedure_doc)));
  for (const helper of feature.helpers) hash.update(`${helper.path}:${helper.sha256}`);
  return hash.digest("hex");
}

test("P-7.3 every record carries the manifest's own sha256 and the canonical feature hash; another feature's edit changes only the map hash", async () => {
  dock.setControl({});
  const h = fresh();
  const map = read(mapFile(h.repo));
  const other = JSON.parse(JSON.stringify(map.features[0]));
  Object.assign(other, { id: "fixture-other", title: "Create another item", procedure_doc: "features/fixture-other.md", helpers: [], source_paths: ["app.mjs"] });
  map.features.push(other);
  writeMap(h.repo, map, { docs: { [`features/${FIXTURE_FEATURE}.md`]: PROCEDURE_DOC, "features/fixture-other.md": "# Another\n" } });

  const one = await run(h);
  const first = readExecution(h.stateDir, h.repo, one.execution_id);
  assert.equal(first.map_sha256, sha256(fs.readFileSync(mapFile(h.repo))));
  assert.equal(first.feature_sha256, expectedFeatureHash(h.repo, read(mapFile(h.repo)).features[0]));

  const edited = read(mapFile(h.repo));
  edited.features[1].title = "Create another item, edited";
  write(mapFile(h.repo), edited);
  const two = await run(h);
  const second = readExecution(h.stateDir, h.repo, two.execution_id);
  assert.equal(second.map_sha256, sha256(fs.readFileSync(mapFile(h.repo))));
  assert.notEqual(second.map_sha256, first.map_sha256);
  assert.equal(second.feature_sha256, first.feature_sha256, "the exercised feature is unchanged");
  assert.equal(second.feature_sha256, expectedFeatureHash(h.repo, edited.features[0]));

  // the environment hash is the one the store put in the receipts
  const dir = path.join(h.stateDir, "orbstack", one.execution_id);
  const receipts = fs.readdirSync(dir).filter((f) => /^E-/.test(f)).map((f) => read(path.join(dir, f)));
  assert.ok(receipts.length > 0);
  for (const receipt of receipts) assert.equal(receipt.environment_sha256, first.environment_sha256);
  assert.equal(first.environment_sha256, approvedRecipe(h.stateDir, h.repo).sha256);
  // and no record or bundle carries raw output
  assert.equal(fs.readFileSync(one.record_path, "utf8").includes(RAW_SENTINEL), false);
});

test("P-7.4 an unapproved recipe and an absent recipe each persist a finished environment_blocked record, start no deployment and change no credit", async () => {
  dock.setControl({});
  const h = fresh();
  await creditRun(h);
  const credit = fs.readFileSync(creditFile(h));
  const recipeFile = recipePath(h.repo);
  const approvedBytes = fs.readFileSync(recipeFile);

  const cases = [
    ["unapproved", () => fs.appendFileSync(recipeFile, "\n")],
    ["absent", () => fs.rmSync(recipeFile)],
  ];
  for (const [name, break_] of cases) {
    break_();
    assert.equal(approvedRecipe(h.stateDir, h.repo).approved, false, name);
    const since = dock.calls().length;
    const result = await run(h, { approve: true, expect: loadMap(h.repo).features[0].sha256.slice(0, 8) });
    assert.equal(result.classification, "environment_blocked", name);
    assert.equal(result.credited, false, name);
    const record = readExecution(h.stateDir, h.repo, result.execution_id);
    assert.deepEqual(validateExecution(record), [], name);
    assert.equal(record.status, "finished", name);
    assert.equal(record.environment_sha256, null, name);
    assert.equal(record.deployment, null, name);
    assert.equal(record.worktree, null, name);
    for (const phase of Object.values(record.phases)) assert.deepEqual(phase, { ran: false }, name);
    assert.deepEqual(dock.calls().slice(since), [], `${name}: no docker call at all`);
    assert.equal(fs.existsSync(path.join(h.stateDir, "orbstack", result.execution_id)), false, `${name}: no deployment directory`);
    assert.deepEqual(fs.readFileSync(creditFile(h)), credit, `${name}: credit.json is byte-identical`);
    fs.writeFileSync(recipeFile, approvedBytes);
  }
});
