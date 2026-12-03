import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";

test("a successful bundle retains each receipt hash when output paths already share an inode", async (t) => {
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "verification-evidence-hardlink-"));
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const source = new Map([["a.txt", "first"], ["b.txt", "second"]]);
  const evidence = [...source.keys()].map((artifact_path, index) => ({
    name: `step-${index}`,
    service: "app",
    artifact_path,
  }));
  const receipts = evidence.map((step, index) => ({
    claim: `feature.${step.name}`,
    evidence_id: `E-${String(index).repeat(32)}`,
    outcome: "verified",
    artifact_path: step.artifact_path,
    artifact_sha256: hash(source.get(step.artifact_path)),
  }));

  try {
    const first = path.join(bundleDir, "step-0-a.txt");
    fs.writeFileSync(first, "previous bytes");
    fs.linkSync(first, path.join(bundleDir, "step-1-b.txt"));
    t.mock.method(childProcess, "execFile", (_command, args, _options, callback) => {
      callback(null, Buffer.from(source.get(args.at(-1))).toString("base64"));
    });
    syncBuiltinESMExports();

    const { collectArtifacts } = await import("../server/verification-evidence.mjs");
    const result = await collectArtifacts({
      stateDir: bundleDir,
      executionId: "execution",
      deployment: { deployment_id: "a".repeat(32) },
      feature: { id: "feature", evidence },
      receipts,
      bundleDir,
    });

    if (result.ok) {
      const bundle = JSON.parse(fs.readFileSync(path.join(bundleDir, "bundle.json"), "utf8"));
      assert.equal(bundle.artifacts.length, receipts.length);
      for (const [index, receipt] of receipts.entries()) {
        const artifact = bundle.artifacts.find((entry) => entry.step === evidence[index].name);
        assert.ok(artifact);
        assert.equal(hash(fs.readFileSync(path.join(bundleDir, artifact.saved_as))), receipt.artifact_sha256);
      }
    }
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(bundleDir, { recursive: true, force: true });
  }
});
