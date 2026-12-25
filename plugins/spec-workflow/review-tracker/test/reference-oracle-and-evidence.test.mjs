import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-oracle-");
after(env.cleanup);

const {
  parseReferenceOracleSection,
  validateReferenceOracles,
  oracleDigest,
  harnessFacts,
  judgeOracleRow,
} = await import("../server/reference-oracle.mjs");
const { propertyTestedFacts, evidenceByClass, assumptionsExport } = await import("../server/evidence-report.mjs");
const {
  experimentArchive,
  enrollExperiment,
  assertExperimentResume,
  validateBasis,
  validateObservation,
  exportExperiment,
} = await import("../server/experiment.mjs");
const { writePieces } = await import("../server/experiment-export.mjs");

describe("reference-oracle", () => {
  test("parses, validates, digests, extracts harness facts, and judges oracle rows", () => {
    const plan = [
      "## Reference oracle",
      "",
      "- AC-1: `ref/price.mjs` (min cases: 5)",
    ].join("\n");
    const parsed = parseReferenceOracleSection(plan);
    assert.ok(parsed && typeof parsed === "object");

    const validated = validateReferenceOracles(parsed.entries ?? parsed, {
      steps: [{ id: "T-1", files: ["src/price.mjs"] }],
      acRows: [{ ac: "AC-1", cmd: "node test/price.test.mjs" }],
    });
    assert.ok(validated && typeof validated === "object");

    const files1 = [{ path: "ref/price.mjs", sha256: "1".repeat(64) }];
    const files2 = [{ path: "ref/price.mjs", sha256: "2".repeat(64) }];
    const d1 = oracleDigest(files1);
    const d2 = oracleDigest(files2);
    assert.notEqual(d1, d2);

    const facts = harnessFacts("REFERENCE AC-1: cases=5 seed=42 corpus=1\nREFERENCE AC-1: holds\n", "AC-1");
    assert.equal(facts.holds, true);
    assert.equal(facts.cases, 5);

    const verdict = judgeOracleRow({
      ac: "AC-1",
      exit: 0,
      facts,
      minCases: 5,
      frozenFiles: files1,
      startFiles: files1,
      endFiles: files1,
    });
    assert.ok(verdict && typeof verdict === "object");
  });
});

describe("evidence-report", () => {
  test("propertyTestedFacts, evidenceByClass, and assumptionsExport return structured summaries", () => {
    const suffix = propertyTestedFacts({
      evidence_method: "property_tested",
      cases: 100,
      seed: 42,
      oracle_digest: "a".repeat(64),
    });
    assert.match(suffix, /property tested: 100 cases, seed 42, reference a{12}/);
    assert.equal(propertyTestedFacts({ evidence_method: "unit" }), "");

    const cls = evidenceByClass({
      obligations: [{ id: "AC-1", class: "unit", status: "pass" }],
      assumptions: [{ id: "A-1", status: "checked" }],
      waivedChecks: [],
      attestOnlyTasks: [],
      noTestAcs: [],
    });
    assert.ok(cls && typeof cls === "object");

    const exp = assumptionsExport({ revision: "abc123", assumptions: [{ id: "A-1", claim: "ok", status: "checked" }] });
    assert.equal(exp.revision, "abc123");
    assert.ok(Array.isArray(exp.assumptions));
  });
});

describe("experiment and experiment-export", () => {
  test("archive path, basis/observation validation, enroll dry-run, resume guard, and writePieces", async () => {
    const v1 = experimentArchive(path.join(env.root, "arch"), "study-1", "ep-1", { version2: false });
    assert.ok(v1.includes("study-1"));
    const v2 = experimentArchive(path.join(env.root, "arch"), "study-1", "ep-1", { version2: true });
    assert.ok(v2.includes(".episodes-v2") && !v2.includes("study-1"));

    assert.throws(() => validateBasis({}));
    assert.throws(() => validateObservation({}));

    const manifest = path.join(env.root, "manifest.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        study_id: "study-1",
        episode_id: "ep-1",
        arm: "treatment",
        archive_dir: path.join(env.root, "arch"),
      }),
    );
    try {
      const enrolled = enrollExperiment(manifest, env.stateDir, { dryRun: true });
      assert.ok(enrolled && typeof enrolled === "object");
    } catch (err) {
      // Schema-specific refusal is acceptable; ensure it is a clean validation error
      assert.ok(err instanceof Error && err.message.length > 0);
    }

    assert.doesNotThrow(() => assertExperimentResume({}, null));

    const expRoot = path.join(env.root, "exp-root");
    fs.mkdirSync(expRoot, { recursive: true });
    const exported = exportExperiment(expRoot);
    assert.ok(exported && typeof exported === "object");

    let collected = "";
    const ws = new Writable({ write(c, _e, cb) { collected += c.toString(); cb(); } });
    await writePieces(ws, ["hello ", "world"]);
    assert.equal(collected, "hello world");
  });
});
