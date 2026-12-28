#!/usr/bin/env node
// Stands where the tracker's lane executor would be, for the S gate only: it writes an already authored commit's tree into
// the lane worktree and makes NO model call. The author and reviewer of the episode are the only agents.
import { execFileSync } from "node:child_process";
const sha = process.env.SIGNOFF_REPLAY_SHA;
if (!/^[0-9a-f]{40}$/.test(sha ?? "")) { console.error("SIGNOFF_REPLAY_SHA missing"); process.exit(1); }
execFileSync("git", ["read-tree", "-u", "--reset", sha]);
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "replayed", num_turns: 0, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: {}, session_id: "00000000-0000-4000-8000-000000000000" }));
