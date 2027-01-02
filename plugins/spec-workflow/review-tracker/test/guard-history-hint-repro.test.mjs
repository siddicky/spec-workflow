import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanChildEnv, initGitRepo, PLUGIN_ROOT, setupTestEnv } from "./helpers/env.mjs";
import { createReplayGuard } from "./helpers/replay-guard.mjs";

test("P-4.7 a squash-merged member containing the specs gets a bare SHA hint", async (t) => {
  const env = setupTestEnv("rt-guard-history-hint-");
  t.after(env.cleanup);
  const recorder = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/guard-record.mjs");

  for (const hasWorkspace of [false, true]) {
    await t.test(hasWorkspace ? "with a workspace alias" : "without a workspace alias", () => {
      const root = path.join(env.root, hasWorkspace ? "workspace" : "standalone");
      const { repo, specsDir, modelDir } = createReplayGuard(path.join(root, "app"));
      const other = initGitRepo(path.join(root, "other"));
      fs.rmSync(path.join(modelDir, "Coverage.json"));
      if (hasWorkspace) {
        fs.writeFileSync(path.join(root, ".spec-workspace.json"), JSON.stringify({ id: "demo" }));
      }

      const head = repo.head();
      const buildHead = repo.git("commit-tree", "HEAD^{tree}", "-m", "Branch before squash");
      const tracker = path.join(root, "tracker.json");
      fs.writeFileSync(tracker, JSON.stringify({
        slug: "demo",
        status: "closed",
        outcome: "complete",
        repos: { app: { path: repo.dir }, other: { path: other.dir } },
        final_heads: { app: buildHead, other: other.head() },
      }));

      const run = spawnSync(process.execPath, [
        recorder, specsDir, "demo", "KI-1", modelDir, tracker,
      ], {
        cwd: root,
        encoding: "utf8",
        env: cleanChildEnv({ TLC_CMD: "false" }),
      });
      assert.equal(run.status, 2, run.stderr);
      const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
      const attempts = fs.readdirSync(entryDir);
      assert.equal(attempts.length, 1);
      const result = JSON.parse(fs.readFileSync(path.join(entryDir, attempts[0], "result.json"), "utf8"));
      assert.equal(result.outcome, "blocked");
      assert.ok(result.reason.startsWith(`HEAD ${head} does not descend from the build head ${buildHead}`), result.reason);
      assert.ok(result.reason.endsWith(`record it with --commit ${head}`), result.reason);
    });
  }
});
