// Supplied changed-file evidence (plan step 8): every place a Verification command runs reads the paths its revision pair
// changed from $SPEC_RALPH_CHANGED_FILES, without git: the preflight probe (an empty list), host lane and merge checks
// (the runners' own files) and deployments (a read-only mount of the tracker's Compose model). A container check that
// needed git is blocked with a named reason and never reruns on the host. In-process, with the fake docker in the
// container, real lane and merge runners under scripted executors, and a host script that records what each run saw.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, makeRepo, makeWorkspace, checkFor, installFakeDocker, receiptsOf, createNewRulesBuild, passingPreflight, drivers } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-changed-files-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const dock = installFakeDocker(root, {});

const LIST_FILE = "/spec-ralph/changed-files.txt";
const GIT_ABSENT = "needs repository history: read the tracker-supplied changed-file list";
// the plan's literal list for the P-13.1 fixture, whose base..head changes exactly these two files
const P131_LIST = "scripts/x/check.sh\nsrc/a.ts\n";

// A host script that records, per run, its label, its working directory and the file $SPEC_RALPH_CHANGED_FILES names
// (or UNSET), into its own numbered file under $CAPTURE_DIR.
// Verification commands of one merge run side by side (wave-merge --check-concurrency), so the numbering is taken under a lock:
// two captures that count the directory at the same moment would write the same file.
const CAPTURE = `#!/bin/sh
until mkdir "$CAPTURE_DIR/.lock" 2>/dev/null; do sleep 0.01; done
n=$(ls "$CAPTURE_DIR" | wc -l | tr -d ' ')
{ echo "$1"; pwd -P; if [ -n "$SPEC_RALPH_CHANGED_FILES" ]; then cat "$SPEC_RALPH_CHANGED_FILES"; else echo UNSET; fi; } > "$CAPTURE_DIR/$n.txt"
rmdir "$CAPTURE_DIR/.lock"
`;
function captureDir(name) {
  const dir = path.join(root, `capture-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.CAPTURE_DIR = dir;
  return () => fs.readdirSync(dir).sort((a, b) => Number.parseInt(a) - Number.parseInt(b)).map((f) => {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const first = text.indexOf("\n"), second = text.indexOf("\n", first + 1);
    return { label: text.slice(0, first), cwd: text.slice(first + 1, second), content: text.slice(second + 1) };
  });
}

function planFile(name, { files, acCmd, verification }) {
  const file = path.join(root, `${name}.plan.md`);
  write(file, `# changed-files fixture\n> Status: APPROVED by user on 2026-12-07\n\n## Steps\n\n### Step 1. Change the files\nDepends on: none\nFiles: ${files.map((f) => `\`${f}\``).join(", ")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`${acCmd}\` |\n\n## Verification\n\n${verification.map((v) => `- \`${v}\``).join("\n")}\n`);
  return file;
}
const okRule = (claim, service = "web") => ({ when: `${service} echo ${claim}: ok`, stdout: `${claim}: ok\n` });
const latestReceipt = (run, claim) => receiptsOf(stateDir, run.run_id).filter((r) => r.claim === claim).sort((a, b) => a.finished_at.localeCompare(b.finished_at)).at(-1);
async function landLane(run, task, executor) {
  const { lane } = await D.iterate(run, task, executor);
  await D.attest(run, lane.lane_id, task);
  return lane;
}

// The P-13.1 fixture: one step whose lane adds scripts/x/check.sh and src/a.ts; the lane's AC check and the merge's
// Verification command both run the capture script on the host.
const VERIFY = "sh scripts/capture.sh verify";
const AC_CMD = "sh scripts/capture.sh ac1";
let evidenceFixture = null;
function landedEvidenceBuild() {
  evidenceFixture ??= (async () => {
    const captures = captureDir("p131");
    const repo = makeRepo(root, "p131", { stateDir, files: { "scripts/capture.sh": CAPTURE } });
    const claims = ["AC-1", commandClaim(VERIFY)];
    const run = await createNewRulesBuild(tools, root, {
      repo, plan: planFile("p131", { files: ["scripts/x/check.sh", "src/a.ts"], acCmd: AC_CMD, verification: [VERIFY] }),
      runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) }, params: { preflight_verification: true },
    });
    dock.setControl({ exec: claims.map((c) => ({ when: `web echo ${c}: ok`, stdout: `${c}: ok\n` })) });
    const before = dock.calls().length;
    await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const lane = await landLane(run, "T-1", "mkdir -p scripts/x src && echo check > scripts/x/check.sh && echo a > src/a.ts");
    const assigned = await D.assignMerge(run);
    const recorded = await D.call("record_wave_merge", { run_id: run.run_id });
    assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
    return { run, repo, lane, assigned, claims, calls: dock.calls().slice(before), captures: captures() };
  })();
  return evidenceFixture;
}

test("P-13.1 a merge deployment mounts the target's changed-file list read-only at /spec-ralph/changed-files.txt in the generated Compose model", async () => {
  const { run, calls, claims } = await landedEvidenceBuild();
  const deployments = path.join(stateDir, "orbstack", run.run_id);
  const merges = fs.readdirSync(deployments).filter((id) => fs.existsSync(path.join(deployments, id, "deployment.json")))
    .map((id) => read(path.join(deployments, id, "deployment.json"))).filter((d) => d.target.startsWith("merge:"));
  assert.equal(merges.length, 1, "one merge deployment started");
  const projectOf = (call) => call.args[call.args.indexOf("-p") + 1];
  const mergeUp = calls.find((c) => c.sub === "up" && projectOf(c) === merges[0].project);
  assert.ok(mergeUp, "the merge deployment's `up` was recorded");
  const mounts = mergeUp.mounts.web.filter((m) => m.target === LIST_FILE);
  assert.equal(mounts.length, 1, JSON.stringify(mergeUp.mounts));
  assert.equal(mounts[0].read_only, true);
  assert.equal(mounts[0].content, P131_LIST);
  // the container check of the Verification claim reads the same list through the mount
  const verifyExec = calls.filter((c) => c.sub === "exec" && c.argv.join(" ").includes(claims[1])).at(-1);
  assert.equal(verifyExec.mounted.SPEC_RALPH_CHANGED_FILES, P131_LIST);
});

test("P-13.2 every compose exec carries -e (--env) SPEC_RALPH_CHANGED_FILES=/spec-ralph/changed-files.txt and the preflight probe's file is empty", async () => {
  const { run, calls } = await landedEvidenceBuild();
  const preflightCalls = run.preflight.dockerCalls;
  const execs = [...preflightCalls, ...calls].filter((c) => c.sub === "exec");
  assert.ok(execs.length >= 3, `container checks ran: ${execs.length}`);
  for (const call of execs) {
    const exec = call.args.indexOf("exec");
    assert.ok(call.args.slice(exec, call.args.indexOf(call.service)).includes(`--env=SPEC_RALPH_CHANGED_FILES=${LIST_FILE}`), JSON.stringify(call.args));
    assert.equal(call.env.SPEC_RALPH_CHANGED_FILES, LIST_FILE);
  }
  const probes = preflightCalls.filter((c) => c.sub === "exec");
  assert.ok(probes.length >= 1, "the preflight probed in the container");
  for (const probe of probes) assert.equal(probe.mounted.SPEC_RALPH_CHANGED_FILES, "", "the preflight probe's list is empty");
});

test("P-13.3 the host lane check and the host merge check each read the literal changed-file list from SPEC_RALPH_CHANGED_FILES", async () => {
  const { run, captures, assigned } = await landedEvidenceBuild();
  const laneWorktree = fs.realpathSync(read(run.state_file).lanes.find((l) => l.task_id === "T-1").worktree);
  const laneRuns = captures.filter((c) => c.label === "ac1" && c.cwd === laneWorktree);
  assert.ok(laneRuns.length >= 1, JSON.stringify(captures));
  assert.equal(laneRuns.at(-1).content, P131_LIST, "the lane check after the executor reads base..lane head");
  const mergeRuns = captures.filter((c) => c.label === "verify" && c.cwd.includes("_merge"));
  assert.ok(mergeRuns.length >= 1, JSON.stringify(captures));
  assert.equal(mergeRuns.at(-1).content, P131_LIST, "the merge check reads base..merged head");
  assert.ok(!captures.some((c) => c.content === "UNSET\n"), "no host check ran without the variable");
  assert.equal(read(assigned.manifest_file).changed_from.length, 40);
});

test("a second wave's host lane, host merge and merge deployment read the cumulative run-base list, not the wave base's", async () => {
  const captures = captureDir("two-waves");
  const repo = makeRepo(root, "two-waves", { stateDir, files: { "scripts/capture.sh": CAPTURE } });
  const ac2Cmd = "sh scripts/capture.sh ac2";
  const plan = path.join(root, "two-waves.plan.md");
  write(plan, `# changed-files fixture\n> Status: APPROVED by user on 2026-12-07\n\n## Steps\n\n### Step 1. Add a\nDepends on: none\nFiles: \`src/a.ts\`\n\n### Step 2. Add b\nDepends on: 1\nFiles: \`src/b.ts\`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`${AC_CMD}\` |\n| AC-2 | 2 | [static_assertion] [existing] \`${ac2Cmd}\` |\n\n## Verification\n\n- \`${VERIFY}\`\n`);
  const claims = ["AC-1", "AC-2", commandClaim(VERIFY)];
  const run = await createNewRulesBuild(tools, root, {
    repo, plan, runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) }, params: { preflight_verification: true },
  });
  dock.setControl({ exec: claims.map((c) => okRule(c)) });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  await landLane(run, "T-1", "mkdir -p src && echo a > src/a.ts");
  await D.assignMerge(run);
  assert.equal((await D.call("record_wave_merge", { run_id: run.run_id })).all_checks_passed, true);
  const wave1Merge = captures().filter((c) => c.label === "verify" && c.cwd.includes("_merge")).at(-1);
  assert.equal(wave1Merge.content, "src/a.ts\n", "wave 1 merge check");
  D.gateOpen(run);

  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  await landLane(run, "T-2", "mkdir -p src && echo b > src/b.ts");
  const assigned = await D.assignMerge(run);
  const before = dock.calls().length;
  const recorded = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  const cumulative = "src/a.ts\nsrc/b.ts\n";
  const state = read(run.state_file);
  assert.equal(state.waves.length, 2, "two waves were routed");
  assert.equal(read(assigned.manifest_file).changed_from, state.base_sha, "the wave-2 merge diffs from the run base");

  const runs = captures();
  const laneWorktree = fs.realpathSync(state.lanes.find((l) => l.task_id === "T-2").worktree);
  const laneRun = runs.filter((c) => c.label === "ac2" && c.cwd === laneWorktree).at(-1);
  assert.ok(laneRun, JSON.stringify(runs));
  assert.equal(laneRun.content, cumulative, "wave-2 host lane check");
  const mergeRun = runs.filter((c) => c.label === "verify" && c.cwd.includes("_merge")).at(-1);
  assert.notEqual(mergeRun, wave1Merge);
  assert.equal(mergeRun.content, cumulative, "wave-2 host merge check");

  const mergeCalls = dock.calls().slice(before);
  const up = mergeCalls.filter((c) => c.sub === "up").at(-1);
  assert.ok(up, "the wave-2 merge deployment's `up` was recorded");
  const mounts = up.mounts.web.filter((m) => m.target === LIST_FILE);
  assert.equal(mounts.length, 1, JSON.stringify(up.mounts));
  assert.equal(mounts[0].read_only, true);
  assert.equal(mounts[0].content, cumulative, "wave-2 merge deployment mount");
  const verifyExec = mergeCalls.filter((c) => c.sub === "exec" && c.argv.join(" ").includes(claims[2])).at(-1);
  assert.equal(verifyExec.mounted.SPEC_RALPH_CHANGED_FILES, cumulative, "wave-2 merge container check");
  dock.setControl({});
});

// A fake `npm` first on PATH that passes and logs every run.
function greenNpm(name) {
  const dir = path.join(root, `npm-${name}`);
  write(path.join(dir, "npm"), `#!/bin/sh\necho "$*" >> "${dir}/calls.log"\necho typecheck ok\nexit 0\n`);
  fs.chmodSync(path.join(dir, "npm"), 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  return { runs: () => (fs.existsSync(path.join(dir, "calls.log")) ? fs.readFileSync(path.join(dir, "calls.log"), "utf8").split("\n").filter(Boolean).length : 0) };
}

const TYPECHECK = "npm run typecheck";
test("P-13.4 a container check that needed git is blocked with the named reason, refuses the merge and never runs on the host", async () => {
  const claim = commandClaim(TYPECHECK);
  for (const [name, rule] of [
    ["p134-repo", { status: 128, stderr: "fatal: not a git repository (or any of the parent directories): .git\n" }],
    ["p134-tool", { status: 127, stderr: "sh: git: not found\n" }],
  ]) {
    const npm = greenNpm(name);
    const repo = makeRepo(root, name, { stateDir });
    const claims = ["AC-1", claim];
    const run = await createNewRulesBuild(tools, root, {
      repo, plan: planFile(name, { files: ["src/f1.txt"], acCmd: "test -f README.md", verification: [TYPECHECK] }),
      runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) }, params: { preflight_verification: true },
    });
    dock.setControl({ exec: [{ when: `web echo ${claim}: ok`, ...rule }, okRule("AC-1")] });
    await D.call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
    await D.call("route_wave", { run_id: run.run_id, candidates: [] });
    await D.assignMerge(run);
    const hostRuns = npm.runs();
    assert.ok(hostRuns >= 1, "the host checks ran in the merge runner");
    const before = dock.calls().length;
    await assert.rejects(D.call("record_wave_merge", { run_id: run.run_id }), (err) => err.message.includes(claim), name);
    assert.equal(dock.calls().slice(before).filter((c) => c.sub === "exec" && c.argv.join(" ").includes(claim)).length, 1, `${name}: the container check ran once`);
    const receipt = latestReceipt(run, claim);
    assert.equal(receipt.outcome, "blocked", name);
    assert.equal(receipt.reason, GIT_ABSENT, name);
    assert.equal(read(run.state_file).waves.at(-1).merge ?? null, null, `${name}: no wave merge is recorded`);
    assert.equal(npm.runs(), hostRuns, `${name}: nothing ran on the host after the container check`);
  }
  dock.setControl({});
});

test("P-13.5 the host Verification row and the container receipt list the dependency files the merge changed", async () => {
  greenNpm("p135");
  const repo = makeRepo(root, "p135", { stateDir, files: { "package.json": "{}\n", "package-lock.json": "{}\n" } });
  const claim = commandClaim(TYPECHECK);
  const claims = ["AC-1", claim];
  const run = await createNewRulesBuild(tools, root, {
    repo, plan: planFile("p135", { files: ["package.json", "package-lock.json", "src/a.ts"], acCmd: "test -f README.md", verification: [TYPECHECK] }),
    runtime: { checks: Object.fromEntries(claims.map((c) => [c, checkFor(c)])) }, params: { preflight_verification: true },
  });
  dock.setControl({ exec: claims.map((c) => okRule(c)) });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  await landLane(run, "T-1", `printf '{"name":"x"}\\n' > package.json && printf '{"lockfileVersion":3}\\n' > package-lock.json && mkdir -p src && echo a > src/a.ts`);
  await D.assignMerge(run);
  const recorded = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  const row = read(run.state_file).waves.at(-1).merge.verification.find((c) => c.cmd === TYPECHECK);
  assert.deepEqual(row.dependency_changes, ["package-lock.json", "package.json"]);
  const receipt = latestReceipt(run, claim);
  assert.equal(receipt.outcome, "verified");
  assert.deepEqual(receipt.dependency_changes, ["package-lock.json", "package.json"]);
  dock.setControl({});
});

test("P-13.6 in a two-repo workspace each repo's host check and service see only that repo's changed paths", async () => {
  const captures = captureDir("p136");
  const { ws, repos } = makeWorkspace(root, "p136", ["api", "web"], { stateDir, files: { "scripts/capture.sh": CAPTURE } });
  const commands = { api: "sh scripts/capture.sh api", web: "sh scripts/capture.sh web" };
  const text = `# workspace fixture\n> Status: APPROVED by user on 2026-12-07\n\n## Repos\n\n- \`api\` — the api repo\n- \`web\` — the web repo\n\n## Steps\n\n1. **Change api.** Files: \`src/a.ts\`.\n   Depends on: none\n   Repo: api\n\n2. **Change web.** Files: \`src/a.ts\`, \`lib/b.ts\`.\n   Depends on: none\n   Repo: web\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n| AC-2 | 2 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- [api] \`${commands.api}\`\n- [web] \`${commands.web}\`\n`;
  const plan = path.join(root, "p136.plan.md");
  write(plan, text);
  const claimOf = Object.fromEntries(Object.entries(commands).map(([alias, cmd]) => [alias, commandClaim(`SR_REPO=${alias} ${cmd}`)]));
  const checkIn = (claim, alias) => ({ ...checkFor(claim), service: `web-${alias}` });
  const runtime = { checks: { "AC-1": checkIn("AC-1", "api"), "AC-2": checkIn("AC-2", "web"), [claimOf.api]: checkIn(claimOf.api, "api"), [claimOf.web]: checkIn(claimOf.web, "web") } };
  const create = { plan_path: plan, workspace: ws, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime, preflight_verification: true };
  await passingPreflight(tools, root, create);
  const run = await tools.create_impl_run.run(create);
  dock.setControl({
    model: { services: { "web-api": { build: { context: "." } }, "web-web": { build: { context: "." } } } },
    exec: [okRule("AC-1", "web-api"), okRule("AC-2", "web-web"), okRule(claimOf.api, "web-api"), okRule(claimOf.web, "web-web")],
  });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  await landLane(run, "T-1", "mkdir -p src && echo api > src/a.ts");
  await landLane(run, "T-2", "mkdir -p src lib && echo web > src/a.ts && echo b > lib/b.ts");
  await D.assignMerge(run);
  const before = dock.calls().length;
  const recorded = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
  const expected = { api: "src/a.ts\n", web: "lib/b.ts\nsrc/a.ts\n" };
  const runs = captures();
  for (const alias of ["api", "web"]) {
    const host = runs.filter((c) => c.label === alias && c.cwd.includes("_merge")).at(-1);
    assert.ok(host, `${alias}: the host merge check ran (${JSON.stringify(runs)})`);
    assert.equal(host.content, expected[alias], `${alias}: host check`);
  }
  const mergeCalls = dock.calls().slice(before);
  const up = mergeCalls.filter((c) => c.sub === "up").at(-1);
  for (const alias of ["api", "web"]) {
    const mount = up.mounts[`web-${alias}`].find((m) => m.target === LIST_FILE);
    assert.equal(mount.content, expected[alias], `${alias}: service mount`);
    const exec = mergeCalls.filter((c) => c.sub === "exec" && c.argv.join(" ").includes(claimOf[alias])).at(-1);
    assert.equal(exec.service, `web-${alias}`);
    assert.equal(exec.mounted.SPEC_RALPH_CHANGED_FILES, expected[alias], `${alias}: service check`);
  }
  assert.ok(repos.api && repos.web);
  dock.setControl({});
});

test("a legacy build without an approved recipe still mounts its lane's changed-file list", async () => {
  const { setLegacyRules } = await import("../server/review-tracker.mjs");
  const repo = makeRepo(root, "legacy", { stateDir, recipe: "none" });
  setLegacyRules(true);
  try {
    const { run_id } = await tools.create_impl_run.run({
      repo, plan_path: planFile("legacy", { files: ["src/a.ts"], acCmd: "test -f src/a.ts", verification: [] }),
      path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: {},
    });
    await tools.route_wave.run({ run_id, candidates: [{ task_id: "T-1" }] });
    const lane = await tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
    const { spawnSync } = await import("node:child_process");
    const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo a > src/a.ts" } });
    assert.equal(ran.status, 0, ran.stderr);
    const before = dock.calls().length;
    const deployment = await tools.start_deployment.run({ run_id, lane_id: lane.lane_id });
    try {
      const up = dock.calls().slice(before).find((c) => c.sub === "up");
      assert.equal(up.mounts.web.find((m) => m.target === LIST_FILE).content, "src/a.ts\n");
    } finally {
      await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
    }
  } finally {
    setLegacyRules(false);
  }
});

test("a host check whose output carries Git's absence diagnostic is a named block even when it exits 0 or reports test failures", async () => {
  const { checkResult, checkPassed } = await import("../bin/check-delta.mjs");
  const dir = tmpRoot("host-git-absence");
  const cases = [
    { exit: 0, cmd: "git diff --name-only HEAD | sort", text: "warning: Not a git repository. Use --no-index to compare two paths outside a working tree\n" },
    { exit: 1, cmd: "node --test x.test.mjs", text: "not ok 1 - x\n# tests 1\n# pass 0\n# fail 1\nfatal: not a git repository (or any of the parent directories): .git\n" },
    { exit: 0, cmd: "git rev-parse HEAD || true", text: "fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.\n" },
  ];
  for (const [i, c] of cases.entries()) {
    const log = path.join(dir, `${i}.log`);
    fs.writeFileSync(log, c.text);
    const row = checkResult({ cmd: c.cmd, check_kind: "static_assertion" }, { exit: c.exit, timed_out: false, log });
    assert.equal(row.git_absent, true, c.cmd);
    assert.equal(row.acceptance_valid, false, c.cmd);
    assert.equal(row.acceptance_reason, "blocked: needs repository history: read the tracker-supplied changed-file list");
    assert.equal(checkPassed(row), false, c.cmd);
  }
});

test("a reproduction whose failure is Git's absence diagnostic demonstrates nothing", async () => {
  const { reproVerdict } = await import("../bin/lane-iter.mjs");
  const dir = tmpRoot("repro-git-absence");
  const log = path.join(dir, "repro.log");
  fs.writeFileSync(log, "not ok 1 - diff\n# tests 1\n# pass 0\n# fail 1\nfatal: not a git repository (or any of the parent directories): .git\n");
  const verdict = reproVerdict({ exit: 1, timed_out: false }, log, dir, "node --test x.test.mjs");
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, "the command could not run: needs repository history: read the tracker-supplied changed-file list");
});
