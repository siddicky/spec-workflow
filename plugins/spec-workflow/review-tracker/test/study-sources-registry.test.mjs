// Pin P-8.1 (registry portion): every bin/study*.mjs file on disk is registered in server/experiment.mjs sources.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const binDir = path.resolve(here, "..", "bin");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-sources-"));
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const { captureExperiment } = await import("../server/experiment.mjs");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

test("P-8.1 every bin/study*.mjs file on disk is registered in server/experiment.mjs sources", () => {
  const studyFiles = fs.readdirSync(binDir).filter((f) => /^study.*\.mjs$/.test(f)).sort();
  assert.ok(studyFiles.length > 0, "expected bin/study*.mjs files on disk");

  const archiveRoot = path.join(tmpRoot, "archive");
  fs.mkdirSync(archiveRoot, { recursive: true });
  captureExperiment({ run_id: "r-sources", kind: "plan", status: "open", revision: 1, experiment: { root: archiveRoot } });

  const runDir = path.join(archiveRoot, "runs", "r-sources");
  const snapshotFiles = fs.readdirSync(runDir).filter((f) => f.endsWith(".json"));
  assert.equal(snapshotFiles.length, 1);
  const snapshot = JSON.parse(fs.readFileSync(path.join(runDir, snapshotFiles[0]), "utf8"));
  const sourceHashes = snapshot.runtime?.source_hashes;
  assert.ok(sourceHashes && typeof sourceHashes === "object");

  for (const file of studyFiles) {
    const key = `../bin/${file}`;
    assert.ok(Object.hasOwn(sourceHashes, key), `${key} missing from server/experiment.mjs sources`);
    assert.equal(sourceHashes[key], sha(fs.readFileSync(path.join(binDir, file))), `hash mismatch for ${key}`);
  }
});
