import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  claimsOf, createNewRulesBuild, execRules, installFakeDocker, makeRepo, read,
} from "./helpers/realign.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-ship-archive-copy-");
putRealGitFirstOnPath();

const planOpts = { steps: 2 };
installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf(planOpts)),
});
const { tools } = await import("../server/review-tracker.mjs");

async function closeBuild(name, repo) {
  const run = await createNewRulesBuild(tools, env.root, { name, repo, plan_opts: planOpts });
  await tools.close_impl_run.run({ run_id: run.run_id, outcome: "aborted", reason: "stopped" });
  return run;
}

test("archived decision survives report copy errors", async (t) => {
  for (const mode of ["report-directory", "staging-unavailable"]) {
    await t.test(mode, async () => {
      const repo = makeRepo(env.root, mode, { stateDir: env.stateDir });
      const earlier = await closeBuild(`${mode}-earlier`, repo);
      const later = await closeBuild(`${mode}-later`, repo);
      const trackerFolder = path.dirname(later.state_file);
      const archiveName = fs.readdirSync(trackerFolder)
        .find((file) => file.startsWith(`tracker-${earlier.run_id}-`));
      assert.ok(archiveName, "the later build archived the earlier tracker");

      const savedTracker = path.join(trackerFolder, archiveName);
      const copiedTracker = path.join(env.stateDir, "records", earlier.run_id, "tracker.json");
      const copiedReport = path.join(path.dirname(copiedTracker), "report.md");
      const previous = read(copiedTracker);
      const oldTmp = process.env.TMPDIR;
      if (mode === "report-directory") {
        fs.unlinkSync(copiedReport);
        fs.mkdirSync(copiedReport);
      } else {
        const unavailable = path.join(env.root, "file-used-as-temp-directory");
        fs.writeFileSync(unavailable, "fixture");
        process.env.TMPDIR = unavailable;
      }

      let result;
      try {
        result = await tools.record_ship_decision.run({
          run_id: earlier.run_id,
          decision: "no_pull_request",
          by: "Operator",
          reason: "wait for review",
        });
      } finally {
        if (oldTmp === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = oldTmp;
      }

      assert.equal(result.decision, "no_pull_request");
      const saved = read(savedTracker);
      assert.equal(saved.ship_decisions.at(-1).reason, "wait for review");

      const prefix = "record copy failed: ";
      const failures = saved.events.filter(({ what }) => what.startsWith(prefix));
      if (mode === "staging-unavailable" && failures.length === 0) {
        assert.match(fs.readFileSync(copiedReport, "utf8"), /wait for review/);
        assert.deepEqual(read(copiedTracker).ship_decisions, saved.ship_decisions);
      } else {
        assert.equal(failures.length, 1);
        assert.ok(failures[0].what.slice(prefix.length).trim(), "record the copy failure reason");
        assert.deepEqual(read(copiedTracker), previous);
      }
    });
  }
});
