import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";

test("a failed readback retains the artifact entry in the bundle", async (t) => {
  const bundleDir = path.resolve("bundle");
  const saved = new Map();
  const bytes = Buffer.from("fixture artifact");
  const first = path.join(bundleDir, "first-a.txt");
  const second = path.join(bundleDir, "second-b.txt");
  const read = fs.readFileSync.bind(fs);

  t.mock.method(childProcess, "execFile", (_cmd, _args, _opts, callback) => {
    callback(null, bytes.toString("base64"));
  });
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "rmSync", (file) => saved.delete(file));
  t.mock.method(fs, "writeFileSync", (file, data) => {
    saved.set(file, data);
    if (file === second) saved.delete(first);
  });
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (typeof file !== "string" || path.dirname(file) !== bundleDir) {
      return read(file, ...args);
    }
    if (saved.has(file)) return saved.get(file);
    throw Object.assign(new Error(`missing ${file}`), { code: "ENOENT" });
  });
  syncBuiltinESMExports();

  try {
    const { collectArtifacts } = await import("../server/verification-evidence.mjs");
    const evidence = [
      { name: "first", service: "app", artifact_path: "a.txt" },
      { name: "second", service: "app", artifact_path: "b.txt" },
    ];
    const hash = createHash("sha256").update(bytes).digest("hex");
    const receipts = evidence.map((step, index) => ({
      claim: `feature.${step.name}`,
      evidence_id: `E-${String(index).repeat(32)}`,
      outcome: "verified",
      artifact_path: step.artifact_path,
      artifact_sha256: hash,
    }));

    const result = await collectArtifacts({
      stateDir: "state",
      executionId: "execution",
      deployment: { deployment_id: "a".repeat(32) },
      feature: { id: "feature", evidence },
      receipts,
      bundleDir,
    });

    assert.equal(result.ok, false);
    assert.match(result.problems.join("\n"), /first/);
    const bundle = JSON.parse(saved.get(path.join(bundleDir, "bundle.json")));
    assert.ok(
      bundle.artifacts.some((artifact) => artifact.step === "first"),
      "the bundle must retain the entry that failed readback",
    );
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
