import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";

test("a failed artifact readback keeps its error message out of bundle.json", async (t) => {
  const value = "fixture-bare-readback-value-5c91e2a7";
  const bundleDir = path.resolve("bundle");
  const saved = new Map();
  const bytes = Buffer.from("fixture artifact");
  const artifact = path.join(bundleDir, "first-a.txt");
  const read = fs.readFileSync.bind(fs);

  t.mock.method(childProcess, "execFile", (_cmd, _args, _opts, callback) => {
    callback(null, bytes.toString("base64"));
  });
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "rmSync", (file) => saved.delete(file));
  t.mock.method(fs, "writeFileSync", (file, data) => {
    saved.set(file, data);
  });
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (typeof file !== "string" || path.dirname(file) !== bundleDir) return read(file, ...args);
    if (file === artifact) throw Object.assign(new Error(`EACCES: ${value}`), { code: "EACCES" });
    if (saved.has(file)) return saved.get(file);
    throw Object.assign(new Error(`missing ${file}`), { code: "ENOENT" });
  });
  syncBuiltinESMExports();

  try {
    const { collectArtifacts } = await import("../server/verification-evidence.mjs");
    const evidence = [{ name: "first", service: "app", artifact_path: "a.txt" }];
    const hash = createHash("sha256").update(bytes).digest("hex");
    const receipts = [{
      claim: "feature.first",
      evidence_id: `E-${"0".repeat(32)}`,
      outcome: "verified",
      artifact_path: "a.txt",
      artifact_sha256: hash,
    }];
    const result = await collectArtifacts({
      stateDir: "state",
      executionId: "execution",
      deployment: { deployment_id: "a".repeat(32) },
      feature: { id: "feature", evidence },
      receipts,
      bundleDir,
    });

    assert.equal(result.ok, false, "an unreadable artifact cannot satisfy its receipt");
    assert.equal(result.bundle.artifacts[0].status, "failed");
    const savedBundle = String(saved.get(path.join(bundleDir, "bundle.json")));
    assert.ok(savedBundle.includes('"status": "failed"'), "bundle.json records the failed entry");
    assert.equal(savedBundle.includes(value), false, "bundle.json contains the readback error message");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
