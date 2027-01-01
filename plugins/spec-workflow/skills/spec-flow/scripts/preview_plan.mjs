#!/usr/bin/env node
// Read-only build preview: runs spec-ralph's own plan parser on a plan and prints what each wave
// merge and each task will execute, and which pins the wave gate is shown as required coverage. Usage: node preview_plan.mjs <plan.md> [repo]
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

// A plan with "## Repos" changes several repos of a workspace: the second argument is then the workspace root
// (default: the nearest .spec-workspace.json above the plan); otherwise it is the repo (default: the plan's git toplevel).
const args = process.argv.slice(2);
const contested = args.includes("--contested");
const laneArgs = args.filter((arg) => arg.startsWith("--max-lanes="));
const maxLanes = laneArgs.length ? Number(laneArgs[0].slice("--max-lanes=".length)) : undefined;
if (laneArgs.length > 1 || (maxLanes !== undefined && (!Number.isInteger(maxLanes) || maxLanes < 1 || maxLanes > 8))) {
  console.error("--max-lanes requires one integer between 1 and 8");
  process.exit(2);
}
const [plan, rootArg] = args.filter((arg) => arg !== "--contested" && !arg.startsWith("--max-lanes="));
if (!plan) { console.error("usage: preview_plan.mjs <plan.md> [repo | workspace] [--contested] [--max-lanes=N]"); process.exit(2); }
// The login shell's PATH, which the plan's commands are resolved against. It costs a login shell start, so it runs in the
// background while the modules load and the repo is found, and is awaited just before the parser needs it.
const loginPath = (() => {
  const child = spawn("zsh", ["-lc", 'printf %s "$PATH"'], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end();
  // its standard error is passed on only once the shell has been waited for, so a run that exits early prints none of it
  process.on("exit", () => { try { child.kill(); } catch {} });
  const chunks = [];
  const errChunks = [];
  child.stdout.on("data", (c) => chunks.push(c));
  child.stderr.on("data", (c) => errChunks.push(c));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => (errChunks.length && process.stderr.write(Buffer.concat(errChunks)), code === 0 ? resolve(Buffer.concat(chunks).toString()) : reject(new Error(`Command failed: zsh -lc 'printf %s "$PATH"' (${signal ?? `exit ${code}`})`))));
  });
})();
loginPath.catch(() => {});
// spec-ralph's own parser, from the review-tracker bundled with this plugin (skills/spec-flow/scripts -> plugin root).
const { parsePlan, planRepos, previewBase, selectWave, STEP_CLIP } = await import("../../../review-tracker/server/impl.mjs");
const { findWorkspace, workspaceRepos } = await import("../../../review-tracker/server/workspace.mjs");
const { engineeringProfiles } = await import("../../../review-tracker/server/verification-tier.mjs");
const { planningProfile } = await import("../../../review-tracker/server/planning-profile.mjs");
const { jevAvailability } = await import("../../../review-tracker/server/jev.mjs");
const text = fs.readFileSync(plan, "utf8");
const multi = planRepos(text) !== null;
let repo = null;
let ws = null;
if (multi) {
  const root = rootArg ? path.resolve(rootArg) : findWorkspace(path.resolve(plan));
  if (!root) { console.error(`the plan declares "## Repos" but no ${".spec-workspace.json"} was found above ${plan}; pass the workspace root`); process.exit(2); }
  ws = { root, repos: workspaceRepos(root) };
} else if (rootArg) repo = path.resolve(rootArg);
else {
  // the plan's git toplevel; a plan outside any git repository is one line on standard error, not a stack trace
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: path.dirname(path.resolve(plan)), encoding: "utf8" });
  if (top.status !== 0 || !top.stdout.trim()) { console.error(`${plan} is not inside a git repository; pass the repo as the second argument`); process.exit(2); }
  repo = path.resolve(top.stdout.trim());
}
const pathEnv = await loginPath;
{
  // PD-12: "Builds on:" paths are checked in the base commit of each repo: the tip of the recipe's base_branch when the repo
  // has a readable recipe, else the checked-out commit. Which commit was checked is printed.
  const checked = ws ? Object.fromEntries((planRepos(text)?.aliases ?? []).filter((a) => Object.hasOwn(ws.repos, a)).map((a) => [a, previewBase(ws.repos[a])])) : { repo: previewBase(repo) };
  const base = ws ? Object.fromEntries(Object.entries(checked).map(([a, b]) => [a, b.commit])) : checked.repo.commit;
  const r = parsePlan(text, pathEnv, repo, ws, base);
  for (const [a, b] of Object.entries(checked)) if (!b.commit) r.problems.push(`${ws ? `repo ${a}` : "the repo"}: no base commit to check "Builds on:" paths in (${b.source})`);
  const engineering = engineeringProfiles(text, r.acs, r.tasks);
  const wave = selectWave(r.tasks, { maxLanes });
  console.log(JSON.stringify({
    ...(ws ? { workspace: ws.root, repos: Object.fromEntries((r.repos ?? []).map((a) => [a, ws.repos[a]])) } : {}),
    planning_profile: planningProfile(r, { contested }),
    ...(engineering.profile ? { engineering_profile: engineering.profile } : {}),
    ...(Object.keys(engineering.tasksById).length ? { engineering_task_profiles: engineering.tasksById } : {}),
    every_wave_merge: [...r.verification.map((v) => v.cmd), ...r.mergeChecks.map((m) => `${m.ac}: ${m.cmd}`)],
    verification_bullets_skipped: r.skippedVerification,
    tasks: r.tasks.map((t) => ({ id: t.id, title: t.title, ...(t.acceptance ? { acceptance: t.acceptance } : {}), ...(t.repo !== undefined ? { repo: t.repo } : {}), depends_on: t.depends_on, checks: t.local_checks.map((c) => `${c.ac}: ${c.cmd}`), attest_only: t.attest_only, declared_effects: t.declared_effects, ...(t.step_text.length >= STEP_CLIP ? { clipped: `step text cut at ${STEP_CLIP} chars; lanes and attesters see only that` } : {}) })),
    wave_1: wave.picked.map(({ task }) => task.id),
    wave_1_reasons: wave.reasons,
    // the pins of every AC: no lane writes them first; the wave gate's verify lane is shown them as required coverage
    gate_pins: r.acs.filter((a) => a.pins?.length).map((a) => ({ ac: a.ac, pins: a.pins.map((p) => `${p.id}: ${p.text}`) })),
    // ACs without a pin: a "no test:" line gives the reason; null means the plan says nothing about testing the AC
    unpinned_acs: r.acs.filter((a) => !a.pins?.length).map((a) => ({ ac: a.ac, no_test: a.no_test ? `${a.no_test.kind}${a.no_test.reason ? ` — ${a.no_test.reason}` : ""}` : null })),
    // the commit each repo's "Builds on:" paths were checked in, and why that one
    builds_on_checked_in: checked,
    protected_paths: r.protectedPaths,
    reference_oracles: r.referenceOracles,
    warnings: r.warnings,
    // how a build would review test edits from this shell (create_impl_run reports the server's own view): TypeSafe, or only the heuristic
    test_edit_review: { typesafe: jevAvailability(), fallback: "heuristic" },
    problems: [...r.problems, ...engineering.problems],
  }, null, 1));
}
