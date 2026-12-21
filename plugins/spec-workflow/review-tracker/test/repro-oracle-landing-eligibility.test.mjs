import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { parsePlan, registerImplTools } from "../server/impl.mjs";
import { oracleDigest } from "../server/reference-oracle.mjs";
import { contractPlanText } from "./helpers/contract-fixture.mjs";

const ref = "src/ref/price.mjs";
const price = "test/oracle/price.oracle.mjs";
const tax = "test/oracle/tax.oracle.mjs";

function digestFor(paths) {
  const files = paths.map((path) => ({ path, sha256: "a".repeat(64) }));
  return { files, digest: oracleDigest(files) };
}

async function land(t, { task, oracles, prior = {}, digests, base, wave, changed }) {
  const lane = { id: "L-1", task_id: task.id, wave, branch: "lane-one", status: "done" };
  let state = {
    kind: "implement", run_id: "fixture", status: "open", handover: 1,
    repo: "/fixture", base_sha: "base0", integration_branch: "integration",
    integration_head: base, wave, task_seq: 3, review_contract_version: 0,
    repro_container: { on: false },
    waves: [{ n: wave, base_sha: base, lanes: [lane.id], task_ids: [task.id] }],
    lanes: [lane], tasks: [{ ...task, status: "done", history: [] }],
    acs: [], verification: [], merge_checks: [],
    reference_oracles: oracles, reference_freeze: structuredClone(prior),
  };

  const files = new Map();
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) =>
    files.has(file) ? files.get(file) : readFile(file, ...args));
  t.mock.method(fs, "writeFileSync", (file, value) => files.set(file, value));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "rmSync", (file) => files.delete(file));

  const tools = {};
  registerImplTools(tools, {
    ToolError: Error,
    loadRun: () => structuredClone(state),
    saveRun: (next) => { state = structuredClone(next); },
    requireOpen: () => {},
    nowIso: () => "2026-12-20T00:00:00.000Z",
    pushEvent: () => {},
    shq: String,
    git: (_repo, [cmd]) => cmd === "rev-parse" ? base : "",
  });

  const args = { run_id: state.run_id };
  const assignment = tools.assign_wave_merge.run(args);
  files.set(assignment.result_path, JSON.stringify({
    wave, base_sha: base, head_sha: "merged-head",
    merged: [{ lane: lane.id, branch: lane.branch, sha: "merged-head" }],
    already: [], conflicts: [], errors: [], changed_paths: changed,
    reference_digests: digests,
  }));
  const result = await tools.record_wave_merge.run(args);
  assert.deepEqual(result.merged, [lane.id]);
  return state.reference_freeze;
}

test("one landing reference task freezes both declared oracles", async (t) => {
  const plan = contractPlanText({
    steps: [
      { n: 2, files: [ref, price, tax] },
      { n: 3, files: ["src/price.mjs"], depends: [2] },
      { n: 4, files: ["src/tax.mjs"], depends: [2] },
    ],
    acs: [
      { ac: "AC-4", step: 3, cmd: `node ${price}` },
      { ac: "AC-5", step: 4, cmd: `node ${tax}` },
    ],
    extra: [
      "## Reference oracles", "",
      `- AC-4: reference step 2; files \`${ref}\`, \`${price}\`; corpus \`corpus/price/\`; interface price(order)`,
      `- AC-5: reference step 2; files \`${ref}\`, \`${tax}\`; corpus \`corpus/tax/\`; interface tax(order)`,
    ].join("\n"),
  });
  const parsed = parsePlan(plan, process.env.PATH, process.cwd());
  assert.deepEqual(parsed.problems, []);
  const digests = {
    "AC-4": digestFor([ref, price]),
    "AC-5": digestFor([ref, tax]),
  };
  const frozen = await land(t, {
    task: parsed.tasks.find(({ id }) => id === "T-2"),
    oracles: parsed.referenceOracles, digests, base: "base0", wave: 1,
    changed: [ref, price, tax],
  });
  assert.deepEqual(frozen, {
    "AC-4": { ...digests["AC-4"], wave: 1, head_sha: "merged-head" },
    "AC-5": { ...digests["AC-5"], wave: 1, head_sha: "merged-head" },
  });
});

test("landing unrelated changes leaves the freeze at the original merge", async (t) => {
  for (const approvalBase of ["base2", "base1"]) {
    await t.test(`approval at ${approvalBase}`, async (t) => {
      const digests = { "AC-4": digestFor([ref, price]) };
      const prior = { "AC-4": { ...digests["AC-4"], wave: 1, head_sha: "base1" } };
      const task = { id: "T-3", protected_edits: [{ path: ref, base_sha: approvalBase }] };
      const frozen = await land(t, {
        task, oracles: [{ ac: "AC-4", step: 2, files: [ref, price] }],
        prior, digests, base: "base2", wave: 3, changed: ["src/price.mjs"],
      });
      assert.deepEqual(frozen, prior);
    });
  }
});
