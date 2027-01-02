import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parse } from "../server/node_modules/acorn/dist/acorn.mjs";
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

test("P-10.4 the committed report on KI-69 names the recorder in the tree, with every transition replayed", () => {
  assert.equal(report.recorder.sha256, recorderSha);
  assert.equal(report.verdict, `conformance tested: 322 traces, 1332/1332 transitions, 0 discrepancies at ${recorderSha.slice(0, 12)}`);
  assert.equal(markdown.split("\n")[0], report.verdict);
});

test("P-12.1 run.mjs --part base --verify accepts the committed report", () => {
  const childEnv = cleanChildEnv();
  delete childEnv.NODE_OPTIONS;
  const run = spawnSync(process.execPath, [RUN, "--part", "base", "--verify"], { env: childEnv, encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.equal(run.stdout.trim(), "conformance verify base: ok");
});

function importedBy(file) {
  const found = [];
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node?.type !== "string") return;
    if (["ImportDeclaration", "ImportExpression", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type) && node.source) {
      found.push(node.source.value ?? node.source.quasis?.[0].value.cooked);
    }
    Object.values(node).forEach(visit);
  };
  visit(parse(fs.readFileSync(file, "utf8"), { ecmaVersion: "latest", sourceType: "module", allowHashBang: true }));
  return found;
}

const REPOINTED = [
  ["review-tracker", "server", "workspace.mjs"],
  ["skills", "spec-guard", "scripts", "guard-maintain.mjs"],
  ["skills", "spec-guard", "scripts", "replay-results.mjs"],
  ["skills", "spec-guard", "scripts", "rule-reads.mjs"],
].map((parts) => pathToFileURL(path.join(PLUGIN_ROOT, ...parts)).href);

test("P-12.2 no mutant that buildMutant writes has a relative import left", () => {
  for (const id of MUTANT_IDS) {
    const imported = importedBy(buildMutant(id, path.join(env.root, "imports", id)).path);
    for (const url of REPOINTED) assert.ok(imported.includes(url), `${id} does not import ${url}`);
    assert.deepEqual(imported.filter((s) => typeof s !== "string" || s.startsWith("./") || s.startsWith("../")), [], id);
  }
});

const recorderWith = (name, line) => {
  const recorder = fs.readFileSync(path.join(SCRIPTS, "guard-record.mjs"), "utf8");
  const source = path.join(env.root, `recorder-${name}.mjs`);
  const text = recorder.replace('import path from "node:path";', `import path from "node:path";\n${line}`);
  assert.notEqual(text, recorder);
  fs.writeFileSync(source, text);
  return source;
};

test("P-12.2 buildMutant refuses a recorder with one more relative import and names it", () => {
  const extras = {
    "./extra-static.mjs": 'import { extra } from "./extra-static.mjs";',
    "./extra-bare.mjs": 'import "./extra-bare.mjs";',
    "../extra-dynamic.mjs": 'const extra = await import("../extra-dynamic.mjs");',
    "./extra-from-comment.mjs": 'import { extra } from /* helper */ "./extra-from-comment.mjs";',
    "./extra-bare-comment.mjs": 'import /* helper */ "./extra-bare-comment.mjs";',
    "./extra-call-comment.mjs": 'const extra = () => import(// helper\n  "./extra-call-comment.mjs");',
    "./extra-grouped.mjs": 'const extra = () => import(("./extra-grouped.mjs"));',
    "./extra-escaped.mjs": 'import "\\x2e/extra-escaped.mjs";',
    "./extra-template.mjs": "const extra = () => import(`./extra-template.mjs`);",
    "./extra-export-named.mjs": 'export { extra } from "./extra-export-named.mjs";',
    "../extra-export-all.mjs": 'export * from "../extra-export-all.mjs";',
    "./extra-nested.mjs": 'class Extra { load() { return [() => ({ it: import("./extra-nested.mjs") })]; } }',
  };
  for (const [specifier, line] of Object.entries(extras)) {
    const source = recorderWith(path.basename(specifier, ".mjs"), line);
    assert.throws(
      () => buildMutant("M1", path.join(env.root, "extra"), { source }),
      (err) => err.message.includes(`"${specifier}"`),
      specifier,
    );
  }
});

test("P-12.2 buildMutant refuses an import() whose argument is not a fixed text", () => {
  const extras = {
    name: "extraName",
    concatenation: '"./extra-" + "joined.mjs"',
    template: "`./extra-${extraName}.mjs`",
  };
  for (const [name, argument] of Object.entries(extras)) {
    const source = recorderWith(`unfixed-${name}`, `const extra = (extraName) => import(${argument});`);
    assert.throws(
      () => buildMutant("M1", path.join(env.root, "unfixed"), { source }),
      (err) => err.message.includes(`import(${argument}) is not a fixed text`),
      name,
    );
  }
});

test("P-12.2 buildMutant accepts text that only looks like a relative import", () => {
  const source = recorderWith("lookalike", [
    '// import "./extra-in-comment.mjs";',
    '/* export * from "./extra-in-block.mjs"; */',
    `const extraText = 'import("./extra-in-string.mjs") from "./extra-in-string.mjs"';`,
  ].join("\n"));
  assert.doesNotThrow(() => buildMutant("M1", path.join(env.root, "lookalike"), { source }));
});

test("P-12.2 buildMutant refuses a recorder whose imports it cannot read because it does not parse", () => {
  const source = recorderWith("unparsed", "const = ;");
  assert.throws(
    () => buildMutant("M1", path.join(env.root, "unparsed"), { source }),
    (err) => err.message.startsWith("mutant M1: the recorder does not parse: "),
  );
});
