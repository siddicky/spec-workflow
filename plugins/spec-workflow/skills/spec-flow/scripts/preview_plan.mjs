#!/usr/bin/env node
// Read-only build preview: runs spec-ralph's own plan parser on a plan and prints what each wave
// merge and each task will execute. Usage: node preview_plan.mjs <plan.md> [repo]
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
// spec-ralph's own parser, from the review-tracker bundled with this plugin (skills/spec-flow/scripts -> plugin root).
import { parsePlan, STEP_CLIP } from "../../../review-tracker/server/impl.mjs";

const [plan, repoArg] = process.argv.slice(2);
if (!plan) { console.error("usage: preview_plan.mjs <plan.md> [repo]"); process.exit(2); }
const repo = path.resolve(repoArg ?? execSync("git rev-parse --show-toplevel", { cwd: path.dirname(path.resolve(plan)) }).toString().trim());
const pathEnv = execSync(`zsh -lc 'printf %s "$PATH"'`).toString();
{
  const r = parsePlan(fs.readFileSync(plan, "utf8"), pathEnv, repo);
  console.log(JSON.stringify({
    every_wave_merge: [...r.verification.map((v) => v.cmd), ...r.mergeChecks.map((m) => `${m.ac}: ${m.cmd}`)],
    verification_bullets_skipped: r.skippedVerification,
    tasks: r.tasks.map((t) => ({ id: t.id, title: t.title, depends_on: t.depends_on, checks: t.local_checks.map((c) => `${c.ac}: ${c.cmd}`), attest_only: t.attest_only, ...(t.step_text.length >= STEP_CLIP ? { clipped: `step text cut at ${STEP_CLIP} chars; lanes and attesters see only that` } : {}) })),
    // tasks route_wave can start at once (no dependencies), in plan order; the first wave takes up to max_lanes of
    // them that declare no shared file
    wave_1: r.tasks.filter((t) => !t.depends_on.length).map((t) => t.id),
    protected_paths: r.protectedPaths,
    warnings: r.warnings,
    problems: r.problems,
  }, null, 1));
}
