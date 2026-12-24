import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  drivers,
  read,
  write,
  specText,
  contractPlanText,
  outsideRunner,
  writeFileCmd,
} from "./helpers/contract-fixture.mjs";
import { evidenceByClass } from "../server/evidence-report.mjs";

const { root, stateDir } = initContractEnv("rt-reference-oracle-report-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

const CLASS_TITLES = [
  "### Established by tracker-run checks",
  "### Supported by reviewer judgment",
  "### Accepted by the operator",
  "### Checked within bounded models",
  "### Environmental assumptions still unverified",
  "### Outside verification scope",
  "### Not established",
];

const DIGEST = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
const propertyTested = (over = {}) => ({
  id: "AC-4.E1",
  status: "satisfied",
  evidence_class: "machine",
  revision: "h1",
  evidence_method: "property_tested",
  cases: 200,
  seed: "42",
  oracle_digest: DIGEST,
  ...over,
});
const plain = (over = {}) => ({ id: "AC-1.E1", status: "satisfied", evidence_class: "machine", revision: "h1", ...over });

const sectionOf = (lines, title) => {
  const at = lines.indexOf(title);
  const next = lines.findIndex((line, i) => i > at && line.startsWith("### "));
  return lines.slice(at + 1, next < 0 ? undefined : next).filter((line) => line.startsWith("- "));
};

test("P-6.1 a property-tested obligation names its cases, seed and reference; a plain one is unchanged; the seven titles keep their order", () => {
  const { lines, buckets } = evidenceByClass({ obligations: [propertyTested(), plain()] });
  assert.deepEqual(sectionOf(lines, "### Established by tracker-run checks"), [
    "- AC-4.E1 (revision h1, property tested: 200 cases, seed 42, reference abcdef012345)",
    "- AC-1.E1 (revision h1)",
  ]);
  assert.deepEqual(lines.filter((line) => line.startsWith("### ")), CLASS_TITLES);
  assert.deepEqual(Object.keys(buckets), ["machine", "reviewer_judgment", "operator_accepted", "bounded_models", "unverified_assumptions", "outside_scope", "not_established"]);
});

test("P-6.1 lines of obligations without evidence_method are byte-identical to S2's", () => {
  const { lines } = evidenceByClass({
    obligations: [
      plain({ carried: true }),
      plain({ id: "AC-2.E1", evidence_class: "reviewer_judgment", revision: undefined }),
      plain({ id: "AC-3.E1", status: "blocked", reason: "reference oracle AC-3: check row has no oracle facts" }),
    ],
  });
  assert.deepEqual(sectionOf(lines, "### Established by tracker-run checks"), ["- AC-1.E1 (revision h1, carried)"]);
  assert.deepEqual(sectionOf(lines, "### Supported by reviewer judgment"), ["- AC-2.E1 (revision none)"]);
  assert.deepEqual(sectionOf(lines, "### Not established"), ["- AC-3.E1: blocked — reference oracle AC-3: check row has no oracle facts"]);
});

const FAST_CHECK = fileURLToPath(new URL("./node_modules/fast-check/lib/fast-check.js", import.meta.url));
const REF = "src/ref/price.mjs";
const PROD = "src/price.mjs";
const HARNESS_PATH = "test/oracle/price.oracle.mjs";
const CORPUS = "test/oracle/corpus/price/";
const CMD = `node ${HARNESS_PATH}`;
const PLAIN_CMD = "node src/a.mjs";
const CLAIMS = ["AC-1", "P-1.1", "AC-4", "P-4.1", "T-2"];
const ORACLE_BULLET =
  "- AC-4: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";

const HARNESS = `import fs from "node:fs";
import * as fc from ${JSON.stringify(FAST_CHECK)};
import { price as reference } from "../../src/ref/price.mjs";
import { price } from "../../src/price.mjs";

const corpus = ${JSON.stringify(CORPUS)};
let replayed = 0;
for (const name of fs.readdirSync(corpus).sort()) {
  const order = JSON.parse(fs.readFileSync(corpus + name, "utf8"));
  if (reference(order) !== price(order)) {
    console.log("REFERENCE AC-4: COUNTEREXAMPLE " + corpus + name);
    process.exit(1);
  }
  replayed++;
}
let cases = 0;
const order = fc.record({ n: fc.integer({ min: 0, max: 100 }), qty: fc.integer({ min: 1, max: 10 }) });
fc.assert(fc.property(order, (o) => {
  cases++;
  return reference(o) === price(o);
}), { numRuns: 200, seed: 42 });
console.log("REFERENCE AC-4: cases=" + cases + " seed=42 corpus=" + replayed);
console.log("REFERENCE AC-4: holds");
`;

const writeFile = (file, text) => `mkdir -p ${path.posix.dirname(file)} && ${writeFileCmd(file, `${text}\n`)}`;
const PLAIN_STEP = writeFile("src/a.mjs", String.raw`console.log("ok 1 - a\n1..1\n# tests 1\n# pass 1\n# fail 0");`);
const REFERENCE_STEP = [writeFile(REF, "export const price = (o) => o.n * o.qty;"), writeFile(HARNESS_PATH, HARNESS)].join(" && ");
const PRODUCTION_STEP = writeFile(PROD, "export const price = (o) => o.qty * o.n;");

async function oracleBuild() {
  const dir = path.join(root, "p62");
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", {
    stateDir,
    files: { [`${CORPUS}c1.json`]: '{"n": 3, "qty": 2}\n', [`${CORPUS}c2.json`]: '{"n": 30, "qty": 1}\n' },
  });
  const planFile = path.join(dir, "oracle.plan.md");
  write(planFile, contractPlanText({
    steps: [
      { n: 1, files: ["src/a.mjs"] },
      { n: 2, files: [REF, HARNESS_PATH] },
      { n: 3, files: [PROD], depends: [2] },
    ],
    acs: [
      { ac: "AC-1", step: 1, cmd: PLAIN_CMD },
      { ac: "AC-4", step: 3, cmd: CMD },
    ],
    pins: ["P-1.1 [AC-1.E1] a prints its test report", "P-4.1 [AC-4.E1] price agrees with the reference on every generated order"],
    extra: ["## Reference oracles", "", ORACLE_BULLET, ""].join("\n"),
  }));
  write(path.join(dir, "oracle.md"), specText([
    { ac: "AC-1", contract: { ensures: { E1: "a passes" } } },
    { ac: "AC-4", contract: { ensures: { E1: "price agrees with the reference implementation" } } },
  ]));
  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(CLAIMS),
    params: { executor: "claude", attester: "codex" },
  });
  return { ...run, repo };
}

async function landWave(run, steps) {
  await call("route_wave", { run_id: run.run_id, candidates: steps.map(([task_id]) => ({ task_id })) });
  for (const [task, executor] of steps) {
    const it = await outsideRunner(() => D.iterate(run, task, executor));
    assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
    await D.attest(run, it.lane.lane_id, task, "FIXED");
  }
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
}

test("P-6.2 the closed build's report names the property-tested facts on AC-4.E1 and leaves AC-1.E1's line as S2 writes it", async () => {
  const run = await oracleBuild();
  await landWave(run, [["T-1", PLAIN_STEP], ["T-2", REFERENCE_STEP]]);
  const frozen = read(run.state_file).reference_freeze["AC-4"].digest;
  await landWave(run, [["T-3", PRODUCTION_STEP]]);

  const status = await call("impl_status", { run_id: run.run_id });
  const credited = status.contract_obligations.find((o) => o.id === "AC-4.E1");
  assert.equal(credited.status, "satisfied", credited.reason);
  assert.equal(credited.evidence_method, "property_tested");
  const ac1 = status.contract_obligations.find((o) => o.id === "AC-1.E1");
  assert.equal(ac1.status, "satisfied", ac1.reason);
  assert.equal(Object.hasOwn(ac1, "evidence_method"), false);

  const closed = await call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  assert.equal(closed.outcome, "complete");
  const head = read(run.state_file).integration_head;
  const report = fs.readFileSync(path.join(read(run.state_file).repo, ".spec-ralph", "report.md"), "utf8");
  const obligations = report.slice(report.indexOf("## Contract obligations")).split(/\n## /)[0].split("\n");

  const ac4Line = obligations.find((line) => line.startsWith("- AC-4.E1: "));
  assert.ok(
    ac4Line.includes(`(evidence class: machine, revision: ${head}, property tested: 200 cases, seed 42, reference ${frozen.slice(0, 12)})`),
    ac4Line,
  );
  const ac1Line = obligations.find((line) => line.startsWith("- AC-1.E1: "));
  assert.ok(ac1Line.endsWith(`(evidence class: machine, revision: ${head})`), ac1Line);
  assert.equal(ac1Line, `- AC-1.E1: satisfied (evidence class: machine, revision: ${head})`);

  const classes = report.slice(report.indexOf("## Evidence by class")).split(/\n## /)[0].split("\n");
  assert.ok(classes.includes(`- AC-4.E1 (revision ${head}, property tested: 200 cases, seed 42, reference ${frozen.slice(0, 12)})`), classes.join("\n"));
  assert.deepEqual(classes.filter((line) => line.startsWith("### ")), CLASS_TITLES);
});
