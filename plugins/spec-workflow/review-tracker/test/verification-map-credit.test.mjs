// S03 step 5 (AC-5): credit comes only from a passing, fully cleaned-up run of the feature's exact current procedure, through
// runFeature and the files it writes. The CLI faces (P-5.7) belong to step 6.
// Test names that start with a pin id (P-5.n) are the pins the AC-5 check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, write, read, git } from "./helpers/realign.mjs";
import {
  makeMapRepo, installVmapDocker, commitBroken, writeMap, mapFile, sha256, PROCEDURE_DOC, FIXTURE_FEATURE, HELPER_PATH,
} from "./helpers/verification-map-fixture.mjs";
import { loadMap, featureStatus, readExecution, readCleanup, mapStateDir } from "../server/verification-map.mjs";
import { runFeature } from "../server/verification-run.mjs";

const root = tmpRoot("vmap-credit-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const fresh = (opts = {}) => { const n = ++counter; return makeMapRepo(root, `repo-${n}`, { stateDir: path.join(root, `state-${n}`), ...opts }); };
const hashOf = (h, id = FIXTURE_FEATURE) => loadMap(h.repo).features.find((f) => f.id === id).sha256;
const run = (h, extra = {}) => runFeature({ stateDir: h.stateDir, repo: h.repo, featureId: FIXTURE_FEATURE, ...extra });
const creditFile = (h) => path.join(mapStateDir(h.stateDir, h.repo), "credit.json");
const creditBytes = (h) => (fs.existsSync(creditFile(h)) ? fs.readFileSync(creditFile(h)) : null);
const statusOf = (h, id = FIXTURE_FEATURE) => featureStatus(h.stateDir, h.repo).find((r) => r.id === id).status;

// the fixture feature plus a second one (its own id and doc, no helpers) so a change to one can be told from the other
const OTHER = "fixture-other";
function twoFeatures(h) {
  const map = read(mapFile(h.repo));
  const other = JSON.parse(JSON.stringify(map.features[0]));
  Object.assign(other, { id: OTHER, title: "Create another item", procedure_doc: `features/${OTHER}.md`, helpers: [], source_paths: ["app.mjs"] });
  map.features.push(other);
  writeMap(h.repo, map, { docs: { [`features/${FIXTURE_FEATURE}.md`]: PROCEDURE_DOC, [`features/${OTHER}.md`]: "# Another item\n" } });
}

test("P-5.1 a feature with no execution is draft, and a failing run with approve leaves credit.json absent and credited false", async () => {
  dock.setControl({});
  const h = fresh();
  assert.equal(statusOf(h), "draft");
  commitBroken(h.repo, "product");
  const result = await run(h, { approve: true, expect: hashOf(h).slice(0, 8) });
  assert.notEqual(result.classification, "pass");
  assert.equal(result.credited, false);
  assert.equal(fs.existsSync(creditFile(h)), false);
  assert.equal(statusOf(h), "draft");
});

test("P-5.2 approve with the feature's hash prefix after a passing run writes credit equal to the record's", async () => {
  dock.setControl({});
  const h = fresh();
  const hash = hashOf(h);
  const result = await run(h, { approve: true, expect: hash.slice(0, 8) });
  assert.equal(result.classification, "pass");
  assert.equal(result.credited, true);
  const record = readExecution(h.stateDir, h.repo, result.execution_id);
  assert.equal(record.status, "finished");
  const credit = read(creditFile(h));
  const entry = credit.features[FIXTURE_FEATURE];
  assert.deepEqual(
    { feature_sha256: entry.feature_sha256, execution_id: entry.execution_id, revision: entry.revision, environment_sha256: entry.environment_sha256 },
    { feature_sha256: record.feature_sha256, execution_id: record.execution_id, revision: record.revision, environment_sha256: record.environment_sha256 },
  );
  assert.equal(entry.feature_sha256, hash);
  assert.equal(entry.revision, git(h.repo, "rev-parse", "HEAD"));
  assert.deepEqual(readCleanup(h.stateDir, h.repo, result.execution_id).residual, []);
  assert.equal(statusOf(h), "credited");
});

test("P-5.3 editing a feature's entry, its procedure doc or one of its helpers makes it draft while the other feature stays credited with a byte-identical entry", async () => {
  dock.setControl({});
  const h = fresh();
  twoFeatures(h);
  for (const id of [FIXTURE_FEATURE, OTHER]) {
    const r = await run(h, { featureId: id, approve: true, expect: hashOf(h, id).slice(0, 8) });
    assert.equal(r.credited, true, id);
  }
  const otherEntry = JSON.stringify(read(creditFile(h)).features[OTHER]);
  assert.deepEqual([statusOf(h), statusOf(h, OTHER)], ["credited", "credited"]);

  // 1. the entry
  const original = read(mapFile(h.repo));
  const edited = JSON.parse(JSON.stringify(original));
  edited.features[0].title = "Create an item, edited";
  write(mapFile(h.repo), edited);
  assert.deepEqual([statusOf(h), statusOf(h, OTHER)], ["draft", "credited"]);
  assert.equal(JSON.stringify(read(creditFile(h)).features[OTHER]), otherEntry);
  write(mapFile(h.repo), original);
  assert.equal(statusOf(h), "credited");

  // 2. the procedure doc
  fs.appendFileSync(path.join(h.repo, ".spec-ralph/verification", `features/${FIXTURE_FEATURE}.md`), "one more line\n");
  assert.deepEqual([statusOf(h), statusOf(h, OTHER)], ["draft", "credited"]);
  write(path.join(h.repo, ".spec-ralph/verification", `features/${FIXTURE_FEATURE}.md`), PROCEDURE_DOC);
  assert.equal(statusOf(h), "credited");

  // 3. a helper (tracked file and its manifest digest)
  fs.appendFileSync(path.join(h.repo, HELPER_PATH), "// edited\n");
  git(h.repo, "commit", "-qam", "edit helper");
  const map = read(mapFile(h.repo));
  map.features[0].helpers[0].sha256 = sha256(fs.readFileSync(path.join(h.repo, HELPER_PATH)));
  write(mapFile(h.repo), map);
  assert.deepEqual(loadMap(h.repo).problems, []);
  assert.deepEqual([statusOf(h), statusOf(h, OTHER)], ["draft", "credited"]);
  assert.equal(JSON.stringify(read(creditFile(h)).features[OTHER]), otherEntry);
});

test("P-5.4 approve with a prefix of an older feature hash writes nothing", async () => {
  dock.setControl({});
  const h = fresh();
  const older = hashOf(h);
  const map = read(mapFile(h.repo));
  map.features[0].title = "Create an item, edited";
  write(mapFile(h.repo), map);
  const current = hashOf(h);
  assert.notEqual(older, current);
  const stale = await run(h, { approve: true, expect: older.slice(0, 8) });
  assert.equal(stale.classification, "pass", "the run itself passed");
  assert.equal(stale.credited, false);
  assert.equal(fs.existsSync(creditFile(h)), false);
  // a prefix shorter than 8 characters and no prefix at all are refused too
  assert.equal((await run(h, { approve: true, expect: current.slice(0, 7) })).credited, false);
  assert.equal((await run(h, { approve: true })).credited, false);
  assert.equal(fs.existsSync(creditFile(h)), false);
  // the right prefix credits
  assert.equal((await run(h, { approve: true, expect: current.slice(0, 8) })).credited, true);
});

test("P-5.5 a run whose map file is edited between its start and the credit step writes no credit", async () => {
  dock.setControl({});
  const h = fresh();
  twoFeatures(h);
  // an edit of another feature: this feature's own hash is unchanged, but the map the run started with is not the map now
  const other = await run(h, {
    approve: true, expect: hashOf(h).slice(0, 8),
    hooks: { beforeDoctor: () => { const m = read(mapFile(h.repo)); m.features[1].title = "edited mid-run"; write(mapFile(h.repo), m); } },
  });
  assert.equal(other.classification, "pass");
  assert.equal(other.credited, false);
  assert.equal(fs.existsSync(creditFile(h)), false);
  // an edit of the run's own feature
  const own = await run(h, {
    approve: true, expect: hashOf(h).slice(0, 8),
    hooks: { beforeDoctor: () => { const m = read(mapFile(h.repo)); m.features[0].title = "edited mid-run"; write(mapFile(h.repo), m); } },
  });
  assert.equal(own.credited, false);
  assert.equal(fs.existsSync(creditFile(h)), false);
  // untouched, the same call credits
  assert.equal((await run(h, { approve: true, expect: hashOf(h).slice(0, 8) })).credited, true);
});

test("P-5.6 a run whose every step passes but whose Cleanup leaves a volume is not credited", async () => {
  dock.setControl({ leave: ["volume"] });
  try {
    const h = fresh();
    const result = await run(h, { approve: true, expect: hashOf(h).slice(0, 8) });
    assert.equal(result.classification, "pass");
    assert.equal(result.credited, false);
    const cleanup = readCleanup(h.stateDir, h.repo, result.execution_id);
    assert.equal(cleanup.ok, false);
    assert.ok(cleanup.residual.some((r) => r.kind === "volume"), "the volume is reported as residual");
    assert.equal(fs.existsSync(creditFile(h)), false);
    assert.equal(statusOf(h), "draft");
  } finally {
    dock.setControl({});
  }
});

test("P-5.8 a run without approve on a passing draft returns credited false and writes no credit.json", async () => {
  dock.setControl({});
  const h = fresh();
  const result = await run(h);
  assert.equal(result.classification, "pass");
  assert.equal(result.credited, false);
  assert.equal(creditBytes(h), null);
  assert.equal(statusOf(h), "draft");
  // an expect without approve credits nothing either
  assert.equal((await run(h, { expect: hashOf(h).slice(0, 8) })).credited, false);
  assert.equal(creditBytes(h), null);
});
