import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting } from "./routing-fixtures.mjs";

test("P-1.4 checks a changed menu against the saved vendors on resume", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-resume-vendors-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  resetRouting();
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
  const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
  setLegacyRules(true);

  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", [
    "-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ]);
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".spec-ralph/\n");
  git("add", ".");
  git("commit", "-qm", "base");

  const planPath = path.join(root, "routing.plan.md");
  fs.writeFileSync(planPath, [
    "# Routing resume fixture",
    "> Status: APPROVED by user on 2026-12-03",
    "",
    "## Steps",
    "1. **Touch a file.** Files: `src/a.mjs`.",
    "   Depends on: none",
    "",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | [static_assertion] [existing] `test -f README.md` |",
    "",
    "## Verification",
    "- `test -f README.md`",
  ].join("\n"));

  const changedMenu = {
    claude: [
      { tier: "quick", model: "claude-haiku-5-5", effort: "medium" },
      { tier: "standard", model: "claude-sonnet-5-5", effort: "high" },
      { tier: "high", model: "claude-opus-5-5", effort: "medium" },
    ],
    executor_vendor: { quick: "run", standard: "run", high: "run" },
  };
  const originalMenu = {
    ...changedMenu,
    codex: [
      { tier: "quick", model: "gpt-6.2-sol", effort: "low" },
      { tier: "standard", model: "gpt-6.2-sol", effort: "medium" },
      { tier: "high", model: "gpt-6.2-sol", effort: "high" },
    ],
  };
  const args = {
    repo, plan_path: planPath, path_env: process.env.PATH, setup_cmds: [],
    qa_mcp_servers: { playwright: null }, routing_ceiling: "standard",
  };
  const vendors = {
    executor: "claude",
    attester: "muse",
    gate_lanes: [{ lane: "claude", role: "verify" }, { lane: "muse", role: "discover" }],
  };

  const preflight = await tools.create_impl_run.run({
    ...args, ...vendors, routing: "live", routing_menu: changedMenu,
  }, true);
  assert.equal(preflight.ready, true, JSON.stringify(preflight.problems));

  const created = await tools.create_impl_run.run({
    ...args, ...vendors, routing: "live", routing_menu: originalMenu,
  });
  assert.deepEqual(created.routing.menu, originalMenu);

  await assert.rejects(
    () => tools.create_impl_run.run({ ...args, routing_menu: changedMenu }),
    /routing_menu cannot change on resume/,
  );
  pinRan(t, "R:routing-repro-resume-saved-vendors");
});
