import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import path from "node:path";

test("each verified artifact retains its receipt hash when generated filenames collide", async (t) => {
  const source = new Map([["out/b-c.txt", "first"], ["out/c.txt", "second"]]);
  const saved = new Map();
  t.mock.method(childProcess, "execFile", (_command, args, _options, callback) => {
    callback(null, { stdout: Buffer.from(source.get(args.at(-1))).toString("base64") });
  });
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, bytes) => saved.set(file, bytes));
  // Writes are mocked, so the final readback must be served from the same in-memory files.
  const read = fs.readFileSync.bind(fs);
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (saved.has(file)) return saved.get(file);
    return read(file, ...args);
  });
  syncBuiltinESMExports();

  try {
    const { collectArtifacts } = await import("../server/verification-evidence.mjs");
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const evidence = [
      { name: "a", service: "app", artifact_path: "out/b-c.txt" },
      { name: "a-b", service: "app", artifact_path: "out/c.txt" },
    ];
    const receipts = evidence.map((step, index) => ({
      claim: `feature.${step.name}`,
      evidence_id: `E-${String(index).repeat(32)}`,
      outcome: "verified",
      artifact_path: step.artifact_path,
      artifact_sha256: hash(source.get(step.artifact_path)),
    }));
    const bundleDir = "bundle";
    const result = await collectArtifacts({
      stateDir: "state",
      executionId: "execution",
      deployment: { deployment_id: "a".repeat(32) },
      feature: { id: "feature", evidence },
      receipts,
      bundleDir,
    });

    assert.equal(result.ok, true);
    const bundle = JSON.parse(saved.get(path.join(bundleDir, "bundle.json")));
    assert.equal(bundle.artifacts.length, receipts.length);
    for (const [index, receipt] of receipts.entries()) {
      const artifact = bundle.artifacts.find((entry) => entry.step === evidence[index].name);
      assert.ok(artifact);
      assert.equal(hash(saved.get(path.join(bundleDir, artifact.saved_as))), receipt.artifact_sha256, artifact.step);
    }
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
