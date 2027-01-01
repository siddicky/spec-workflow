import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  claimsOf, createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, write,
} from "./helpers/realign.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-ship-recorded-rows-");
putRealGitFirstOnPath();

const cmd = "test -f README.md";
const options = { steps: 2, verification: [cmd, cmd] };
installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf(options)),
});
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const executor = path.join(env.root, "executor.sh");
write(executor, "#!/bin/sh\nmkdir -p src && printf done > src/f1.txt && printf done > src/f2.txt\n");
fs.chmodSync(executor, 0o755);

test("a close keeps the independent results of identical commands", async (t) => {
  for (const mode of ["baseline-excused sibling", "two late deferrals"]) {
    await t.test(mode, async () => {
      const repo = makeRepo(env.root, mode.replaceAll(" ", "-"), { stateDir: env.stateDir });
      const run = await createNewRulesBuild(tools, env.root, {
        name: mode.replaceAll(" ", "-"), repo, plan_opts: options,
      });
      const run_id = run.run_id;
      await D.call("route_wave", { run_id, candidates: ["T-1", "T-2"] });
      for (const task of ["T-1", "T-2"]) {
        const { lane } = await D.iterate(run, task, executor);
        await D.attest(run, lane.lane_id, task);
      }
      const { result_path } = await D.assignMerge(run);
      const result = read(result_path);

      if (mode === "baseline-excused sibling") {
        const row = (sigs) => ({
          cmd, exit: 1, sigs, setup_succeeded: true, failure_evidence: { complete: true },
        });
        fs.rmSync(path.join(path.dirname(result_path), "baseline-1.log"), { force: true });
        result.baseline = [row(["baseline failure"])];
        result.verification = [
          row(["baseline failure"]),
          row(["baseline failure", "new failure"]),
        ];
      } else {
        const lanes = read(run.state_file).lanes;
        result.errors = lanes.map(({ id, branch }) => ({
          lane: id, branch, error: "branch was unavailable",
        }));
        result.merged = [];
        result.already = [];
        result.local_checks = lanes.map(({ task_id }) => ({ task_id, ac: "AC-1", cmd, exit: 1 }));
      }
      write(result_path, result);

      const merged = await D.call("record_wave_merge", { run_id });
      const closed = await D.call("close_impl_run", { run_id, outcome: "aborted" });
      const forCommand = closed.not_converged.filter(({ text }) => text.includes(cmd));
      if (mode === "baseline-excused sibling") {
        assert.equal(merged.failing.filter((row) => row.cmd === cmd).length, 1);
        assert.equal(forCommand.filter(({ kind }) => kind === "check").length, 1);
      } else {
        assert.equal(forCommand.filter(({ kind }) => kind === "deferred").length, 2);
      }
    });
  }
});
