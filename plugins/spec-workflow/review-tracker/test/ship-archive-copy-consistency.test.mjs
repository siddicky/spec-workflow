import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, execRules, installFakeDocker, makeRepo, read } from "./helpers/realign.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-ship-copy-consistency-");
putRealGitFirstOnPath();

const opts = { steps: 2 };
installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf(opts)),
});
const { tools } = await import("../server/review-tracker.mjs");

async function closeBuild(name, repo) {
  const run = await createNewRulesBuild(tools, env.root, { name, repo, plan_opts: opts });
  const result = await tools.close_impl_run.run({ run_id: run.run_id, outcome: "aborted", reason: "stopped" });
  return { ...run, report: result.report };
}

test("a failed archived copy update preserves the prior copy and records the reason", async (t) => {
  for (const mode of ["missing-report", "wrong-run-report", "tracker-rename"]) {
    await t.test(mode, async (st) => {
      const repo = makeRepo(env.root, mode, { stateDir: env.stateDir });
      const earlier = await closeBuild(`${mode}-earlier`, repo);
      const later = await closeBuild(`${mode}-later`, repo);
      const dir = path.dirname(later.state_file);
      const archive = fs.readdirSync(dir).find((file) => file.startsWith(`tracker-${earlier.run_id}-`));
      assert.ok(archive);
      const laterReport = fs.readFileSync(later.report);
      const copyDir = path.join(env.stateDir, "records", earlier.run_id);
      const trackerCopy = path.join(copyDir, "tracker.json");
      const reportCopy = path.join(copyDir, "report.md");
      const priorTracker = fs.readFileSync(trackerCopy);

      if (mode === "missing-report") fs.unlinkSync(reportCopy);
      if (mode === "wrong-run-report") fs.writeFileSync(reportCopy, "- run: i-unrelated\n");
      const priorReport = fs.existsSync(reportCopy) ? fs.readFileSync(reportCopy) : null;
      const rename = fs.renameSync;
      const fault = mode === "tracker-rename" ? st.mock.method(fs, "renameSync", (from, to) => {
        if (to === trackerCopy) throw Object.assign(new Error("tracker copy replacement refused"), { code: "EACCES" });
        return rename(from, to);
      }) : null;

      let decision;
      try {
        decision = await tools.record_ship_decision.run({
          run_id: earlier.run_id, decision: "no_pull_request", by: "Operator", reason: "wait for review",
        });
      } finally {
        fault?.mock.restore();
      }

      assert.equal(decision.decision, "no_pull_request");
      assert.deepEqual(fs.readFileSync(later.report), laterReport);
      const saved = read(path.join(dir, archive));
      assert.equal(saved.ship_decisions.at(-1).reason, "wait for review");

      const report = fs.existsSync(reportCopy) ? fs.readFileSync(reportCopy) : null;
      if (mode !== "tracker-rename" && report?.toString().includes(`- run: ${earlier.run_id}\n`)
          && report.toString().includes("wait for review")) {
        assert.deepEqual(fs.readFileSync(trackerCopy), fs.readFileSync(path.join(dir, archive)));
        return;
      }

      const prefix = "record copy failed: ";
      const failures = saved.events.filter(({ what }) => what.startsWith(prefix));
      assert.equal(failures.length, 1);
      assert.ok(failures[0].what.slice(prefix.length).trim());
      assert.deepEqual(fs.readFileSync(trackerCopy), priorTracker);
      assert.deepEqual(report, priorReport);
    });
  }
});
