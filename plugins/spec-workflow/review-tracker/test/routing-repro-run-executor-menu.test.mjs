import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pinRan } from "./routing-pins.mjs";

process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_JEV_FAKE = "1";
delete process.env.REVIEW_TRACKER_STATE_DIR;
const server = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "../server/review-tracker.mjs"));
const { tools, setLegacyRules } = await import(server.href);
setLegacyRules(true);

test("AC-1 rejects a missing tier list for the executor reached by run", async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "routing-repro-run-executor-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  fs.writeFileSync(path.join(repo, "README.md"), "fixture\n");
  const planPath = path.join(repo, "routing-repro-run-executor.plan.md");
  fs.writeFileSync(planPath, [
    "# Routing menu fixture",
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
    "",
  ].join("\n"));
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");

  const routingMenu = {
    codex: [
      { tier: "quick", model: "gpt-6.2-sol", effort: "low" },
      { tier: "standard", model: "gpt-6.2-sol", effort: "medium" },
      { tier: "high", model: "gpt-6.2-sol", effort: "high" },
    ],
    executor_vendor: { quick: "run", standard: "run", high: "run" },
  };
  const preflight = (routing_menu) => tools.create_impl_run.run({
    repo,
    plan_path: planPath,
    path_env: process.env.PATH,
    executor: "claude",
    attester: "codex",
    routing: "live",
    routing_menu,
    setup_cmds: [],
    qa_mcp_servers: { playwright: null },
  }, true);
  const control = await preflight({
    ...routingMenu,
    claude: [
      { tier: "quick", model: "claude-haiku-5-5", effort: "high" },
      { tier: "standard", model: "claude-sonnet-5-5", effort: "high" },
      { tier: "high", model: "claude-opus-5-5", effort: "medium" },
    ],
  });
  assert.equal(control.ready, true, JSON.stringify(control.problems));
  await assert.rejects(() => preflight(routingMenu), /routing_menu\.claude/);
  pinRan(t, "R:routing-repro-run-executor-menu");
});
