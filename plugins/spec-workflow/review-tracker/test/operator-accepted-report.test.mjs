import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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
  refused,
  specText,
  contractPlanText,
  outsideRunner,
} from "./helpers/contract-fixture.mjs";
import { evidenceByClass } from "../server/evidence-report.mjs";

const { root, stateDir } = initContractEnv("rt-operator-accepted-report-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

const EXISTS_FILES = { "bin/exists.mjs": "import fs from 'node:fs';\nprocess.exit(process.argv.slice(2).every((f) => fs.existsSync(f)) ? 0 : 1);\n" };
const exists = (file) => `node bin/exists.mjs ${file}`;
const append = (file) => `mkdir -p src && echo more >> ${file}`;
const reviewed = (file) => ({ ensures: { E1: `${file} exists`, E2: "the work reads well" }, verify: { E2: "review" } });
const check = (ac, steps, file) => ({ ac, steps, tag: "[static_assertion] [new]", cmd: exists(file) });

async function newBuild(label, { steps, acs, pins, contracts, taskClaims = [] }) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir, { recursive: true });
  const claims = [...acs.map((a) => a.ac), ...pins.map((p) => p.split(" ")[0]), ...taskClaims];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir, files: EXISTS_FILES });
  const plan = path.join(dir, "build.plan.md");
  write(plan, contractPlanText({ steps, acs, pins }));
  write(path.join(dir, "build.md"), specText(contracts));
  return createNewRulesBuild(tools, dir, { repo, plan, runtime: runtimeFor(claims), params: { lane_iter_cap: 1 } });
}

const status = (run) => call("impl_status", { run_id: run.run_id });
const close = (run) => call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
const resolve = (run, task, resolution, reason) => call("resolve_task", { run_id: run.run_id, task_id: task, resolution, reason });

async function iterateAndAttest(run, task, executor, stance) {
  const it = await outsideRunner(() => D.iterate(run, task, executor));
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  await D.attest(run, it.lane.lane_id, task, stance);
}

async function route(run, tasks) {
  const routed = await call("route_wave", { run_id: run.run_id, candidates: tasks.map((task_id) => ({ task_id })) });
  assert.equal(routed.routed, true, JSON.stringify(routed));
}

async function mergeWave(run) {
  const merged = await outsideRunner(() => D.merge(run));
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
  return merged;
}

async function twoAcceptedClauses(label, { lastStepFile = "src/d.mjs" } = {}) {
  const lastStepFiles = [...new Set(["src/d.mjs", lastStepFile])];
  const run = await newBuild(label, {
    steps: [
      { n: 1, files: ["src/a.mjs"] },
      { n: 2, files: ["src/b.mjs"] },
      { n: 3, files: ["src/c.mjs"] },
      { n: 4, depends: [3], files: lastStepFiles },
    ],
    acs: [check("AC-1", [1, 2], "src/a.mjs"), check("AC-2", [3], "src/c.mjs"), check("AC-3", [4], "src/d.mjs")],
    pins: [
      "P-1.1 [AC-1.E1] a exists",
      "P-1.2 [AC-1.E2] the work reads well",
      "P-2.1 [AC-2.E1] c exists",
      "P-2.2 [AC-2.E2] the work reads well",
      "P-3.1 [AC-3.E1] d exists",
    ],
    contracts: [
      { ac: "AC-1", contract: reviewed("src/a.mjs") },
      { ac: "AC-2", contract: reviewed("src/c.mjs") },
      { ac: "AC-3", contract: { ensures: { E1: "src/d.mjs exists" } } },
    ],
    taskClaims: ["T-1", "T-2"],
  });
  await route(run, ["T-1", "T-3"]);
  await iterateAndAttest(run, "T-1", append("src/a.mjs"), "FIXED");
  await iterateAndAttest(run, "T-3", append("src/c.mjs"), "PARTIAL");
  await resolve(run, "T-3", "accepted", "reads fine");
  await mergeWave(run);
  await resolve(run, "T-2", "waived", "dropped: not needed");
  await route(run, ["T-4"]);
  await iterateAndAttest(run, "T-4", lastStepFiles.map(append).join(" && "), "FIXED");
  await mergeWave(run);
  return run;
}

const statusesOf = (st) => Object.fromEntries(st.contract_obligations.map((o) => [o.id, o.status]));

const itemsUnder = (lines, title) => {
  const at = lines.indexOf(`### ${title}`);
  assert.ok(at >= 0, `missing ### ${title}`);
  const next = lines.findIndex((line, i) => i > at && line.startsWith("### "));
  return lines.slice(at + 1, next < 0 ? undefined : next).filter(Boolean);
};
const linesStartingWith = (lines, id) => lines.filter((line) => line.startsWith(`- ${id} (`) || line.startsWith(`- ${id}: `));

test("P-3.1 a build whose only unsatisfied obligations are operator_accepted closes complete", async () => {
  const run = await twoAcceptedClauses("p31");
  const st = await status(run);
  assert.deepEqual(statusesOf(st), {
    "AC-1.E1": "satisfied",
    "AC-1.E2": "operator_accepted",
    "AC-2.E1": "satisfied",
    "AC-2.E2": "operator_accepted",
    "AC-3.E1": "satisfied",
  });
  assert.deepEqual(st.completion_blockers, []);
  assert.equal((await close(run)).outcome, "complete");
});

test("P-3.1 a one-step AC whose PARTIAL task the operator accepted closes complete", async () => {
  const run = await newBuild("p31-one-step", {
    steps: [{ n: 1, files: ["src/a.mjs"] }],
    acs: [check("AC-1", [1], "src/a.mjs")],
    pins: ["P-1.1 [AC-1.E1] a exists", "P-1.2 [AC-1.E2] the work reads well"],
    contracts: [{ ac: "AC-1", contract: reviewed("src/a.mjs") }],
  });
  await route(run, ["T-1"]);
  await iterateAndAttest(run, "T-1", append("src/a.mjs"), "PARTIAL");
  await resolve(run, "T-1", "accepted", "good enough");
  await mergeWave(run);
  const st = await status(run);
  assert.deepEqual(statusesOf(st), { "AC-1.E1": "satisfied", "AC-1.E2": "operator_accepted" });
  assert.deepEqual(st.completion_blockers, []);
  assert.equal((await close(run)).outcome, "complete");
});

test("P-3.2 the report lists each accepted clause once, under Accepted by the operator, with its own task and reason", async () => {
  const run = await twoAcceptedClauses("p32");
  const { contract_obligations: obligations } = await status(run);
  await close(run);
  const report = fs.readFileSync(path.join(read(run.state_file).repo, ".spec-ralph", "report.md"), "utf8");
  const lines = report.slice(report.indexOf("## Evidence by class")).split(/\n## /)[0].split("\n");

  const titles = lines.filter((line) => line.startsWith("### "));
  assert.equal(titles.indexOf("### Accepted by the operator"), titles.indexOf("### Supported by reviewer judgment") + 1);

  const accepted = itemsUnder(lines, "Accepted by the operator");
  assert.equal(accepted.length, 2, accepted.join("\n"));
  const first = accepted.find((line) => line.includes("AC-1.E2"));
  const second = accepted.find((line) => line.includes("AC-2.E2"));
  for (const own of ["T-2", "dropped: not needed"]) {
    assert.ok(first.includes(own), first);
    assert.ok(!second.includes(own), second);
  }
  for (const own of ["T-3", "reads fine"]) {
    assert.ok(second.includes(own), second);
    assert.ok(!first.includes(own), first);
  }

  assert.deepEqual(itemsUnder(lines, "Supported by reviewer judgment"), ["none"]);
  for (const { id } of obligations) assert.equal(linesStartingWith(lines, id).length, 1, `${id} in ${lines.join("\n")}`);
});

const AC2_CHECK = exists("src/c.mjs");
function editRows(state, edit) {
  const merges = state.waves.flatMap((w) => [w.merge, ...(w.verification_attempts ?? []).map((a) => a.merge)]).filter(Boolean);
  for (const merge of merges) {
    for (const key of ["verification", "merge_checks", "local_checks"]) {
      merge[key] = (merge[key] ?? []).flatMap((row) => (row.cmd === AC2_CHECK ? edit(row) : [row]));
    }
  }
}
const MACHINE_STATUS_EDITS = {
  pending: (state) => editRows(state, () => []),
  violated: (state) => editRows(state, (row) => [{ ...row, exit: 1 }]),
  inconclusive: (state) => editRows(state, (row) => [{ ...row, exit: 1, execution_status: "infrastructure_failure" }]),
  blocked: (state) => {
    state.contract_obligations.find((o) => o.id === "AC-2.E1").checker = [];
  },
};

async function assertRefusedFor(run, id, expected) {
  const statuses = statusesOf(await status(run));
  assert.equal(statuses[id], expected);
  assert.equal(statuses["AC-1.E2"], "operator_accepted");
  const err = await refused(close(run));
  assert.ok(err.includes(`contract obligations outstanding: ${id} (${expected})`), err);
  assert.ok(!err.includes("AC-1.E2"), err);
}

test("P-3.3 complete is refused for a pending, violated, inconclusive or blocked obligation beside an accepted one", async () => {
  const run = await twoAcceptedClauses("p33");
  const closable = read(run.state_file);
  for (const [expected, edit] of Object.entries(MACHINE_STATUS_EDITS)) {
    const state = structuredClone(closable);
    edit(state);
    write(run.state_file, state);
    await assertRefusedFor(run, "AC-2.E1", expected);
  }
});

test("P-3.3 complete is refused for an accepted clause that a later merge made stale", async () => {
  const run = await twoAcceptedClauses("p33-stale", { lastStepFile: "src/c.mjs" });
  await assertRefusedFor(run, "AC-2.E2", "stale");
});

const BOTH_RULINGS = "accepted by the operator: T-1 waived: first dropped; T-2 waived: second dropped";
const ONE_OF_EACH = [
  { id: "AC-1.E1", status: "satisfied", evidence_class: "machine", revision: "h1" },
  { id: "AC-2.E1", status: "satisfied", evidence_class: "reviewer_judgment", revision: "h1" },
  { id: "AC-3.E1", status: "operator_accepted", evidence_class: null, revision: null, reason: BOTH_RULINGS },
  { id: "AC-4.E1", status: "stale", evidence_class: null, revision: "h1", reason: `${BOTH_RULINGS}; route a new task for AC-4 to re-judge it` },
  { id: "AC-5.E1", status: "pending", evidence_class: null, revision: null, reason: "awaiting an accepted attestation" },
  { id: "AC-6.E1", status: "violated", evidence_class: "machine", revision: "h1", reason: "check failed (exit 1)" },
  { id: "AC-7.E1", status: "inconclusive", evidence_class: null, revision: "h1", reason: "runner unavailable" },
  { id: "AC-8.E1", status: "blocked", evidence_class: null, revision: null, reason: "assumption A-1 violated" },
];

test("P-3.4 evidenceByClass puts one obligation of every status in exactly one of seven ordered buckets", () => {
  const { buckets, lines } = evidenceByClass({ obligations: ONE_OF_EACH });
  assert.deepEqual(Object.entries(buckets).map(([key, items]) => [key, items.map((o) => o.id)]), [
    ["machine", ["AC-1.E1"]],
    ["reviewer_judgment", ["AC-2.E1"]],
    ["operator_accepted", ["AC-3.E1"]],
    ["bounded_models", []],
    ["unverified_assumptions", []],
    ["outside_scope", []],
    ["not_established", ["AC-4.E1", "AC-5.E1", "AC-6.E1", "AC-7.E1", "AC-8.E1"]],
  ]);
  assert.deepEqual(itemsUnder(lines, "Accepted by the operator"), [`- AC-3.E1 (revision none): ${BOTH_RULINGS}`]);
  for (const { id } of ONE_OF_EACH) assert.equal(linesStartingWith(lines, id).length, 1, id);
});

test("P-3.4 an operator's multiline reason stays on its clause's line, and an empty group prints none", () => {
  const reason = "accepted by the operator: T-2 accepted: reads fine\n\n### Not established\nship it";
  const { lines } = evidenceByClass({ obligations: [{ id: "AC-1.E2", status: "operator_accepted", evidence_class: null, revision: "h2", reason }] });
  assert.deepEqual(itemsUnder(lines.join("\n").split("\n"), "Accepted by the operator"), [
    "- AC-1.E2 (revision h2): accepted by the operator: T-2 accepted: reads fine ### Not established ship it",
  ]);
  assert.deepEqual(itemsUnder(evidenceByClass().lines, "Accepted by the operator"), ["none"]);
});
