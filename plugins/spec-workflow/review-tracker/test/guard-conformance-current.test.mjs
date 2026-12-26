import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, PLUGIN_ROOT, REPO_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-conformance-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts");
const REPORT_DIR = path.join(REPO_ROOT, ".claude", "specs", "guard-integrity.conformance", "KI-69");
const RUN = path.join(SCRIPTS, "conformance", "run.mjs");

const { buildMutant, MUTANT_IDS } = await import(path.join(SCRIPTS, "conformance", "mutants.mjs"));
const { render } = await import(path.join(SCRIPTS, "conformance", "report.mjs"));

const report = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, "conformance.json"), "utf8"));
const markdown = fs.readFileSync(path.join(REPORT_DIR, "Conformance.md"), "utf8");
const recorderSha = crypto.createHash("sha256").update(fs.readFileSync(path.join(SCRIPTS, "guard-record.mjs"))).digest("hex");

test("P-12.1 the committed report is bound to the recorder that ships", () => {
  assert.equal(report.recorder.sha256, recorderSha);
  assert.deepEqual(
    MUTANT_IDS.map((id) => report.mutants[id].traces_run),
    [322, 322, 322, 322, 322, 322],
  );
  assert.equal(report.control.traces_run, 304);
  assert.equal(report.rate, "5/6");
  assert.equal(
    markdown.split("\n")[0],
    `conformance tested: 322 traces, 1332/1332 transitions, 0 discrepancies at ${recorderSha.slice(0, 12)}`,
  );
  assert.equal(markdown, render(report));
  for (const id of MUTANT_IDS) {
    const built = buildMutant(id, path.join(env.root, id));
    assert.equal(report.mutants[id].recorder_sha256, built.sourceSha256, `${id} was replayed from another recorder`);
  }
});

test("P-12.1 run.mjs --part base --verify accepts the committed report", () => {
  const childEnv = cleanChildEnv();
  delete childEnv.NODE_OPTIONS;
  const run = spawnSync(process.execPath, [RUN, "--part", "base", "--verify"], { env: childEnv, encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.equal(run.stdout.trim(), "conformance verify base: ok");
});

const RELATIVE = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'`]\.\.?\//;

test("P-12.2 no mutant that buildMutant writes has a relative import left", () => {
  for (const id of MUTANT_IDS) {
    const built = buildMutant(id, path.join(env.root, "imports", id));
    assert.doesNotMatch(fs.readFileSync(built.path, "utf8"), RELATIVE, id);
  }
});

test("P-12.2 buildMutant refuses a recorder with one more relative import and names it", () => {
  const recorder = fs.readFileSync(path.join(SCRIPTS, "guard-record.mjs"), "utf8");
  const extras = {
    "./extra-static.mjs": 'import { extra } from "./extra-static.mjs";',
    "./extra-bare.mjs": 'import "./extra-bare.mjs";',
    "../extra-dynamic.mjs": 'const extra = await import("../extra-dynamic.mjs");',
  };
  for (const [specifier, line] of Object.entries(extras)) {
    const source = path.join(env.root, `recorder-${path.basename(specifier)}`);
    fs.writeFileSync(source, recorder.replace('import path from "node:path";', `import path from "node:path";\n${line}`));
    assert.throws(
      () => buildMutant("M1", path.join(env.root, "extra"), { source }),
      (err) => err.message.includes(specifier),
      specifier,
    );
  }
});
