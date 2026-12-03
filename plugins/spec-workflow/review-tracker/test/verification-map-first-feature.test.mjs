// S03 step 8: the first real feature. The manifest entry of docs/verification-maps-first-feature.md (unchanged except for the
// helper digest) runs through runFeature on a fixture git repo that holds a copy of this checkout's server/ and verification/,
// with an approved one-service (`tracker`) recipe. The fake docker really runs each step's argv in the snapshot directory, so
// store.check hashes the real evidence.json. Names that start with a pin id (P-2.n) are the pins the AC-2 check requires.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, git, receiptsOf } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, writeMap, sha256 } from "./helpers/verification-map-fixture.mjs";
import { readExecution, readCleanup } from "../server/verification-map.mjs";
import { runFeature } from "../server/verification-run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER_DIR = path.join(HERE, "..");
const DOC = path.join(TRACKER_DIR, "..", "..", "..", "docs", "verification-maps-first-feature.md");
const HELPER_REL = "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs";
const FEATURE = "review-run-lifecycle";
const REL_TRACKER = "plugins/spec-workflow/review-tracker";

const root = tmpRoot("vmap-first-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

// the doc's one fenced json block: a complete manifest with the one feature
function docManifest() {
  const text = fs.readFileSync(DOC, "utf8");
  const blocks = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)];
  assert.equal(blocks.length, 1, "the doc holds exactly one json block");
  return JSON.parse(blocks[0][1]);
}

test("P-2.7 the review-run-lifecycle manifest of the doc, with the helper digest substituted, runs through runFeature with the fake docker and passes with verified tracker-json receipts and the saved evidence.json", async () => {
  dock.setControl({});
  const stateDir = path.join(root, "state");
  const h = makeMapRepo(root, "repo", { stateDir, services: ["tracker"], manifest: false });
  // this checkout's server (with its committed node_modules) and verification/ at this checkout's contents
  for (const dir of ["server", "verification"]) fs.cpSync(path.join(TRACKER_DIR, dir), path.join(h.repo, REL_TRACKER, dir), { recursive: true });
  git(h.repo, "add", ".");
  git(h.repo, "commit", "-qm", "review-tracker server and verification helper");

  // the manifest is the doc's, changed only in the helper digest
  const manifest = docManifest();
  assert.equal(manifest.features.length, 1);
  assert.equal(manifest.features[0].id, FEATURE);
  assert.equal(manifest.features[0].helpers.length, 1);
  assert.equal(manifest.features[0].helpers[0].path, HELPER_REL);
  assert.equal(manifest.features[0].helpers[0].sha256, "<sha256 at build head>");
  const digest = sha256(fs.readFileSync(path.join(TRACKER_DIR, "verification", "drive-review-run.mjs")));
  manifest.features[0].helpers[0].sha256 = digest;
  writeMap(h.repo, manifest, { docs: { [manifest.features[0].procedure_doc]: "# Review run lifecycle\n\nSee docs/verification-maps-first-feature.md.\n" } });

  const result = await runFeature({ stateDir, repo: h.repo, featureId: FEATURE });
  const record = readExecution(stateDir, h.repo, result.execution_id);
  assert.equal(result.classification, "pass", JSON.stringify(record.phases, null, 1));
  for (const name of ["launch", "doctor", "drive", "evidence"]) assert.equal(record.phases[name].ok, true, name);
  assert.deepEqual(readCleanup(stateDir, h.repo, result.execution_id).residual, []);

  const receipts = receiptsOf(stateDir, result.execution_id);
  const receiptOf = (step) => receipts.find((r) => r.claim === `${FEATURE}.${step}`);
  for (const step of ["tracker-json-before", "tracker-json-after"]) assert.equal(receiptOf(step)?.outcome, "verified", step);

  // the visible step's artifact is the evidence.json that drive created, and the bundle holds those very bytes
  const visible = receiptOf("run-id-visible");
  assert.equal(visible.outcome, "verified");
  const saved = record.artifacts.find((a) => a.step === "run-id-visible");
  assert.ok(saved, "the visible step's artifact is recorded");
  assert.equal(saved.artifact_path, ".vmap-review-run/evidence.json");
  const bytes = fs.readFileSync(path.join(result.bundle_dir, saved.saved_as));
  assert.equal(visible.artifact_sha256, sha256(bytes));
  assert.equal(saved.sha256, sha256(bytes));
  assert.match(JSON.parse(bytes.toString("utf8")).run_id, /^r-/);

  // the steps really ran in the snapshot, in the plan's order: before, precondition, drive, after, visible
  const ran = dock.calls().filter((c) => c.sub === "exec" && Array.isArray(c.argv) && c.argv.includes(HELPER_REL)).map((c) => c.argv[c.argv.indexOf(HELPER_REL) + 1]);
  assert.deepEqual(ran.filter((s) => s !== "doctor"), ["before", "precondition", "drive", "after", "visible"]);
  assert.equal(dock.violations().length, 0);
});
