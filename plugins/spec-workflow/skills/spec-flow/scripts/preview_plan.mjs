#!/usr/bin/env node
// Read-only build preview: runs spec-ralph's own plan parser on a plan and prints what each wave
// merge and each task will execute, and which tasks start with a red phase (pins). Usage: node preview_plan.mjs <plan.md> [repo]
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
    tasks: r.tasks.map((t) => ({ id: t.id, title: t.title, depends_on: t.depends_on, checks: t.local_checks.map((c) => `${c.ac}: ${c.cmd}`), attest_only: t.attest_only, ...(t.pins?.length ? { pins: t.pins.map((p) => `${p.id} (${p.ac}): ${p.text}`), red_first: true } : {}), ...(t.step_text.length >= STEP_CLIP ? { clipped: `step text cut at ${STEP_CLIP} chars; lanes and attesters see only that` } : {}) })),
    // tasks route_wave can start at once (no dependencies), in plan order; the first wave takes up to max_lanes of
    // them that declare no shared file
    wave_1: r.tasks.filter((t) => !t.depends_on.length).map((t) => t.id),
    // pins of an AC that several steps deliver: no task writes them red-first; the wave gate's verify lane is shown them
    merge_pins: r.acs.filter((a) => !a.local && a.pins?.length).map((a) => ({ ac: a.ac, pins: a.pins.map((p) => `${p.id}: ${p.text}`) })),
    // ACs without a pin: a "no test:" line gives the reason; null means the plan says nothing about testing the AC
    unpinned_acs: r.acs.filter((a) => !a.pins?.length).map((a) => ({ ac: a.ac, no_test: a.no_test ? `${a.no_test.kind}${a.no_test.reason ? ` — ${a.no_test.reason}` : ""}` : null })),
    test_runner: r.testRunner,
    protected_paths: r.protectedPaths,
    warnings: r.warnings,
    problems: r.problems,
  }, null, 1));
}
