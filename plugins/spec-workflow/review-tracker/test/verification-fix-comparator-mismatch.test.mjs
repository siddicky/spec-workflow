import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  applyDelta,
  environmentReceipt,
  failureEvidence,
} from "../bin/check-delta.mjs";
import {
  drivers,
  git,
  makeRepo,
  read,
  tmpRoot,
  write,
} from "./helpers/realign.mjs";

test("P-6.1 a fix check gets no delta credit from a comparator-mismatched baseline", async (t) => {
  const root = tmpRoot("rt-fix-comparator-");
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  process.env.REVIEW_TRACKER_JEV_FAKE = "1";
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
  setLegacyRules(true);
  const { call } = drivers(tools);
  const command = "sh -c 'echo ERROR known issue; exit 1'";
  const repo = makeRepo(root, "repo", { stateDir });
  const plan = path.join(root, "fixture.plan.md");
  write(plan, `# Fixture
> Status: APPROVED by user

## Steps

1. **Keep the readme.** Files: \`README.md\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`${command}\`
`);

  const build = await call("create_impl_run", {
    plan_path: plan,
    repo,
    path_env: process.env.PATH,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  });
  await call("resolve_task", {
    run_id: build.run_id,
    task_id: "T-1",
    resolution: "on_base",
    reason: "fixture",
  });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  const assigned = await call("assign_wave_merge", { run_id: build.run_id });
  const environment = environmentReceipt(repo, process.env.PATH, []);

  const row = (name) => {
    const log = path.join(path.dirname(assigned.result_path), name);
    fs.writeFileSync(log, "ERROR known issue\n");
    const evidence = failureEvidence(log);
    return {
      cmd: command,
      exit: 1,
      timed_out: false,
      log,
      sigs: evidence.sigs,
      failure_evidence: evidence,
      setup_succeeded: true,
      environment,
    };
  };
  const baseline = row("baseline-1.log");
  const candidate = row("verification-1.log");
  write(assigned.result_path, {
    wave: 1,
    base_sha: git(repo, "rev-parse", "HEAD"),
    head_sha: git(repo, "rev-parse", "HEAD"),
    merged: [],
    already: [],
    conflicts: [],
    errors: [],
    changed_paths: [],
    check_contract_version: 1,
    baseline: [{
      ...baseline,
      comparator: 1,
      digest: crypto.createHash("sha256")
        .update(fs.readFileSync(baseline.log))
        .digest("hex"),
    }],
    verification: [candidate],
    merge_checks: [],
    local_checks: [],
  });
  const first = await call("record_wave_merge", { run_id: build.run_id });
  assert.equal(first.all_checks_passed, true, JSON.stringify(first));

  const state = read(build.state_file);
  state.verification_baseline.checks[0].comparator = 0;
  state.remote_incidents = [];
  state.tasks[0].status = "done";
  delete state.tasks[0].resolution;
  state.tasks[0].local_checks = [{
    ac: null,
    cmd: command,
    delta_of: 0,
  }];
  write(build.state_file, state);

  const retry = await call("retry_wave_verification", {
    run_id: build.run_id,
  });
  const check = read(retry.manifest_file).checks.local.find(
    (entry) => entry.cmd === command,
  );
  assert.ok(check, "the fix check is present in the retry manifest");

  const judged = applyDelta(check, candidate);
  assert.notEqual(judged.delta_ok, true, JSON.stringify({ check, judged }));
});
