// The report of a new-rules run opens with a `## Proof` section: the claims not shown locally, then a table of every
// acceptance criterion with the receipt recorded on the last merge and the revision it ran on. An old-rules run's report has
// no such section and says so on its first line. In-process, with the fake docker standing in for Docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, read, makeRepo, makeWorkspace, writePlan, claimsOf, execRules, checkFor, createNewRulesBuild, installFakeDocker, drivers } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-proof-report-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
const dock = installFakeDocker(root, { exec: execRules(claimsOf({ steps: 3 })) });
const D = drivers(tools);

// the lines of the report from the title on; the section after the title; the table rows of a section
const reportOf = (run) => fs.readFileSync(path.join(path.dirname(run.state_file), "report.md"), "utf8");
const sectionAfterTitle = (text) => text.split("\n").slice(1).join("\n").trimStart();
const proofTable = (text) => text.split("\n").filter((l) => /^\| AC-\d/.test(l)).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));

// every task of the build run through its lane, then the merge, the gate and a complete close
async function buildToComplete(build, steps, { repoOfStep = () => null } = {}) {
  await D.call("route_wave", { run_id: build.run_id, candidates: Array.from({ length: steps }, (_, i) => ({ task_id: `T-${i + 1}` })) });
  for (let i = 1; i <= steps; i++) {
    const { lane } = await D.iterate(build, `T-${i}`, `mkdir -p src && echo ${i} > src/f${i}.txt`);
    await D.attest(build, lane.lane_id, `T-${i}`);
  }
  const merged = await D.merge(build);
  assert.equal(merged.all_checks_passed, true);
  await D.gateReview(build);
  await D.call("close_impl_run", { run_id: build.run_id, outcome: "complete", reason: "fixture" });
  return merged;
}

test("P-3.1 a new-rules run closed complete opens with ## Proof, one row per criterion in plan order with the receipt id and the integration revision, taken from the last merge of a build over two waves", async () => {
  dock.setControl({ exec: execRules(claimsOf({ steps: 3 })) });
  const repo = makeRepo(root, "p31", { stateDir });
  const build = await createNewRulesBuild(tools, root, { name: "p31", repo });
  // two waves: T-1 alone, then T-2 and T-3 together, each wave merged and gate-reviewed
  const wave = async (tasks) => {
    await D.call("route_wave", { run_id: build.run_id, candidates: tasks.map((task_id) => ({ task_id })) });
    for (const task of tasks) {
      const n = Number(task.slice(2));
      const { lane } = await D.iterate(build, task, `mkdir -p src && echo ${n} > src/f${n}.txt`);
      await D.attest(build, lane.lane_id, task);
    }
    const merged = await D.merge(build);
    assert.equal(merged.all_checks_passed, true);
    await D.gateReview(build);
  };
  await wave(["T-1"]);
  await wave(["T-2", "T-3"]);
  await D.call("close_impl_run", { run_id: build.run_id, outcome: "complete", reason: "fixture" });
  const state = read(build.state_file);
  const merges = state.waves.filter((w) => w.merge).map((w) => w.merge);
  assert.equal(merges.length, 2, "two merged waves");
  const [first, last] = merges;
  assert.notEqual(first.head_sha, last.head_sha, "the two merged heads differ");
  const evidence = last.runtime_evidence;
  assert.deepEqual(Object.keys(evidence).sort(), ["AC-1", "AC-2", "AC-3"]);
  assert.ok(first.runtime_evidence["AC-1"], "AC-1 has a receipt on the first merge");
  assert.notEqual(first.runtime_evidence["AC-1"], evidence["AC-1"], "AC-1: the receipt ids differ between the waves");
  const text = reportOf(build);
  assert.match(text.split("\n")[0], /^# spec-ralph report:/);
  assert.match(sectionAfterTitle(text), /^## Proof\n/);
  const proof = text.split("\n## ")[1];
  assert.match(proof, /\| Criterion \| Proof \| Revision \|/);
  const head = last.head_sha;
  assert.match(head, /^[0-9a-f]{40}$/);
  const rows = proofTable(text);
  assert.deepEqual(rows.map((r) => r[0]), ["AC-1", "AC-2", "AC-3"]);
  for (const [ac, proofCell, revision] of rows) {
    assert.ok(proofCell.includes(evidence[ac]), `${ac}: the last merge's receipt ${evidence[ac]}`);
    if (first.runtime_evidence[ac]) assert.ok(!proofCell.includes(first.runtime_evidence[ac]), `${ac}: not the first merge's receipt`);
    assert.ok(revision.includes(head), `${ac}: the last merge's revision ${head}`);
    assert.ok(!revision.includes(first.head_sha), `${ac}: not the first merge's revision`);
  }
  assert.ok(text.includes("## QA receipts"), "the QA receipts section stays");
  assert.ok(text.indexOf("## Proof") < text.indexOf("## QA receipts"));
});

test("P-3.2 a criterion with a stated reason is listed under Not shown locally and its row reads not shown locally: <reason>; with no reasons the list reads none", async () => {
  // with no reasons
  const plain = await createNewRulesBuild(tools, root, { name: "p32-none", repo: makeRepo(root, "p32-none", { stateDir }) });
  await buildToComplete(plain, 3);
  const plainText = reportOf(plain);
  assert.match(plainText, /## Proof\n\nNot shown locally:\n\nnone\n\n\| Criterion \| Proof \| Revision \|/);

  // AC-3 has a reason, and no receipt
  dock.setControl({ exec: execRules(["AC-1", "AC-2"]) });
  const repo = makeRepo(root, "p32", { stateDir });
  const build = await createNewRulesBuild(tools, root, { name: "p32", repo, unprovable: { "AC-3": "needs the vendor sandbox" } });
  await buildToComplete(build, 3);
  const text = reportOf(build);
  const proof = text.slice(text.indexOf("## Proof"), text.indexOf("\n## ", text.indexOf("## Proof") + 1));
  const listed = proof.slice(0, proof.indexOf("| Criterion"));
  assert.match(listed, /Not shown locally:/);
  assert.match(listed, /AC-3.*needs the vendor sandbox/);
  assert.doesNotMatch(listed, /none/);
  const rows = Object.fromEntries(proofTable(text).map((r) => [r[0], r]));
  assert.equal(rows["AC-3"][1], "not shown locally: needs the vendor sandbox");
  assert.match(rows["AC-1"][1], /E-[0-9a-f]{32}/);
  assert.match(rows["AC-2"][1], /E-[0-9a-f]{32}/);
});

test("P-3.4 a workspace run of two repos closed complete names both repos' aliases, each with its own integration head, in every row", async () => {
  dock.setControl({ exec: execRules(claimsOf({ steps: 2 })), model: { services: { "web-alpha": { build: { context: "." } }, "web-beta": { build: { context: "." } } } } });
  const { ws, repos } = makeWorkspace(root, "ws-p34", ["alpha", "beta"], { stateDir });
  const build = await createNewRulesBuild(tools, root, {
    name: "p34", workspace: ws, plan_opts: { steps: 2, repos: ["alpha", "beta"] },
    runtime: { checks: Object.fromEntries(claimsOf({ steps: 2 }).map((c, i) => [c, { ...checkFor(c), service: i ? "web-beta" : "web-alpha" }])) },
  });
  await buildToComplete(build, 2);
  const state = read(build.state_file);
  const heads = state.waves.at(-1).merge.heads;
  assert.notEqual(heads.alpha, heads.beta, "the two integration heads differ");
  assert.ok(Object.values(heads).every((h) => /^[0-9a-f]{40}$/.test(h)));
  const rows = proofTable(reportOf(build));
  assert.deepEqual(rows.map((r) => r[0]), ["AC-1", "AC-2"]);
  for (const [, , revision] of rows) {
    for (const alias of ["alpha", "beta"]) assert.ok(revision.includes(`${alias}@${heads[alias]}`), `${alias}@${heads[alias]} in ${revision}`);
  }
  assert.ok(repos.alpha && repos.beta);
});

test("F-007 a build over two waves: every proof row carries the receipts and the revision of the LAST merge, none of the first wave's", async () => {
  dock.setControl({ exec: execRules(claimsOf({ steps: 2 })) });
  const build = await createNewRulesBuild(tools, root, { name: "f007", repo: makeRepo(root, "f007", { stateDir }), plan_opts: { steps: 2 } });
  const wave = async (task, n) => {
    await D.call("route_wave", { run_id: build.run_id, candidates: [{ task_id: task }] });
    const { lane } = await D.iterate(build, task, `mkdir -p src && echo ${n} > src/f${n}.txt`);
    await D.attest(build, lane.lane_id, task);
    const merged = await D.merge(build);
    assert.equal(merged.all_checks_passed, true);
    await D.gateReview(build);
  };
  await wave("T-1", 1);
  await wave("T-2", 2);
  await D.call("close_impl_run", { run_id: build.run_id, outcome: "complete", reason: "fixture" });
  const state = read(build.state_file);
  const merges = state.waves.filter((w) => w.merge).map((w) => w.merge);
  assert.equal(merges.length, 2, "two merged waves");
  const [first, last] = merges;
  assert.notEqual(first.head_sha, last.head_sha, "the two merged heads differ");
  // wave 1 checked AC-1 only; wave 2 checked both again, with receipts of its own
  assert.deepEqual(Object.keys(last.runtime_evidence).sort(), ["AC-1", "AC-2"]);
  assert.ok(first.runtime_evidence["AC-1"], "AC-1 has a receipt on the first merge");
  assert.notEqual(first.runtime_evidence["AC-1"], last.runtime_evidence["AC-1"], "AC-1: the receipt ids differ between the waves");
  const text = reportOf(build);
  const rows = proofTable(text);
  assert.deepEqual(rows.map((r) => r[0]), ["AC-1", "AC-2"]);
  for (const [ac, proofCell, revision] of rows) {
    assert.ok(proofCell.includes(last.runtime_evidence[ac]), `${ac}: the last merge's receipt`);
    if (first.runtime_evidence[ac]) assert.ok(!proofCell.includes(first.runtime_evidence[ac]), `${ac}: not the first merge's receipt`);
    assert.ok(revision.includes(last.head_sha), `${ac}: the last merge's revision`);
    assert.ok(!revision.includes(first.head_sha), `${ac}: not the first merge's revision`);
  }
});

test("Proof table: a criterion with no receipt on the last merge reads no proof recorded with revision - (an aborted run)", async () => {
  const build = await createNewRulesBuild(tools, root, { name: "p35", repo: makeRepo(root, "p35", { stateDir }), plan_opts: { steps: 2 } });
  await D.call("close_impl_run", { run_id: build.run_id, outcome: "aborted", reason: "fixture" });
  const text = reportOf(build);
  assert.match(sectionAfterTitle(text), /^## Proof\n/);
  assert.deepEqual(proofTable(text), [["AC-1", "no proof recorded", "-"], ["AC-2", "no proof recorded", "-"]]);
});

// last: it turns old-rules creation on for the rest of this process
test("P-3.3 an old-rules run's report has no ## Proof section, keeps QA receipts and its first line after the title is the legacy-rules note", async () => {
  setLegacyRules(true);
  const repo = makeRepo(root, "p33", { stateDir });
  const plan = writePlan(root, "p33", { steps: 1 });
  const run = await tools.create_impl_run.run({ repo, plan_path: plan, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: {} });
  assert.equal(read(run.state_file).rules_note, "legacy rules (test harness)");
  await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted", reason: "fixture" });
  const text = reportOf(run);
  assert.equal(text.split("\n")[2], "legacy rules (test harness)");
  assert.doesNotMatch(text, /## Proof/);
  assert.ok(text.includes("## QA receipts"));
});
