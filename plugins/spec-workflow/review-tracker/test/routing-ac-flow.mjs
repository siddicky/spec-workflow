// Shared build-and-drive fixtures of the routing AC-6 and AC-7 pin tests (model-routing plan step 5: floors,
// escalation and attester monotonicity). The environment a test file needs (its own HOME, state dir, companion
// root) is set by the file itself, before it imports the tracker; everything here is per-fixture state on top of
// that. Expected tiers and settings are written out in the tests (the plan's P-1.1 menu: claude quick
// claude-haiku-5-5/high, standard claude-sonnet-5-5/high, high claude-opus-5-5/medium; codex gpt-6.2-sol at low,
// medium, high), never read from the router or the menu file.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

export const FIXED_DATE = "2026-01-01T00:00:00Z";

export const git = (repo, ...args) =>
  execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE },
  }).trim();

export const write = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, v);
};
export const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

// A plan with one step per task (`steps`: {files, check, kind?, title?}), optional protected globs, a Stakes
// section. A check of kind "[behavioral] [new]" names a test file that does not exist on the base, so an
// iteration that does not create it fails (the ac03 P-3.5 pattern).
export function makePlan({ slug = "flow", steps, protectedPaths = [] }) {
  const rows = steps.map((s, i) => `| AC-${i + 1} | ${i + 1} | ${s.kind ?? "[static_assertion] [existing]"} \`${s.check}\` |`);
  return `# ${slug} plan
> Status: APPROVED by user on 2026-12-03

## Steps

${steps.map((s, i) => `${i + 1}. **${s.title ?? `Touch ${s.files}`}.** Files: \`${s.files}\`.\n   Depends on: none`).join("\n\n")}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
${rows.join("\n")}

## Verification

- \`${steps[0].check}\`

## Stakes

- Never acceptable:
  - a weakened verifier or a secret leaving this repo
- Routine scale and workflow: routine fixtures
${protectedPaths.length ? `\n## Protected paths\n\n${protectedPaths.map((p) => `- \`${p}\``).join("\n")}\n` : ""}`;
}

// The per-fixture flow helpers, bound to one test file's tools and temp root. A "fixture" is a repo plus a run;
// every fixture has its own directory with the same inner names, so two builds differ only in the temp root.
export function flow({ tools, root }) {
  const call = (name, args) => tools[name].run(args);
  let seq = 0;

  const makeRepo = (name) => {
    const repo = path.join(root, name, "repo");
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "fixture@localhost");
    git(repo, "config", "user.name", "fixture");
    write(path.join(repo, "README.md"), "base");
    write(path.join(repo, "NOTES.md"), "notes");
    write(path.join(repo, "LICENSE"), "mit");
    write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    return repo;
  };

  const build = async (label, planText, extra = {}) => {
    const name = `${label}-${seq++}`;
    const repo = makeRepo(name);
    const planFile = path.join(root, name, "p.plan.md");
    write(planFile, planText);
    const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
    return { name, repo, run };
  };

  const stateOf = (b) => read(b.run.state_file);
  const decisionsOf = (b, point, taskId) =>
    stateOf(b).routing.decisions.filter((d) => d.point === point && (taskId === undefined || d.task_id === taskId));
  const taskState = (b, id) => stateOf(b).tasks.find((t) => t.id === id);
  const laneOf = (b, id) => stateOf(b).lanes.find((l) => l.id === id);

  // the settings of a command: its --model/--effort (attest) or --executor-model/--executor-effort (iteration) values
  const settings = (command) => {
    const out = {};
    for (const m of command.matchAll(/\s'?--(executor-model|executor-effort|model|effort)'? '?([A-Za-z0-9._:/-]+)'?(?=\s)/g)) out[m[1]] = m[2];
    return out;
  };
  // "launch settings" of an executor: the --executor-lane, --executor-model and --executor-effort values of the lane's stored arguments
  const launchOf = (args) => Object.fromEntries(["--executor-lane", "--executor-model", "--executor-effort"].map((k) => [k, args.includes(k) ? args[args.indexOf(k) + 1] : null]));

  const runCommand = (command, executor) => {
    const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor };
    delete env.NODE_TEST_CONTEXT; // the lane command is not part of this test run
    const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env });
    assert.equal(ran.status, 0, ran.stderr);
  };

  const route = (b, ids = ["T-1"]) => call("route_wave", { run_id: b.run.run_id, candidates: ids.map((task_id) => ({ task_id })) });
  const assignIteration = (b, task_id = "T-1") => call("assign_lane_iteration", { run_id: b.run.run_id, task_id });
  // runs an assigned iteration with `executor` and records it
  const finishIteration = async (b, lane, executor) => {
    runCommand(lane.command, executor);
    return call("record_lane_iteration", { run_id: b.run.run_id, lane_id: lane.lane_id });
  };
  // `lane` is an assignment result ({lane_id}) or a lane record ({id})
  const assignAttest = (b, lane) => call("assign_lane_attest", { run_id: b.run.run_id, lane_id: lane.lane_id ?? lane.id });
  const recordAttest = (b, lane, at, verdict) => {
    const taskId = laneOf(b, lane.lane_id ?? lane.id).task_id;
    write(at.output_file, `ATTEST ${taskId}: ${verdict} — checked the diff and ran it\n`);
    return call("record_lane_attest", { run_id: b.run.run_id, lane_id: lane.lane_id ?? lane.id });
  };
  const approveEdit = (b, taskId, filePath) => call("approve_protected_edit", {
    run_id: b.run.run_id,
    task_id: taskId,
    expected_revision: stateOf(b).revision,
    reason: "the step needs the golden data refreshed",
    decision_ref: "op-approve-1",
    path: filePath,
    base_sha: b.run.base_sha,
  });

  return { call, build, stateOf, decisionsOf, taskState, laneOf, settings, launchOf, runCommand, route, assignIteration, finishIteration, assignAttest, recordAttest, approveEdit };
}
