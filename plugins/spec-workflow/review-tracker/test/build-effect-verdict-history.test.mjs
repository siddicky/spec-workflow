import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { drivers, makeRepo, write } from "./helpers/realign.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-effect-verdict-history-");
putRealGitFirstOnPath();

const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

test("the report retains a recorded effect verdict after the lane fixes the effect", { timeout: 30000 }, async () => {
  const repo = makeRepo(env.root, "repo", { recipe: "none" });
  const plan = path.join(env.root, "history.plan.md");
  write(plan, [
    "# Price plan",
    "> Status: APPROVED by user on 2026-12-30",
    "",
    "## Steps",
    "### Step 1. Add price",
    "Depends on: none",
    "Files: `src/price.mjs`",
    "Effects: none",
    "",
    "## AC trace table",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | [static_assertion] [new] `test -f src/price.mjs` |",
    "",
  ].join("\n"));

  let run;
  setLegacyRules(true);
  try {
    run = await D.call("create_impl_run", {
      plan_path: plan,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      setup_cmds: [],
      mutation: false,
      test_lifecycle: false,
    });
  } finally {
    setLegacyRules(false);
  }
  const call = (name, args = {}) => D.call(name, { run_id: run.run_id, ...args });
  await call("route_wave", { candidates: ["T-1"] });

  const first = await D.iterate(run, "T-1",
    `mkdir -p src && printf '%s\\n' 'import "node:fs";' > src/price.mjs`);
  assert.equal(first.rec.lane_status, "attesting");
  const laneId = first.lane.lane_id;
  const review = await call("assign_lane_attest", { lane_id: laneId });
  const reason = "filesystem access was out of scope";
  write(review.output_file, `FLAG E-1: PROBLEM — ${reason}\nATTEST T-1: FIXED — reviewed\n`);
  const rejected = await call("record_lane_attest", { lane_id: laneId });
  assert.equal(rejected.stance, "PARTIAL");
  assert.match(rejected.evidence, /filesystem access was out of scope/);

  const second = await D.iterate(run, "T-1",
    `printf '%s\\n' 'export const price = 5;' > src/price.mjs`);
  assert.equal(second.lane.lane_id, laneId);
  assert.equal(second.rec.lane_status, "attesting");
  assert.equal((await D.attest(run, laneId, "T-1")).stance, "FIXED");
  assert.equal((await D.merge(run)).all_checks_passed, true);
  await call("open_wave_gate");
  D.gateOpen(run);

  const { report } = await call("close_impl_run", { outcome: "complete" });
  const section = fs.readFileSync(report, "utf8").split("## Effect surface\n")[1]?.split("\n## ")[0] ?? "";
  assert.match(section, /pure changed production files: `src\/price\.mjs`/);
  assert.match(section, /E-1[^\n]*PROBLEM[^\n]*filesystem access was out of scope/);
});
