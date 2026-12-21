import assert from "node:assert/strict";
import crypto from "node:crypto";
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

const { root, stateDir } = initContractEnv("rt-reference-oracle-counterexample-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

const FAST_CHECK = fileURLToPath(new URL("./node_modules/fast-check/lib/fast-check.js", import.meta.url));
const REF = "src/ref/price.mjs";
const PROD = "src/price.mjs";
const HARNESS_PATH = "test/oracle/price.oracle.mjs";
const CORPUS = "test/oracle/corpus/price/";
const CX = `${CORPUS}c3.json`;
const CMD = `node ${HARNESS_PATH}`;
const CLAIMS = ["AC-4", "P-4.1", "T-2", "T-4"];
const SECTION = "Reference oracle counterexamples:";
const RESTORED_LINE = `- ${CX} (AC-4, seed 42): restored in your worktree; commit it unchanged in ${CORPUS}; it is replayed on every run. Make the check pass without changing it.`;
const ORACLE_BULLET =
  "- AC-4: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";

const harnessText = ({ keepFile }) => `import fs from "node:fs";
import * as fc from ${JSON.stringify(FAST_CHECK)};
import { price as reference } from "../../src/ref/price.mjs";
import { price } from "../../src/price.mjs";

const corpus = ${JSON.stringify(CORPUS)};
const names = fs.readdirSync(corpus).sort();
let replayed = 0;
for (const name of names) {
  const order = JSON.parse(fs.readFileSync(corpus + name, "utf8"));
  if (reference(order) !== price(order)) {
    console.log("REFERENCE AC-4: cases=0 seed=42 corpus=" + replayed);
    console.log("REFERENCE AC-4: COUNTEREXAMPLE " + corpus + name);
    process.exit(1);
  }
  replayed++;
}
let cases = 0;
let shrunk = null;
const order = fc.record({ n: fc.integer({ min: 0, max: 100 }), qty: fc.integer({ min: 1, max: 10 }) });
try {
  fc.assert(fc.property(order, (o) => {
    cases++;
    const same = reference(o) === price(o);
    if (!same) shrunk = o;
    return same;
  }), { numRuns: 200, seed: 42 });
} catch {
  ${keepFile ? `fs.writeFileSync(${JSON.stringify(CX)}, JSON.stringify(shrunk) + "\\n");` : ""}
  console.log("REFERENCE AC-4: cases=" + cases + " seed=42 corpus=" + replayed);
  console.log("REFERENCE AC-4: COUNTEREXAMPLE " + ${JSON.stringify(CX)});
  process.exit(1);
}
console.log("REFERENCE AC-4: cases=" + cases + " seed=42 corpus=" + replayed);
console.log("REFERENCE AC-4: holds");
`;

const writeFile = (file, text) => `mkdir -p ${path.posix.dirname(file)} && ${writeFileCmd(file, `${text}\n`)}`;
const referenceStep = (opts) => [
  writeFile(REF, "export const price = (o) => o.n * o.qty;"),
  writeFile(HARNESS_PATH, harnessText(opts)),
].join(" && ");
const PRODUCTION = writeFile(PROD, "export const price = (o) => o.qty * o.n;");
const BUGGY_PRODUCTION = writeFile(PROD, "export const price = (o) => o.qty * o.n + (o.n > 60 ? 1 : 0);");

function oraclePlan() {
  return contractPlanText({
    steps: [
      { n: 2, files: [REF, HARNESS_PATH] },
      { n: 3, files: [PROD], depends: [2] },
      { n: 4, files: ["src/other.mjs"], depends: [2] },
    ],
    acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd: CMD }],
    pins: ["P-4.1 [AC-4.E1] price agrees with the reference on every generated order"],
    extra: ["## Reference oracles", "", ORACLE_BULLET, ""].join("\n"),
  });
}

let seq = 0;
async function build(label, { keepFile = true } = {}) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", {
    stateDir,
    files: { [`${CORPUS}c1.json`]: '{"n": 3, "qty": 2}\n', [`${CORPUS}c2.json`]: '{"n": 30, "qty": 1}\n' },
  });
  const planFile = path.join(dir, "oracle.plan.md");
  write(planFile, oraclePlan());
  write(path.join(dir, "oracle.md"), specText([{ ac: "AC-4", contract: { ensures: { E1: "price agrees with the reference implementation" } } }]));
  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(CLAIMS),
    params: { executor: "claude", attester: "codex", lane_iter_cap: 5 },
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it = await outsideRunner(() => D.iterate(run, "T-2", referenceStep({ keepFile })));
  await D.attest(run, it.lane.lane_id, "T-2", "FIXED");
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
  assert.ok(read(run.state_file).reference_freeze["AC-4"], "the merge that lands T-2 freezes AC-4");
  const observed = path.join(dir, "observed");
  fs.mkdirSync(observed);
  return { ...run, repo, observed };
}

const state = (run) => read(run.state_file);
const iterate = (run, task, executor) => outsideRunner(() => D.iterate(run, task, executor));
const promptOf = (it) => fs.readFileSync(it.lane.prompt_file, "utf8");
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const observe = (run, name) => `{ cp ${CX} ${path.join(run.observed, name)} 2>/dev/null || true; }`;
const observedBytes = (run, name) => {
  const file = path.join(run.observed, name);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
};
const DROPPED = {
  exit: "counterexample-dropped",
  path: CX,
  reason: `reference oracle AC-4: counterexample ${CX} not committed unchanged`,
};
const droppedRows = (rec) => rec.failing.filter((f) => f.exit === "counterexample-dropped");

test("P-5.1 a lane's counterexample is restored with the same bytes in every later iteration, must be committed unchanged, and is named with its seed in the next prompt", async () => {
  const run = await build("p51");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });

  const first = await iterate(run, "T-3", BUGGY_PRODUCTION);
  assert.equal(promptOf(first).includes(SECTION), false);
  assert.equal(Object.hasOwn(first.lane, "counterexamples"), false);
  const row = read(path.join(first.lane.out_dir, "result.json")).checks.find((c) => c.cmd === CMD);
  assert.equal(row.acceptance_reason, `reference oracle AC-4: counterexample ${CX}`);
  assert.deepEqual(row.oracle.counterexamples, [CX]);
  assert.notEqual(first.rec.lane_status, "attesting");
  const bytes = fs.readFileSync(path.join(first.lane.worktree, CX));
  const digest = sha(bytes);
  const history = state(run).lanes.find((l) => l.id === first.lane.lane_id).history;
  assert.deepEqual(history.at(-1).counterexamples, [{ ac: "AC-4", path: CX, sha256: digest, text: bytes.toString("utf8"), seed: "42" }]);

  const second = await iterate(run, "T-3", `${observe(run, "iter-2.json")} && rm -f ${CX} && ${PRODUCTION}`);
  assert.ok(promptOf(second).includes(SECTION));
  assert.ok(promptOf(second).includes(RESTORED_LINE), promptOf(second));
  assert.deepEqual(second.lane.counterexamples, [{ ac: "AC-4", path: CX, sha256: digest, text: bytes.toString("utf8"), seed: "42" }]);
  assert.equal(sha(observedBytes(run, "iter-2.json")), digest, "restored after the reset and clean, before the executor");
  assert.deepEqual(droppedRows(second.rec), [DROPPED]);
  assert.equal(second.rec.lane_status, "checking");
  const secondRow = read(path.join(second.lane.out_dir, "result.json")).checks.find((c) => c.cmd === CMD);
  assert.deepEqual(secondRow.oracle.counterexamples, [], "the deleting iteration's check printed no counterexample");

  const third = await iterate(run, "T-3", `${observe(run, "iter-3.json")} && ${writeFile(CX, '{"n": 1, "qty": 1}')}`);
  assert.ok(promptOf(third).includes(RESTORED_LINE), promptOf(third));
  assert.equal(sha(observedBytes(run, "iter-3.json")), digest);
  assert.deepEqual(droppedRows(third.rec), [DROPPED]);
  assert.equal(third.rec.lane_status, "checking");

  const fourth = await iterate(run, "T-3", observe(run, "iter-4.json"));
  assert.ok(promptOf(fourth).includes(RESTORED_LINE), promptOf(fourth));
  assert.equal(sha(observedBytes(run, "iter-4.json")), digest);
  assert.deepEqual(droppedRows(fourth.rec), []);
  assert.equal(fourth.rec.lane_status, "attesting", JSON.stringify(fourth.rec));

  await D.attest(run, fourth.lane.lane_id, "T-3", "FIXED");
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-4" }] });
  const other = await iterate(run, "T-4", writeFile("src/other.mjs", "export const other = 1;"));
  assert.equal(promptOf(other).includes(SECTION), false, "another task's counterexample is not this task's");
  assert.equal(Object.hasOwn(other.lane, "counterexamples"), false);
  assert.equal(fs.existsSync(path.join(other.lane.out_dir, "counterexamples.json")), false);
});

test("P-5.1 a task none of whose iterations printed a counterexample gets no counterexample section and no counterexamples in its manifest", async () => {
  const run = await build("p51-none");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const first = await iterate(run, "T-3", writeFile("src/unrelated.txt", "nothing yet"));
  assert.notEqual(first.rec.lane_status, "attesting");
  assert.equal(state(run).lanes.find((l) => l.id === first.lane.lane_id).history.at(-1).counterexamples, undefined);

  const second = await iterate(run, "T-3", PRODUCTION);
  assert.equal(promptOf(second).includes(SECTION), false);
  assert.equal(Object.hasOwn(second.lane, "counterexamples"), false);
  assert.equal(fs.existsSync(path.join(second.lane.out_dir, "counterexamples.json")), false);
  assert.equal(second.rec.lane_status, "attesting", JSON.stringify(second.rec));
});

test("a counterexample whose file was not kept is named with its seed to rerun and is not restored", async () => {
  const run = await build("unkept", { keepFile: false });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const first = await iterate(run, "T-3", BUGGY_PRODUCTION);
  const history = state(run).lanes.find((l) => l.id === first.lane.lane_id).history;
  assert.deepEqual(history.at(-1).counterexamples, [{ ac: "AC-4", path: CX, sha256: null, text: null, seed: "42" }]);

  const second = await iterate(run, "T-3", `${observe(run, "iter-2.json")} && ${PRODUCTION}`);
  assert.ok(promptOf(second).includes(SECTION));
  assert.ok(promptOf(second).includes(`- ${CX} (AC-4, seed 42): the file was not kept; rerun the check with seed 42 to reproduce it.`), promptOf(second));
  assert.equal(promptOf(second).includes(RESTORED_LINE), false);
  assert.equal(Object.hasOwn(second.lane, "counterexamples"), false);
  assert.equal(observedBytes(run, "iter-2.json"), null);
  assert.deepEqual(droppedRows(second.rec), []);
  assert.equal(second.rec.lane_status, "attesting", JSON.stringify(second.rec));
});
