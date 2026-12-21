import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";
import { oracleDigest } from "../server/reference-oracle.mjs";

test("an unused task approval cannot re-freeze a path changed outside its landing", async (t) => {
  for (const source of ["a previously verified lane", "the integration head before this merge"]) {
    await t.test(source, async (t) => {
      const ref = "src/ref/price.mjs";
      const harness = "test/oracle/price.oracle.mjs";
      const production = "src/price.mjs";
      const oldFiles = [{ path: ref, sha256: "a".repeat(64) }, { path: harness, sha256: "b".repeat(64) }];
      const newFiles = [{ path: ref, sha256: "c".repeat(64) }, oldFiles[1]];
      const original = { files: oldFiles, digest: oracleDigest(oldFiles), wave: 1, head_sha: "frozen-head" };
      const sibling = source === "a previously verified lane";
      const base = sibling ? "frozen-head" : "integration-base";
      const approved = { id: "L-3", task_id: "T-3", wave: 2, branch: "lane-approved", status: "done", last_head_sha: "approved-head" };
      const older = { id: "L-1", task_id: "T-1", wave: 1, branch: "lane-older", status: "done", last_head_sha: "older-head" };
      let state = {
        kind: "implement", run_id: "fixture", status: "open", handover: 1,
        repo: "/fixture", base_sha: "original-base", integration_branch: "integration",
        integration_head: base, wave: 2, task_seq: 3, review_contract_version: 0,
        repro_container: { on: false },
        waves: [
          { n: 1, merge: { head_sha: original.head_sha } },
          { n: 2, base_sha: base, lanes: [approved.id], task_ids: [approved.task_id] },
        ],
        lanes: [approved, ...(sibling ? [older] : [])],
        tasks: [
          { id: approved.task_id, status: "done", history: [], protected_edits: [{ path: ref, base_sha: base }] },
          ...(sibling ? [{ id: older.task_id, status: "done", history: [] }] : []),
        ],
        acs: [], verification: [], merge_checks: [],
        reference_oracles: [{ ac: "AC-4", step: 2, files: [ref, harness] }],
        reference_freeze: { "AC-4": original },
      };
      const files = new Map();
      const read = fs.readFileSync;
      t.mock.method(fs, "readFileSync", (name, ...args) => files.has(name) ? files.get(name) : read(name, ...args));
      t.mock.method(fs, "writeFileSync", (name, contents) => files.set(name, contents));
      t.mock.method(fs, "mkdirSync", () => {});
      t.mock.method(fs, "rmSync", (name) => files.delete(name));

      const tools = {};
      registerImplTools(tools, {
        ToolError: Error,
        loadRun: () => structuredClone(state),
        saveRun: (next) => { state = structuredClone(next); },
        requireOpen: () => {},
        nowIso: () => "2026-12-20T00:00:00.000Z",
        pushEvent: () => {},
        shq: String,
        git: (_repo, args) => {
          if (args[0] === "rev-parse") return base;
          if (args[0] === "diff") return args.join(" ").includes("approved-head") ? production : ref;
          return "";
        },
      });
      const args = { run_id: state.run_id };
      const assignment = tools.assign_wave_merge.run(args);
      files.set(assignment.result_path, JSON.stringify({
        wave: 2, base_sha: base, head_sha: "merged-head",
        merged: [
          ...(sibling ? [{ lane: older.id, branch: older.branch, sha: "older-merge" }] : []),
          { lane: approved.id, branch: approved.branch, sha: "merged-head" },
        ],
        already: [], conflicts: [], errors: [], changed_paths: [ref, production],
        reference_digests: { "AC-4": { files: newFiles, digest: oracleDigest(newFiles) } },
      }));
      await tools.record_wave_merge.run(args);
      assert.deepEqual(state.reference_freeze["AC-4"], original);
    });
  }
});
