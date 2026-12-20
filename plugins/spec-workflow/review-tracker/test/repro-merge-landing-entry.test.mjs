import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

test("a passing required reproduction counts with the container off when the landing entry is omitted", async (t) => {
  const lane = { id: "L-1", task_id: "T-1", wave: 1, branch: "lane-one", status: "done" };
  const cmd = "node --test tests/repro.test.mjs";
  let state = {
    kind: "implement", run_id: "fixture", status: "open", handover: 1,
    repo: "/fixture", base_sha: "base0", integration_branch: "integration",
    wave: 1, task_seq: 1, review_contract_version: 0,
    repro_container: { on: false },
    waves: [{ n: 1, lanes: [lane.id], task_ids: ["T-1"] }],
    lanes: [lane],
    tasks: [{
      id: "T-1", status: "done", history: [],
      repros: [{ id: "R-1", cmd, status: "verified", passed: { lane: lane.id }, runs: [] }],
    }],
    acs: [], verification: [], merge_checks: [],
  };
  const files = new Map();
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...options) =>
    files.has(file) ? files.get(file) : readFile(file, ...options));
  t.mock.method(fs, "writeFileSync", (file, value) => files.set(file, value));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "rmSync", (file) => files.delete(file));

  const tools = {};
  registerImplTools(tools, {
    ToolError: Error,
    loadRun: () => structuredClone(state),
    saveRun: (next) => { state = structuredClone(next); },
    requireOpen: () => {},
    nowIso: () => "2026-12-08T00:00:00.000Z",
    pushEvent: () => {},
    shq: String,
    git: (_repo, [subcommand]) => subcommand === "rev-parse" ? "base0" : "",
  });

  const args = { run_id: state.run_id };
  const assignment = tools.assign_wave_merge.run(args);
  const manifest = JSON.parse(files.get(assignment.manifest_file));
  assert.deepEqual(manifest.checks.merge.map((row) => row.repros.map((repro) => repro.id)), [["T-1/R-1"]]);
  files.set(assignment.result_path, JSON.stringify({
    wave: 1, base_sha: "base0", head_sha: "merged1",
    merged: [], changed_paths: [], already: [], conflicts: [], errors: [],
    merge_checks: manifest.checks.merge.map((row) => ({
      ...row, exit: 0, acceptance_valid: true, executed_count: 1,
    })),
  }));
  const recorded = await tools.record_wave_merge.run(args);
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded.failing));
});
