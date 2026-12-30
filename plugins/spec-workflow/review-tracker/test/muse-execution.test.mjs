import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, putRealGitFirstOnPath, TRACKER_ROOT, COMPANION_ROOT } from "./helpers/env.mjs";
import {
  makeRepo,
  claimsOf,
  execRules,
  runtimeFor,
  createNewRulesBuild,
  installFakeDocker,
  refused,
  read,
  write,
  git,
} from "./helpers/realign.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const prevPath = process.env.PATH;
const env = setupTestEnv("rt-muse-exec-");
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
putRealGitFirstOnPath();

const prevSettingsEnv = process.env.SPEC_WORKFLOW_SETTINGS;
const settingsFile = path.join(env.root, "settings.json");
process.env.SPEC_WORKFLOW_SETTINGS = settingsFile;

after(() => {
  process.env.PATH = prevPath;
  if (prevSettingsEnv === undefined) delete process.env.SPEC_WORKFLOW_SETTINGS;
  else process.env.SPEC_WORKFLOW_SETTINGS = prevSettingsEnv;
  env.cleanup();
});

const { tools } = await import("../server/review-tracker.mjs");

const LANE_ITER = path.join(TRACKER_ROOT, "bin", "lane-iter.mjs");
const MUSE_COMPANION = path.join(COMPANION_ROOT, "muse", "0.3.0", "scripts", "muse-companion.mjs");
const HOOKS_DIR = path.join(TRACKER_ROOT, "hooks", "no-push");
const IDENTICAL_PLAYWRIGHT = {
  command: "npx",
  args: ["@playwright/mcp@0.0.83", "--headless", "--isolated", "--output-dir", "${QA_DIR}"],
};

const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf({ steps: 2 })),
});

function isolatedEnv(extra = {}) {
  const e = cleanChildEnv({
    HOME: env.home,
    SPEC_WORKFLOW_SETTINGS: settingsFile,
    MUSE_PLUGIN_STATE_DIR: path.join(env.root, "muse-state-default"),
    ...extra,
  });
  for (const k of [
    "SPEC_RALPH_EXECUTOR_CMD",
    "MUSE_COMPANION_MODEL",
    "SPEC_APPROVED_MODEL",
    "SPEC_APPROVED_EFFORT",
    "SPEC_LANE_META",
    "SPEC_LANE_CONFIG",
    "REX_SESSION",
    "REX_BLOCK",
    "REX_BIN",
    "REVIEW_TRACKER_REX",
    "COMPANION_NO_SANDBOX",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_VALUE_0",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
  ]) {
    if (!(k in extra)) delete e[k];
  }
  return e;
}

function parseShellArgValue(command, flag) {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\s)(?:'${escaped}'|"${escaped}"|${escaped})\\s+(?:'([^']*)'|"([^"]*)"|(\\S+))`);
  const m = re.exec(command);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function createFakeMuseBin(dir, name = "fake-muse") {
  const binPath = path.join(dir, name);
  const logPath = path.join(dir, `${name}.calls.jsonl`);
  const specPath = path.join(dir, `${name}.behavior.json`);
  const script = `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const logPath = ${JSON.stringify(logPath)};
const specPath = ${JSON.stringify(specPath)};
const argv = process.argv.slice(2);
let promptFile = null;
let promptText = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--prompt-file" && i + 1 < argv.length) {
    promptFile = argv[i + 1];
    try { promptText = fs.readFileSync(promptFile, "utf8"); } catch {}
  }
}
const behavior = fs.existsSync(specPath) ? JSON.parse(fs.readFileSync(specPath, "utf8")) : {};
const cwdReal = fs.realpathSync(process.cwd());

const hookProbe = {};
if (behavior.probeHooks) {
  const hp = spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: process.cwd(), encoding: "utf8" });
  hookProbe.hooksPathStatus = hp.status;
  hookProbe.hooksPath = (hp.stdout || "").trim();
  if (behavior.bareRemote) {
    const push = spawnSync("git", ["push", behavior.bareRemote, "HEAD:refs/heads/blocked-push"], { cwd: process.cwd(), encoding: "utf8" });
    hookProbe.pushStatus = push.status;
    hookProbe.pushStdout = push.stdout || "";
    hookProbe.pushStderr = push.stderr || "";
  }
}

let writeAttempt = null;
if (behavior.attemptWriteFile) {
  const target = path.join(process.cwd(), behavior.attemptWriteFile);
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, behavior.attemptWriteContent ?? "attempted\\n");
    writeAttempt = { ok: true };
  } catch (err) {
    writeAttempt = { ok: false, code: err.code || null, message: err.message };
  }
}

const record = {
  argv,
  cwd: cwdReal,
  promptFile,
  promptText,
  env: {
    GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT ?? null,
    GIT_CONFIG_KEY_0: process.env.GIT_CONFIG_KEY_0 ?? null,
    GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0 ?? null,
    SPEC_RALPH_CHILD_PIDFILE: process.env.SPEC_RALPH_CHILD_PIDFILE ?? null,
    SPEC_LANE_META: process.env.SPEC_LANE_META ?? null,
  },
  hookProbe,
  writeAttempt,
};
fs.mkdirSync(path.dirname(logPath), { recursive: true });
fs.appendFileSync(logPath, JSON.stringify(record) + "\\n");

for (const [rel, content] of Object.entries(behavior.files ?? {})) {
  const dest = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
}

if (behavior.selfCommit) {
  spawnSync("git", ["add", "-A"], { cwd: process.cwd(), encoding: "utf8" });
  spawnSync("git", ["-c", "user.name=MuseFixture", "-c", "user.email=muse@localhost", "-c", "commit.gpgsign=false", "commit", "-m", "self commit"], { cwd: process.cwd(), encoding: "utf8" });
}

if (behavior.rexHookEvent) {
  const cIdx = argv.indexOf("-c");
  if (cIdx >= 0 && argv[cIdx + 1] && argv[cIdx + 1].startsWith("managed_hooks_path=")) {
    const hooksPath = JSON.parse(argv[cIdx + 1].slice("managed_hooks_path=".length));
    const cfg = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    const cmd = cfg.hooks?.Stop?.[0]?.hooks?.[0]?.command;
    if (cmd) {
      const payload = JSON.stringify({
        hook_event_name: "Stop",
        last_assistant_message: behavior.stdout ?? "rex ok\\n",
        session_id: behavior.rexSessionId ?? "rex-session-1",
      });
      spawnSync("/bin/sh", ["-c", cmd], { input: payload, encoding: "utf8" });
    }
  }
}

if (behavior.stdout) process.stdout.write(behavior.stdout);
if (behavior.stderr) process.stderr.write(behavior.stderr);

if (behavior.sleepMs) {
  setTimeout(() => process.exit(behavior.exitCode ?? 0), behavior.sleepMs);
} else {
  process.exit(behavior.exitCode ?? 0);
}
`;
  write(binPath, script);
  fs.chmodSync(binPath, 0o755);
  return {
    binPath,
    logPath,
    setBehavior: (b) => write(specPath, b),
    calls: () => readJsonl(logPath),
    clearCalls: () => fs.rmSync(logPath, { force: true }),
  };
}

function createFakeRexBin(dir) {
  const binPath = path.join(dir, "fake-rex");
  const logPath = path.join(dir, "fake-rex.calls.jsonl");
  const script = `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const logPath = ${JSON.stringify(logPath)};
const argv = process.argv.slice(2);
fs.mkdirSync(path.dirname(logPath), { recursive: true });
fs.appendFileSync(logPath, JSON.stringify({ argv }) + "\\n");

if (argv[0] === "session" && argv[1] === "inspect") {
  process.stdout.write(JSON.stringify({ session_id: argv[2] || "sess-1" }) + "\\n");
  process.exit(0);
}
if (argv[0] === "window" && argv[1] === "inspect") {
  process.stdout.write(JSON.stringify({ window_id: argv[2] }) + "\\n");
  process.exit(0);
}
if (argv[0] === "block" && argv[1] === "inspect") {
  process.stdout.write(JSON.stringify({ block_id: argv[2] }) + "\\n");
  process.exit(0);
}
if (argv[0] === "window" && argv[1] === "rename") {
  process.exit(0);
}
if (argv[0] === "block" && argv[1] === "close") {
  process.exit(0);
}
if (argv[0] === "block" && argv[1] === "call") {
  process.stdout.write(JSON.stringify({ records: [{ state: "working" }] }) + "\\n");
  process.exit(0);
}
if (argv[0] === "run" || argv[0] === "split") {
  const sep = argv.indexOf("--");
  const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
  if (cmd.length) {
    const child = spawn(cmd[0], cmd.slice(1), { detached: true, stdio: "ignore", env: process.env });
    child.unref();
  }
  process.stdout.write(JSON.stringify({ window_id: "win-1", block_ids: ["blk-1"] }) + "\\n");
  process.exit(0);
}
process.exit(0);
`;
  write(binPath, script);
  fs.chmodSync(binPath, 0o755);
  return {
    binPath,
    logPath,
    calls: () => readJsonl(logPath),
    clearCalls: () => fs.rmSync(logPath, { force: true }),
  };
}

function makeBareRemote(dir, name = "remote.git") {
  const remote = path.join(dir, name);
  fs.mkdirSync(remote, { recursive: true });
  git(remote, "init", "--bare", "-q");
  return remote;
}

function bareRefs(remote) {
  return git(remote, "for-each-ref", "--format=%(refname) %(objectname)");
}

async function withLiveFakeRouting(fakeSpec, fn) {
  const prevKill = process.env.SPEC_ROUTING;
  const prevJev = process.env.REVIEW_TRACKER_JEV_FAKE;
  const prevRoute = process.env.REVIEW_TRACKER_ROUTING_FAKE;
  delete process.env.SPEC_ROUTING;
  process.env.REVIEW_TRACKER_JEV_FAKE = "1";
  process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify(fakeSpec);
  try {
    return await fn();
  } finally {
    if (prevKill === undefined) delete process.env.SPEC_ROUTING;
    else process.env.SPEC_ROUTING = prevKill;
    if (prevJev === undefined) delete process.env.REVIEW_TRACKER_JEV_FAKE;
    else process.env.REVIEW_TRACKER_JEV_FAKE = prevJev;
    if (prevRoute === undefined) delete process.env.REVIEW_TRACKER_ROUTING_FAKE;
    else process.env.REVIEW_TRACKER_ROUTING_FAKE = prevRoute;
  }
}

const refusedCall = (fn) => refused(Promise.resolve().then(fn));

function runAssignedCommand(command, extraEnv = {}) {
  return spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf8",
    timeout: 60000,
    env: isolatedEnv(extraEnv),
  });
}

describe("P-2.1 [AC-2.E1, AC-2.I2]: integrated Muse task execution, hooks, worktree isolation, both models and attestation", () => {
  test("runs Muse Spark standard and Ember high via tracker -> lane-iter -> muse-companion with no executor override, omits Playwright for Muse only, blocks local push, and attests via codex", async () => {
    const work = path.join(env.root, "p21-integrated");
    const fakeMuse = createFakeMuseBin(work, "muse-p21");
    const bareBlocked = makeBareRemote(work, "blocked.git");
    const bareControl = makeBareRemote(work, "control.git");
    const stateDir = path.join(work, "muse-state");

    const repo = makeRepo(work, "repo", {
      stateDir: env.stateDir,
      files: {
        "src/base.mjs": "export const base = 1;\n",
      },
    });
    const plan = path.join(work, "p21.plan.md");
    write(plan, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-12-29",
      "",
      "## Steps",
      "",
      "1. **Implement feature A.** Files: `src/a.mjs`, `test/a.test.mjs`.",
      "   Depends on: none",
      "2. **Implement feature B.** Files: `src/b.mjs`, `test/b.test.mjs`.",
      "   Depends on: none",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [behavioral_test] [new] `node --test test/a.test.mjs` |",
      "| AC-2 | 2 | [behavioral_test] [new] `node --test test/b.test.mjs` |",
      "",
    ].join("\n"));

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });

    const STANDARD_FAKE = { complexity: 2, capability: 2, deep: 0.1, stakes: 0 };
    const HIGH_FAKE = { complexity: 4, capability: 4, deep: 0.9, stakes: 0 };

    const run = await withLiveFakeRouting(STANDARD_FAKE, () => createNewRulesBuild(tools, work, {
      name: "p21-muse",
      repo,
      plan,
      plan_opts: { steps: 2 },
      params: {
        executor: "muse",
        executor_model: "muse-spark-1.3",
        executor_effort: "medium",
        executor_high_model: "muse-ember-1.1",
        executor_high_effort: "high",
        attester: "codex",
        routing: "live",
        mutation: false,
        qa_mcp_servers: undefined,
      },
    }));

    await tools.route_wave.run({ run_id: run.run_id, candidates: ["T-1", "T-2"] });

    const multilineNote = "Line one: preserve exact formatting.\nLine two: handle 'quotes' and $VARS.\nLine three: end.";
    const a1 = await withLiveFakeRouting(STANDARD_FAKE, () =>
      tools.assign_lane_iteration.run({
        run_id: run.run_id,
        task_id: "T-1",
        executor_timeout_sec: 120,
        executor_timeout_reason: "test explicit timeout propagation",
        operator_note: multilineNote,
      }),
    );

    assert.equal(parseShellArgValue(a1.command, "--executor-lane"), "muse");
    assert.equal(parseShellArgValue(a1.command, "--executor-model"), "muse-spark-1.3");
    assert.equal(parseShellArgValue(a1.command, "--executor-effort"), "medium");
    assert.equal(parseShellArgValue(a1.command, "--executor-timeout-sec"), "120");
    assert.equal(parseShellArgValue(a1.command, "--qa-mcp-config"), null);
    assert.doesNotMatch(fs.readFileSync(a1.prompt_file, "utf8"), /MCP servers for this lane/);
    assert.doesNotMatch(fs.readFileSync(a1.prompt_file, "utf8"), /Playwright runs headless/);

    fakeMuse.setBehavior({
      probeHooks: true,
      bareRemote: bareBlocked,
      files: {
        "src/a.mjs": "export const valueA = 42;\n",
        "test/a.test.mjs": "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { valueA } from '../src/a.mjs';\ntest('valueA is 42', () => { assert.equal(valueA, 42); });\n",
      },
      stdout: "Implemented feature A.\n",
      exitCode: 0,
    });

    const ran1 = runAssignedCommand(a1.command, {
      MUSE_BIN: fakeMuse.binPath,
      MUSE_PLUGIN_STATE_DIR: stateDir,
    });
    assert.equal(ran1.status, 0, `lane-iter failed: ${ran1.stderr}`);

    const calls1 = fakeMuse.calls();
    assert.equal(calls1.length, 1);
    const c1 = calls1[0];
    assert.equal(c1.cwd, fs.realpathSync(a1.worktree));
    assert.notEqual(c1.cwd, fs.realpathSync(repo));
    assert.equal(fs.existsSync(path.join(repo, "src/a.mjs")), false, "edit must stay inside worktree, not repo root");

    assert.equal(c1.argv[0], "exec");
    assert.ok(c1.argv.includes("--prompt-file"));
    assert.equal(c1.argv[c1.argv.indexOf("--approval-mode") + 1], "never");
    assert.ok(c1.argv.includes("--user-input-auto-resolve"));
    assert.ok(c1.argv.includes("--disable-sandbox"));
    assert.equal(c1.argv[c1.argv.indexOf("--model") + 1], "muse-spark-1.3");
    assert.equal(c1.argv[c1.argv.indexOf("--reasoning-effort") + 1], "medium");
    assert.ok(c1.argv.includes("--session-id"));
    for (const forbidden of ["-c", "--config", "--yolo", "--trust-workspace", "--disable-write", "--mcp-config", "--advisor-model"]) {
      assert.equal(c1.argv.includes(forbidden), false, `unexpected flag ${forbidden} in ${JSON.stringify(c1.argv)}`);
    }

    assert.ok(c1.promptText.includes(multilineNote), "multiline prompt must reach child intact");
    assert.ok(c1.promptText.includes("Implement feature A."), "plan step prompt must reach child intact");

    const stagedHooks = fs.realpathSync(path.join(a1.out_dir, "hooks"));
    assert.equal(c1.hookProbe.hooksPathStatus, 0);
    assert.equal(fs.realpathSync(c1.hookProbe.hooksPath), stagedHooks);
    assert.notEqual(c1.hookProbe.pushStatus, 0, "staged pre-push hook must block local push");
    assert.match(c1.hookProbe.pushStderr, /spec-ralph: push blocked/);
    assert.equal(bareRefs(bareBlocked), "", "blocked push must leave bare remote refs unchanged");

    const unguardedPush = spawnSync("git", ["-C", a1.worktree, "push", bareControl, "HEAD:refs/heads/control-push"], {
      encoding: "utf8",
      env: isolatedEnv(),
    });
    assert.equal(unguardedPush.status, 0, `unguarded control push must succeed: ${unguardedPush.stderr}`);
    assert.match(bareRefs(bareControl), /refs\/heads\/control-push/);

    const res1 = read(path.join(a1.out_dir, "result.json"));
    assert.equal(res1.executor_exit, 0);
    assert.equal(res1.executor_timed_out, false);
    assert.equal(res1.all_passed, true);
    assert.equal(res1.checks.length, 1);
    assert.equal(res1.checks[0].exit, 0);

    const rec1 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a1.lane_id });
    assert.equal(rec1.all_passed, true);
    assert.equal(rec1.lane_status, "attesting");
    assert.equal(rec1.next, "assign_lane_attest");

    const att1 = await tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: a1.lane_id });
    assert.equal(att1.attester, "codex");
    write(att1.output_file, "PLAN: FOLLOWS\nATTEST T-1: FIXED — verified Spark edit and real test pass\n");
    const attRec1 = await tools.record_lane_attest.run({ run_id: run.run_id, lane_id: a1.lane_id });
    assert.equal(attRec1.stance, "FIXED");
    assert.equal(attRec1.task_status, "done");

    fakeMuse.clearCalls();
    const a2 = await withLiveFakeRouting(HIGH_FAKE, () =>
      tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-2" }),
    );
    assert.equal(parseShellArgValue(a2.command, "--executor-lane"), "muse");
    assert.equal(parseShellArgValue(a2.command, "--executor-model"), "muse-ember-1.1");
    assert.equal(parseShellArgValue(a2.command, "--executor-effort"), "high");

    fakeMuse.setBehavior({
      files: {
        "src/b.mjs": "export const valueB = 99;\n",
        "test/b.test.mjs": "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { valueB } from '../src/b.mjs';\ntest('valueB is 99', () => { assert.equal(valueB, 99); });\n",
      },
      stdout: "Implemented feature B.\n",
      exitCode: 0,
    });
    const ran2 = runAssignedCommand(a2.command, {
      MUSE_BIN: fakeMuse.binPath,
      MUSE_PLUGIN_STATE_DIR: stateDir,
    });
    assert.equal(ran2.status, 0, ran2.stderr);

    const calls2 = fakeMuse.calls();
    assert.equal(calls2.length, 1);
    assert.equal(calls2[0].argv[calls2[0].argv.indexOf("--model") + 1], "muse-ember-1.1");
    assert.equal(calls2[0].argv[calls2[0].argv.indexOf("--reasoning-effort") + 1], "high");
    assert.notEqual(calls2[0].argv[calls2[0].argv.indexOf("--session-id") + 1], c1.argv[c1.argv.indexOf("--session-id") + 1], "each full-access task must use a fresh session id");

    const rec2 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a2.lane_id });
    assert.equal(rec2.all_passed, true);
    assert.equal(rec2.lane_status, "attesting");

    const att2 = await tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: a2.lane_id });
    assert.equal(att2.attester, "codex");
    write(att2.output_file, "PLAN: FOLLOWS\nATTEST T-2: FIXED — verified Ember high-tier edit and test\n");
    const attRec2 = await tools.record_lane_attest.run({ run_id: run.run_id, lane_id: a2.lane_id });
    assert.equal(attRec2.stance, "FIXED");
    assert.equal(attRec2.task_status, "done");
  });

  test("switched Gemini -> Muse build omits implicit Playwright for Muse while pinned Gemini lane retains it", async () => {
    const work = path.join(env.root, "p21-switched");
    const fakeMuse = createFakeMuseBin(work, "muse-switched");
    const repo = makeRepo(work, "repo", { stateDir: env.stateDir });
    const plan = path.join(work, "switch.plan.md");
    write(plan, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-12-29",
      "",
      "## Steps",
      "",
      "1. **Gemini step.** Files: `src/g.mjs`.",
      "   Depends on: none",
      "2. **Muse step.** Files: `src/m.mjs`, `test/m.test.mjs`.",
      "   Depends on: none",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [static_assertion] [new] `test -f src/g.mjs` |",
      "| AC-2 | 2 | [behavioral_test] [new] `node --test test/m.test.mjs` |",
      "",
    ].join("\n"));

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });
    const run = await createNewRulesBuild(tools, work, {
      name: "p21-switch",
      repo,
      plan,
      plan_opts: { steps: 2 },
      params: {
        executor: "agy",
        attester: "codex",
        mutation: false,
        qa_mcp_servers: undefined,
      },
    });
    await tools.route_wave.run({ run_id: run.run_id, candidates: ["T-1", "T-2"] });
    const g1 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    assert.ok(parseShellArgValue(g1.command, "--qa-mcp-config"));

    await tools.set_run_executor.run({
      run_id: run.run_id,
      executor: "muse",
      executor_model: "muse-spark-1.3",
      reason: "switch to muse",
    });

    await tools.reset_lane.run({ run_id: run.run_id, lane_id: g1.lane_id });
    const g1Pinned = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    assert.equal(parseShellArgValue(g1Pinned.command, "--executor-lane"), "agy");
    assert.ok(parseShellArgValue(g1Pinned.command, "--qa-mcp-config"), "pinned Gemini lane retains implicit Playwright");
    assert.match(fs.readFileSync(g1Pinned.prompt_file, "utf8"), /MCP servers for this lane: playwright/);

    const m2 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-2" });
    assert.equal(parseShellArgValue(m2.command, "--executor-lane"), "muse");
    assert.equal(parseShellArgValue(m2.command, "--qa-mcp-config"), null);
    assert.doesNotMatch(fs.readFileSync(m2.prompt_file, "utf8"), /MCP servers for this lane/);

    fakeMuse.setBehavior({
      files: {
        "src/m.mjs": "export const ok = true;\n",
        "test/m.test.mjs": "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ok } from '../src/m.mjs';\ntest('ok', () => assert.equal(ok, true));\n",
      },
      stdout: "done\n",
      exitCode: 0,
    });
    const ran = runAssignedCommand(m2.command, {
      MUSE_BIN: fakeMuse.binPath,
      MUSE_PLUGIN_STATE_DIR: path.join(work, "muse-state"),
    });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(fakeMuse.calls().length, 1);
    const rec = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: m2.lane_id });
    assert.equal(rec.all_passed, true);
    assert.equal(rec.lane_status, "attesting");
  });
});

describe("P-2.2 [AC-2.E2, AC-2.I1]: conflicting flags, unsupported options, and explicit/ambiguous QA configs fail before any spawn", () => {
  test("companion refuses conflicting flags in either order, resume-last, review --full-access, and Codex -c with zero spawns and zero state writes", () => {
    const work = path.join(env.root, "p22-companion");
    const repo = makeRepo(work, "repo", { stateDir: env.stateDir });
    const fakeMuse = createFakeMuseBin(work, "muse-p22");
    const stateDir = path.join(work, "state");

    const cases = [
      { label: "read-only then full-access", args: ["task", "--read-only", "--full-access", "hello"], match: /mutually exclusive/i },
      { label: "full-access then read-only", args: ["task", "--full-access", "--read-only", "hello"], match: /mutually exclusive/i },
      { label: "full-access then resume-last", args: ["task", "--full-access", "--resume-last", "hello"], match: /mutually exclusive/i },
      { label: "resume-last then full-access", args: ["task", "--resume-last", "--full-access", "hello"], match: /mutually exclusive/i },
      { label: "review with full-access", args: ["review", "--full-access"], match: /unknown flag --full-access/i },
      { label: "adversarial-review with full-access", args: ["adversarial-review", "--full-access", "focus"], match: /unknown flag --full-access/i },
      { label: "codex -c flag on muse task", args: ["task", "-c", "sandbox_mode=danger-full-access", "hello"], match: /unknown flag -c/i, expectUsage: true },
      { label: "unknown long flag on muse task", args: ["task", "--bogus-flag", "hello"], match: /unknown flag --bogus-flag/i, expectUsage: true },
      { label: "approved model mismatch on full-access", args: ["task", "--full-access", "--fresh", "--model", "muse-spark-1.3", "hello"], match: /model mismatch/i, extraEnv: { SPEC_APPROVED_MODEL: "muse-ember-1.1" } },
      { label: "approved effort mismatch on full-access", args: ["task", "--full-access", "--fresh", "--model", "muse-spark-1.3", "--effort", "medium", "hello"], match: /effort mismatch/i, extraEnv: { SPEC_APPROVED_EFFORT: "high" } },
    ];

    for (const c of cases) {
      const r = spawnSync(process.execPath, [MUSE_COMPANION, ...c.args], {
        cwd: repo,
        encoding: "utf8",
        env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir, ...(c.extraEnv ?? {}) }),
      });
      assert.notEqual(r.status, 0, `${c.label} must fail`);
      assert.match(r.stderr, c.match, `${c.label} stderr: ${r.stderr}`);
      if (c.expectUsage) {
        assert.match(r.stderr, /Usage: muse-companion\.mjs <subcommand> \[args\.\.\.\]/, `${c.label} must print usage`);
        assert.match(r.stderr, /task \[--read-only\|--full-access\]/, `${c.label} usage must document --full-access`);
      }
    }

    assert.equal(fakeMuse.calls().length, 0, "no rejected invocation may spawn MUSE_BIN");
    assert.equal(fs.existsSync(stateDir), false, "no state directory may be written on rejected flags");
  });

  test("runner rejects --qa-mcp-config and --executor-advisor-model for Muse pre-launch with zero spawns, and tracker rejects explicit/ambiguous QA configs without mutating state", async () => {
    const work = path.join(env.root, "p22-runner-tracker");
    const repo = makeRepo(work, "repo", { stateDir: env.stateDir });
    const fakeMuse = createFakeMuseBin(work, "muse-p22-runner");

    const promptFile = path.join(work, "prompt.md");
    const checksFile = path.join(work, "checks.json");
    const mcpFile = path.join(work, "qa-mcp.json");
    write(promptFile, "Do the task.\n");
    write(checksFile, [{ ac: "AC-1", cmd: "true" }]);
    write(mcpFile, { mcpServers: { playwright: IDENTICAL_PLAYWRIGHT } });

    const baseHead = git(repo, "rev-parse", "HEAD");
    const commonArgs = (outDir, branch, wt) => [
      LANE_ITER,
      "--repo", repo,
      "--worktree", wt,
      "--branch", branch,
      "--base", baseHead,
      "--executor", MUSE_COMPANION,
      "--executor-lane", "muse",
      "--prompt-file", promptFile,
      "--checks-file", checksFile,
      "--out-dir", outDir,
      "--iter", "1",
      "--path-env", process.env.PATH,
      "--hooks-dir", HOOKS_DIR,
    ];

    const outMcp = path.join(work, "out-mcp");
    const wtMcp = path.join(work, "wt-mcp");
    const rMcp = spawnSync(process.execPath, [
      ...commonArgs(outMcp, "br-mcp", wtMcp),
      "--qa-mcp-config", mcpFile,
    ], { encoding: "utf8", env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath }) });
    assert.equal(rMcp.status, 1);
    assert.match(rMcp.stderr, /--qa-mcp-config/);
    assert.match(read(path.join(outMcp, "result.json")).error, /--qa-mcp-config/);
    assert.equal(fs.existsSync(wtMcp), false, "pre-launch --qa-mcp-config refusal must happen before creating worktree");
    assert.equal(fs.existsSync(path.join(outMcp, "hooks")), false, "pre-launch --qa-mcp-config refusal must happen before staging hooks");

    const outAdv = path.join(work, "out-adv");
    const wtAdv = path.join(work, "wt-adv");
    const rAdv = spawnSync(process.execPath, [
      ...commonArgs(outAdv, "br-adv", wtAdv),
      "--executor-advisor-model", "claude-opus-5-6",
    ], { encoding: "utf8", env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath }) });
    assert.equal(rAdv.status, 1);
    assert.match(rAdv.stderr, /--executor-advisor-model/);
    assert.match(read(path.join(outAdv, "result.json")).error, /--executor-advisor-model/);
    assert.equal(fs.existsSync(wtAdv), false, "pre-launch --executor-advisor-model refusal must happen before creating worktree");
    assert.equal(fs.existsSync(path.join(outAdv, "hooks")), false, "pre-launch --executor-advisor-model refusal must happen before staging hooks");

    // Minimal production invocation with an unknown executor lane (no override) must refuse before touching a worktree
    const outUnknown = path.join(work, "out-unknown");
    const wtUnknown = path.join(work, "wt-unknown");
    const rUnknown = spawnSync(process.execPath, [
      LANE_ITER,
      "--repo", repo,
      "--worktree", wtUnknown,
      "--branch", "br-unknown",
      "--base", baseHead,
      "--executor", MUSE_COMPANION,
      "--executor-lane", "bogus",
      "--prompt-file", promptFile,
      "--checks-file", checksFile,
      "--out-dir", outUnknown,
      "--iter", "1",
      "--path-env", process.env.PATH,
      "--hooks-dir", HOOKS_DIR,
    ], { encoding: "utf8", env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath }) });
    assert.equal(rUnknown.status, 1);
    assert.match(rUnknown.stderr, /--executor-lane must be claude, codex, agy or muse/);
    assert.match(read(path.join(outUnknown, "result.json")).error, /--executor-lane must be claude, codex, agy or muse/);
    assert.equal(fs.existsSync(wtUnknown), false, "unknown --executor-lane must refuse before creating worktree");
    assert.equal(fs.existsSync(path.join(outUnknown, "hooks")), false, "unknown --executor-lane must refuse before staging hooks");

    // Non-Muse production lanes without override still accept --qa-mcp-config (agy) and --executor-advisor-model (claude)
    const stubCompanion = path.join(work, "stub-companion.mjs");
    const stubLog = path.join(work, "stub-companion.calls.jsonl");
    write(stubCompanion, `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(stubLog)}, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");
process.stdout.write("stub ok\\n");
`);
    fs.chmodSync(stubCompanion, 0o755);

    const outAgyMcp = path.join(work, "out-agy-mcp");
    const rAgyMcp = spawnSync(process.execPath, [
      LANE_ITER,
      "--repo", repo,
      "--worktree", path.join(work, "wt-agy-mcp"),
      "--branch", "br-agy-mcp",
      "--base", baseHead,
      "--executor", stubCompanion,
      "--executor-lane", "agy",
      "--qa-mcp-config", mcpFile,
      "--prompt-file", promptFile,
      "--checks-file", checksFile,
      "--out-dir", outAgyMcp,
      "--iter", "1",
      "--path-env", process.env.PATH,
      "--hooks-dir", HOOKS_DIR,
    ], { encoding: "utf8", env: isolatedEnv() });
    assert.equal(rAgyMcp.status, 0, rAgyMcp.stderr);

    const outClaudeAdv = path.join(work, "out-claude-adv");
    const rClaudeAdv = spawnSync(process.execPath, [
      LANE_ITER,
      "--repo", repo,
      "--worktree", path.join(work, "wt-claude-adv"),
      "--branch", "br-claude-adv",
      "--base", baseHead,
      "--executor", stubCompanion,
      "--executor-lane", "claude",
      "--executor-advisor-model", "claude-opus-5-6",
      "--prompt-file", promptFile,
      "--checks-file", checksFile,
      "--out-dir", outClaudeAdv,
      "--iter", "1",
      "--path-env", process.env.PATH,
      "--hooks-dir", HOOKS_DIR,
    ], { encoding: "utf8", env: isolatedEnv() });
    assert.equal(rClaudeAdv.status, 0, rClaudeAdv.stderr);

    const stubCalls = readJsonl(stubLog);
    assert.equal(stubCalls.length, 2);
    assert.ok(stubCalls[0].argv.includes("--mcp-config"), "agy lane without override must receive --mcp-config");
    assert.equal(stubCalls[0].argv[stubCalls[0].argv.indexOf("--mcp-config") + 1], path.resolve(mcpFile));
    assert.ok(stubCalls[1].argv.includes("--advisor-model"), "claude lane without override must receive --advisor-model");
    assert.equal(stubCalls[1].argv[stubCalls[1].argv.indexOf("--advisor-model") + 1], "claude-opus-5-6");

    // Fixture override (SPEC_RALPH_EXECUTOR_CMD) preserves override semantics even with muse + --qa-mcp-config
    const outMuseOverride = path.join(work, "out-muse-override");
    const overrideLog = path.join(work, "override-mcp.txt");
    const rMuseOverride = spawnSync(process.execPath, [
      ...commonArgs(outMuseOverride, "br-muse-override", path.join(work, "wt-muse-override")),
      "--qa-mcp-config", mcpFile,
    ], {
      encoding: "utf8",
      env: isolatedEnv({
        MUSE_BIN: fakeMuse.binPath,
        SPEC_RALPH_EXECUTOR_CMD: `printf '%s' "$SPEC_RALPH_QA_MCP_CONFIG" > ${JSON.stringify(overrideLog)}`,
      }),
    });
    assert.equal(rMuseOverride.status, 0, rMuseOverride.stderr);
    assert.equal(fs.readFileSync(overrideLog, "utf8"), path.resolve(mcpFile));

    assert.equal(fakeMuse.calls().length, 0, "runner pre-launch refusals must not spawn MUSE_BIN");

    const repoExp = makeRepo(work, "repo-exp", { stateDir: env.stateDir });
    const planExp = path.join(work, "exp.plan.md");
    write(planExp, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-12-29",
      "## Steps",
      "1. **Step.** Files: `src/x.txt`.",
      "   Depends on: none",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [static_assertion] [new] `test -f src/x.txt` |",
    ].join("\n"));

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const errCreate = await refused(tools.create_impl_run.run({
      plan_path: planExp,
      repo: repoExp,
      path_env: process.env.PATH,
      executor: "muse",
      attester: "codex",
      qa_mcp_servers: { playwright: IDENTICAL_PLAYWRIGHT },
      runtime: runtimeFor(claimsOf({ steps: 1 })),
    }));
    assert.match(errCreate, /explicit qa_mcp_servers.*playwright/i);

    const agyRun = await createNewRulesBuild(tools, work, {
      name: "p22-agy-explicit",
      repo: repoExp,
      plan: planExp,
      plan_opts: { steps: 1 },
      params: {
        executor: "agy",
        attester: "codex",
        qa_mcp_servers: { playwright: IDENTICAL_PLAYWRIGHT },
      },
    });
    const stateBeforeSwitch = fs.readFileSync(agyRun.state_file, "utf8");
    const errSwitch = await refusedCall(() => tools.set_run_executor.run({
      run_id: agyRun.run_id,
      executor: "muse",
      reason: "attempt switch with explicit playwright",
    }));
    assert.match(errSwitch, /explicit qa_mcp_servers.*playwright/i);
    assert.equal(fs.readFileSync(agyRun.state_file, "utf8"), stateBeforeSwitch, "failed switch must preserve state");

    const repoLegacy = makeRepo(work, "repo-legacy", { stateDir: env.stateDir });
    const legRun = await createNewRulesBuild(tools, work, {
      name: "p22-legacy",
      repo: repoLegacy,
      plan: planExp,
      plan_opts: { steps: 1 },
      params: { executor: "agy", attester: "codex", qa_mcp_servers: undefined },
    });
    const stripped = read(legRun.state_file);
    delete stripped.qa_mcp_servers_explicit;
    write(legRun.state_file, stripped);
    const legacyBefore = fs.readFileSync(legRun.state_file, "utf8");

    const errLegSwitch = await refusedCall(() => tools.set_run_executor.run({
      run_id: legRun.run_id,
      executor: "muse",
      reason: "switch ambiguous legacy run",
    }));
    assert.match(errLegSwitch, /provenance.*fresh configuration/i);
    assert.equal(fs.readFileSync(legRun.state_file, "utf8"), legacyBefore);

    await tools.route_wave.run({ run_id: legRun.run_id, candidates: ["T-1"] });
    const forced = read(legRun.state_file);
    forced.executor = "muse";
    write(legRun.state_file, forced);
    const errLegAssign = await refusedCall(() => tools.assign_lane_iteration.run({ run_id: legRun.run_id, task_id: "T-1" }));
    assert.match(errLegAssign, /provenance.*fresh configuration/i);
    assert.equal(fakeMuse.calls().length, 0);
  });
});

describe("P-2.3 [AC-2.E2]: Muse nonzero exit, timeout, contradictory/malformed receipts, check failure, and pinned vendor semantics", () => {
  function writeCalcPlan(dir, name = "calc") {
    const plan = path.join(dir, `${name}.plan.md`);
    write(plan, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-12-29",
      "",
      "## Steps",
      "",
      "1. **Implement calc.** Files: `src/calc.mjs`, `test/calc.test.mjs`.",
      "   Depends on: none",
      "2. **Implement second.** Files: `src/two.mjs`, `test/two.test.mjs`.",
      "   Depends on: none",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [behavioral_test] [new] `node --test test/calc.test.mjs` |",
      "| AC-2 | 2 | [behavioral_test] [new] `node --test test/two.test.mjs` |",
      "",
    ].join("\n"));
    return plan;
  }

  const PASSING_CALC_FILES = {
    "src/calc.mjs": "export const add = (a, b) => a + b;\n",
    "test/calc.test.mjs": "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/calc.mjs';\ntest('add works', () => assert.equal(add(2, 3), 5));\n",
  };
  const PASSING_TWO_FILES = {
    "src/two.mjs": "export const mul = (a, b) => a * b;\n",
    "test/two.test.mjs": "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { mul } from '../src/two.mjs';\ntest('mul works', () => assert.equal(mul(3, 4), 12));\n",
  };

  test("exit 7 with passing edit and success text, timeout with passing edit, self-commit + contradictory all_passed=true, empty diff + exit 7, and check failure after exit 0 all fail without attestation", async () => {
    const work = path.join(env.root, "p23-failures");
    const fakeMuse = createFakeMuseBin(work, "muse-p23");
    const stateDir = path.join(work, "muse-state");
    const repo = makeRepo(work, "repo", { stateDir: env.stateDir });
    const plan = writeCalcPlan(work);

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });
    const run = await createNewRulesBuild(tools, work, {
      name: "p23-run",
      repo,
      plan,
      plan_opts: { steps: 2 },
      params: {
        executor: "muse",
        executor_model: "muse-spark-1.3",
        attester: "codex",
        mutation: false,
        lane_iter_cap: 20,
      },
    });
    await tools.route_wave.run({ run_id: run.run_id, candidates: ["T-1", "T-2"] });

    // 1. Passing edit + prints "success" + exits 7
    const a1 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: PASSING_CALC_FILES, stdout: "success\n", exitCode: 7 });
    const r1 = runAssignedCommand(a1.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir });
    assert.equal(r1.status, 0, r1.stderr);

    // Verify the edit genuinely passes the real check independently
    const indep = spawnSync(process.execPath, ["--test", "test/calc.test.mjs"], { cwd: a1.worktree, encoding: "utf8", env: isolatedEnv() });
    assert.equal(indep.status, 0, indep.stderr);

    const res1 = read(path.join(a1.out_dir, "result.json"));
    assert.equal(res1.executor_exit, 7);
    assert.equal(res1.executor_timed_out, false);
    assert.equal(res1.committed, true, "recoverable work must stay committed");
    assert.equal(res1.checks[0].exit, 0);
    assert.equal(res1.all_passed, false, "lane-iter result must mark nonzero Muse exit as all_passed=false");

    const rec1 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a1.lane_id });
    assert.equal(rec1.executor_exit, 7);
    assert.equal(rec1.executor_timed_out, false);
    assert.equal(rec1.all_passed, false);
    assert.equal(rec1.lane_status, "checking");
    assert.ok(rec1.failing.some((f) => f.ac === "executor" && f.exit === 7));
    const attErr1 = await refusedCall(() => tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: a1.lane_id }));
    assert.match(attErr1, /not awaiting attestation|checking/i);

    // 2. Repeat with timeout (writes valid edit, prints success, sleeps past 1s timeout)
    const a2 = await tools.assign_lane_iteration.run({
      run_id: run.run_id,
      task_id: "T-1",
      executor_timeout_sec: 1,
      executor_timeout_reason: "timeout test",
    });
    fakeMuse.setBehavior({
      files: { "src/calc.mjs": "export const add = (a, b) => Number(a) + Number(b);\n" },
      stdout: "success\n",
      sleepMs: 5000,
      exitCode: 0,
    });
    const r2 = runAssignedCommand(a2.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir });
    assert.equal(r2.status, 0, r2.stderr);

    const res2 = read(path.join(a2.out_dir, "result.json"));
    assert.equal(res2.executor_exit, 124);
    assert.equal(res2.executor_timed_out, true);
    assert.equal(res2.checks[0].exit, 0);
    assert.equal(res2.all_passed, false);

    const rec2 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a2.lane_id });
    assert.equal(rec2.executor_exit, 124);
    assert.equal(rec2.executor_timed_out, true);
    assert.equal(rec2.all_passed, false);
    assert.equal(rec2.lane_status, "checking");
    assert.ok(rec2.failing.some((f) => f.ac === "executor" && /timed out/i.test(f.reason)));
    await refusedCall(() => tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: a2.lane_id }));

    // 3. Self-committed edit + exit 7 + tampered/contradictory all_passed=true in result.json
    const a3 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({
      files: { "src/calc.mjs": "export const add = (a, b) => (a + b) | 0;\n" },
      selfCommit: true,
      stdout: "success\n",
      exitCode: 7,
    });
    const r3 = runAssignedCommand(a3.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir });
    assert.equal(r3.status, 0, r3.stderr);
    const res3Path = path.join(a3.out_dir, "result.json");
    const res3 = read(res3Path);
    assert.equal(res3.committed, false);
    assert.notEqual(res3.head_sha, res3.base_sha);
    assert.equal(res3.all_passed, false);
    write(res3Path, { ...res3, all_passed: true });

    const rec3 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a3.lane_id });
    assert.equal(rec3.all_passed, false, "tracker must reject contradictory all_passed=true on nonzero Muse exit");
    assert.equal(rec3.executor_exit, 7);
    assert.equal(rec3.executor_timed_out, false);
    assert.equal(rec3.lane_status, "checking");
    await refusedCall(() => tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: a3.lane_id }));

    // 4. Empty diff on a fresh lane + exit 7 + contradictory all_passed=true
    const b1 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-2" });
    fakeMuse.setBehavior({ files: {}, stdout: "success\n", exitCode: 7 });
    const rb1 = runAssignedCommand(b1.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir });
    assert.equal(rb1.status, 0, rb1.stderr);
    const resB1Path = path.join(b1.out_dir, "result.json");
    const resB1 = read(resB1Path);
    assert.equal(resB1.committed, false);
    assert.equal(resB1.changed_files.length, 0);
    write(resB1Path, { ...resB1, all_passed: true, checks: [{ ac: "AC-2", cmd: "node --test test/two.test.mjs", exit: 0, timed_out: false, acceptance_valid: true }] });

    const recB1 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: b1.lane_id });
    assert.equal(recB1.all_passed, false);
    assert.equal(recB1.lane_status, "checking", "failed empty diff must not return as on_base or attest");
    assert.ok(recB1.failing.some((f) => f.ac === "executor" && f.exit === 7));

    // 5. Contradictory metadata: exit 0 with executor_timed_out=true, and exit 124 with executor_timed_out=false
    const basePassingReceipt = {
      ...res3,
      base_sha: res3.head_sha,
      head_sha: res3.head_sha,
      committed: false,
      executor_exit: 0,
      executor_timed_out: false,
      all_passed: true,
    };

    const a4 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    write(path.join(a4.out_dir, "result.json"), { ...basePassingReceipt, iter: a4.iteration, executor_exit: 0, executor_timed_out: true, all_passed: true });
    const rec4 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a4.lane_id });
    assert.equal(rec4.all_passed, false);
    assert.equal(rec4.executor_exit, 0);
    assert.equal(rec4.executor_timed_out, true);
    assert.equal(rec4.lane_status, "checking");
    assert.ok(rec4.failing.some((f) => f.ac === "executor" && /timed out \(exit 0\)/i.test(f.reason)));

    const a5 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    write(path.join(a5.out_dir, "result.json"), { ...basePassingReceipt, iter: a5.iteration, executor_exit: 124, executor_timed_out: false, all_passed: true });
    const rec5 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a5.lane_id });
    assert.equal(rec5.all_passed, false);
    assert.equal(rec5.executor_exit, 124);
    assert.equal(rec5.executor_timed_out, false);
    assert.equal(rec5.lane_status, "checking");
    assert.ok(rec5.failing.some((f) => f.ac === "executor" && /exited nonzero \(exit 124\)/i.test(f.reason)));

    // 6. Missing/string executor_exit and missing/non-boolean executor_timed_out on otherwise passing executed results
    const a6 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    const res6 = { ...basePassingReceipt, iter: a6.iteration, all_passed: true };
    delete res6.executor_exit;
    write(path.join(a6.out_dir, "result.json"), res6);
    const rec6 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a6.lane_id });
    assert.equal(rec6.all_passed, false);
    assert.equal(rec6.lane_status, "checking");
    assert.ok(rec6.failing.some((f) => f.ac === "executor" && /missing or invalid executor_exit \(missing\)/i.test(f.reason)));

    const a7 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    write(path.join(a7.out_dir, "result.json"), { ...basePassingReceipt, iter: a7.iteration, executor_exit: "0", all_passed: true });
    const rec7 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a7.lane_id });
    assert.equal(rec7.all_passed, false);
    assert.equal(rec7.lane_status, "checking");
    assert.ok(rec7.failing.some((f) => f.ac === "executor" && /missing or invalid executor_exit \("0"\)/i.test(f.reason)));

    const a7b = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    const res7b = { ...basePassingReceipt, iter: a7b.iteration, all_passed: true };
    delete res7b.executor_timed_out;
    write(path.join(a7b.out_dir, "result.json"), res7b);
    const rec7b = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a7b.lane_id });
    assert.equal(rec7b.all_passed, false);
    assert.equal(rec7b.lane_status, "checking");
    assert.ok(rec7b.failing.some((f) => f.ac === "executor" && /missing or invalid executor_timed_out \(missing\)/i.test(f.reason)));

    const a7c = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    write(path.join(a7c.out_dir, "result.json"), { ...basePassingReceipt, iter: a7c.iteration, executor_timed_out: "false", all_passed: true });
    const rec7c = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a7c.lane_id });
    assert.equal(rec7c.all_passed, false);
    assert.equal(rec7c.lane_status, "checking");
    assert.ok(rec7c.failing.some((f) => f.ac === "executor" && /missing or invalid executor_timed_out \("false"\)/i.test(f.reason)));

    for (const invalidExecutorExit of [null, false, 0.5]) {
      const ax = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
      write(path.join(ax.out_dir, "result.json"), { ...basePassingReceipt, iter: ax.iteration, executor_exit: invalidExecutorExit, all_passed: true });
      const recx = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: ax.lane_id });
      assert.equal(recx.all_passed, false, `executor_exit=${JSON.stringify(invalidExecutorExit)} must fail`);
      assert.equal(recx.lane_status, "checking");
      assert.ok(
        recx.failing.some((f) => f.ac === "executor" && f.exit === null && f.reason.includes(`missing or invalid executor_exit (${JSON.stringify(invalidExecutorExit)})`)),
        `unexpected failing rows for executor_exit=${JSON.stringify(invalidExecutorExit)}: ${JSON.stringify(recx.failing)}`,
      );
      await refusedCall(() => tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: ax.lane_id }));
    }

    // 6b. Successful Muse exit (0) with a nonempty diff on the lane but no new commit keeps the existing no-commit executor failure
    const aNoCommit = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: {}, stdout: "no new changes\n", exitCode: 0 });
    assert.equal(runAssignedCommand(aNoCommit.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    const resNoCommit = read(path.join(aNoCommit.out_dir, "result.json"));
    assert.equal(resNoCommit.executor_exit, 0);
    assert.equal(resNoCommit.executor_timed_out, false);
    assert.equal(resNoCommit.committed, false);
    assert.equal(resNoCommit.head_sha, resNoCommit.base_sha);
    assert.ok(resNoCommit.changed_files.length > 0, "lane must have a nonempty diff against wave base");
    assert.equal(resNoCommit.checks[0].exit, 0);
    const recNoCommit = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: aNoCommit.lane_id });
    assert.equal(recNoCommit.executor_exit, 0);
    assert.equal(recNoCommit.executor_timed_out, false);
    assert.equal(recNoCommit.all_passed, false);
    assert.equal(recNoCommit.lane_status, "checking");
    assert.ok(
      recNoCommit.failing.some((f) => f.ac === "executor" && f.exit === 0 && /made no new commit/i.test(f.reason)),
      `expected no-commit executor failure in failing[], got: ${JSON.stringify(recNoCommit.failing)}`,
    );
    await refusedCall(() => tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: aNoCommit.lane_id }));

    // 7. Real check failure after zero exit
    const a8 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: { "src/calc.mjs": "export const add = (a, b) => a - b;\n" }, stdout: "done\n", exitCode: 0 });
    assert.equal(runAssignedCommand(a8.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    const rec8 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: a8.lane_id });
    assert.equal(rec8.executor_exit, 0);
    assert.equal(rec8.executor_timed_out, false);
    assert.equal(rec8.all_passed, false);
    assert.equal(rec8.lane_status, "checking");

    // 8. Passing control on T-2
    const b2 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-2" });
    fakeMuse.setBehavior({ files: PASSING_TWO_FILES, stdout: "done\n", exitCode: 0 });
    assert.equal(runAssignedCommand(b2.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    const recB2 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: b2.lane_id });
    assert.equal(recB2.executor_exit, 0);
    assert.equal(recB2.executor_timed_out, false);
    assert.equal(recB2.all_passed, true);
    assert.equal(recB2.lane_status, "attesting");
  });

  test("enforces outcome by lane effective executor after pin/switch: pinned Muse still fails on exit 7 after switch away; pinned Gemini keeps exit-1 pass after switch to Muse", async () => {
    const work = path.join(env.root, "p23-pinned");
    const fakeMuse = createFakeMuseBin(work, "muse-p23-pin");
    const stateDir = path.join(work, "muse-state");
    const plan = writeCalcPlan(work, "pin");

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });

    // A: Pinned Muse lane after switch away to agy -> still fails on exit 7
    const repoA = makeRepo(work, "repo-a", { stateDir: env.stateDir });
    const runA = await createNewRulesBuild(tools, work, {
      name: "p23-pin-muse",
      repo: repoA,
      plan,
      plan_opts: { steps: 2 },
      params: { executor: "muse", executor_model: "muse-spark-1.3", attester: "codex", mutation: false },
    });
    await tools.route_wave.run({ run_id: runA.run_id, candidates: ["T-1"] });
    const lMuse = await tools.assign_lane_iteration.run({ run_id: runA.run_id, task_id: "T-1" });

    await tools.set_run_executor.run({
      run_id: runA.run_id,
      executor: "agy",
      executor_model: "gemini-4-neon",
      reason: "switch run away from muse while L-1 is pinned to muse",
    });

    fakeMuse.setBehavior({ files: PASSING_CALC_FILES, stdout: "success\n", exitCode: 7 });
    assert.equal(runAssignedCommand(lMuse.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    // Even if result.json claims all_passed: true, tracker enforces H.laneBase(lane.executor) === "muse"
    const resMusePath = path.join(lMuse.out_dir, "result.json");
    write(resMusePath, { ...read(resMusePath), all_passed: true });
    const recMuse = await tools.record_lane_iteration.run({ run_id: runA.run_id, lane_id: lMuse.lane_id });
    assert.equal(recMuse.all_passed, false);
    assert.equal(recMuse.executor_exit, 7);
    assert.equal(recMuse.lane_status, "checking");
    await refusedCall(() => tools.assign_lane_attest.run({ run_id: runA.run_id, lane_id: lMuse.lane_id }));

    // B: Pinned Gemini (agy) lane after switch to muse -> retains prior exit-1 pass handling
    const repoB = makeRepo(work, "repo-b", { stateDir: env.stateDir });
    const runB = await createNewRulesBuild(tools, work, {
      name: "p23-pin-agy",
      repo: repoB,
      plan,
      plan_opts: { steps: 2 },
      params: { executor: "agy", executor_model: "gemini-4-neon", attester: "codex", mutation: false },
    });
    await tools.route_wave.run({ run_id: runB.run_id, candidates: ["T-1"] });
    const lAgy = await tools.assign_lane_iteration.run({ run_id: runB.run_id, task_id: "T-1" });

    await tools.set_run_executor.run({
      run_id: runB.run_id,
      executor: "muse",
      executor_model: "muse-spark-1.3",
      reason: "switch run to muse while L-1 is pinned to agy",
    });

    const agyExit1 = path.join(work, "agy-exit1.sh");
    write(agyExit1, `#!/bin/sh
mkdir -p src test
cat <<'EOF' > src/calc.mjs
export const add = (a, b) => a + b;
EOF
cat <<'EOF' > test/calc.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { add } from '../src/calc.mjs';
test('add works', () => assert.equal(add(2, 3), 5));
EOF
exit 1
`);
    fs.chmodSync(agyExit1, 0o755);
    const ranAgy = runAssignedCommand(lAgy.command, { SPEC_RALPH_EXECUTOR_CMD: agyExit1 });
    assert.equal(ranAgy.status, 0, ranAgy.stderr);
    const resAgy = read(path.join(lAgy.out_dir, "result.json"));
    assert.equal(resAgy.executor_exit, 1);
    assert.equal(resAgy.all_passed, true);

    const recAgy = await tools.record_lane_iteration.run({ run_id: runB.run_id, lane_id: lAgy.lane_id });
    assert.equal(recAgy.all_passed, true, "pinned Gemini lane must retain prior exit-1 pass handling");
    assert.equal(recAgy.lane_status, "attesting");
  });

  test("preserves no-commit failure on nonempty diff and omits it for a normal empty diff", async () => {
    const work = path.join(env.root, "p23-empty-vs-nocommit");
    const fakeMuse = createFakeMuseBin(work, "muse-p23-empty");
    const stateDir = path.join(work, "muse-state");
    const repo = makeRepo(work, "repo", {
      stateDir: env.stateDir,
      files: { "src/base.mjs": "export const base = 1;\n" },
    });
    const plan = path.join(work, "empty-vs-nocommit.plan.md");
    write(plan, [
      "# fixture plan",
      "> Status: APPROVED by user on 2026-12-29",
      "",
      "## Steps",
      "",
      "1. **Already on base check.** Files: `src/base.mjs`.",
      "   Depends on: none",
      "2. **Non-Muse step.** Files: `src/calc.mjs`, `test/calc.test.mjs`.",
      "   Depends on: none",
      "",
      "## AC trace table",
      "",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [static_assertion] [existing] `test -f src/base.mjs` |",
      "| AC-2 | 2 | [behavioral_test] [new] `node --test test/calc.test.mjs` |",
      "",
    ].join("\n"));

    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 2 })),
    });

    // Normal empty diff on a fresh Muse lane with exit 0 and passing check: no executor failure in failing[], returned as empty diff
    const runMuse = await createNewRulesBuild(tools, work, {
      name: "p23-empty-muse",
      repo,
      plan,
      plan_opts: { steps: 2 },
      params: { executor: "muse", executor_model: "muse-spark-1.3", attester: "codex", mutation: false },
    });
    await tools.route_wave.run({ run_id: runMuse.run_id, candidates: ["T-1"] });
    const lEmpty = await tools.assign_lane_iteration.run({ run_id: runMuse.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: {}, stdout: "already present\n", exitCode: 0 });
    assert.equal(runAssignedCommand(lEmpty.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    const resEmpty = read(path.join(lEmpty.out_dir, "result.json"));
    assert.equal(resEmpty.committed, false);
    assert.equal(resEmpty.changed_files.length, 0);
    assert.equal(resEmpty.executor_exit, 0);
    assert.equal(resEmpty.executor_timed_out, false);
    const recEmpty = await tools.record_lane_iteration.run({ run_id: runMuse.run_id, lane_id: lEmpty.lane_id });
    assert.equal(recEmpty.all_passed, true);
    assert.equal(recEmpty.failing.some((f) => f.ac === "executor"), false, "normal empty diff must not emit an executor failure");
    assert.equal(recEmpty.lane_status, "returned");
    assert.match(recEmpty.next, /empty diff/i);

    // Non-Muse (agy) lane with a nonempty diff from iter 1 and no new commit on iter 2 retains existing no-commit executor failure
    const repoAgy = makeRepo(work, "repo-agy", { stateDir: env.stateDir });
    const runAgy = await createNewRulesBuild(tools, work, {
      name: "p23-nocommit-agy",
      repo: repoAgy,
      plan,
      plan_opts: { steps: 2 },
      params: { executor: "agy", executor_model: "gemini-4-neon", attester: "codex", mutation: false },
    });
    await tools.route_wave.run({ run_id: runAgy.run_id, candidates: ["T-2"] });
    const la1 = await tools.assign_lane_iteration.run({ run_id: runAgy.run_id, task_id: "T-2" });
    const agyBad = path.join(work, "agy-bad.sh");
    write(agyBad, `#!/bin/sh
mkdir -p src test
echo 'export const add = (a, b) => a - b;' > src/calc.mjs
echo "import test from 'node:test'; import assert from 'node:assert/strict'; import { add } from '../src/calc.mjs'; test('add', () => assert.equal(add(2, 3), 5));" > test/calc.test.mjs
exit 0
`);
    fs.chmodSync(agyBad, 0o755);
    assert.equal(runAssignedCommand(la1.command, { SPEC_RALPH_EXECUTOR_CMD: agyBad }).status, 0);
    const recLa1 = await tools.record_lane_iteration.run({ run_id: runAgy.run_id, lane_id: la1.lane_id });
    assert.equal(recLa1.all_passed, false);

    const la2 = await tools.assign_lane_iteration.run({ run_id: runAgy.run_id, task_id: "T-2" });
    const agyNoop = path.join(work, "agy-noop.sh");
    write(agyNoop, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(agyNoop, 0o755);
    assert.equal(runAssignedCommand(la2.command, { SPEC_RALPH_EXECUTOR_CMD: agyNoop }).status, 0);
    const resLa2Path = path.join(la2.out_dir, "result.json");
    const resLa2 = read(resLa2Path);
    assert.equal(resLa2.committed, false);
    assert.equal(resLa2.head_sha, resLa2.base_sha);
    assert.ok(resLa2.changed_files.length > 0);
    write(resLa2Path, {
      ...resLa2,
      checks: resLa2.checks.map((c) => ({ ...c, exit: 0, acceptance_valid: true })),
      all_passed: true,
    });
    const recLa2 = await tools.record_lane_iteration.run({ run_id: runAgy.run_id, lane_id: la2.lane_id });
    assert.equal(recLa2.all_passed, false);
    assert.equal(recLa2.lane_status, "checking");
    assert.ok(
      recLa2.failing.some((f) => f.ac === "executor" && f.exit === 0 && /made no new commit/i.test(f.reason)),
      `expected non-Muse no-commit executor failure in failing[], got: ${JSON.stringify(recLa2.failing)}`,
    );
  });
});

describe("P-2.4 [AC-2.I1]: headless full-access under Rex, zero Rex calls, no retry on failure, ordinary & read-only isolation", () => {
  test("ordinary task reaches runInRex control; full-access with and without Rex runs headlessly once with zero Rex calls; next ordinary task and read-only review/attestation keep their permissions and resume state", async () => {
    const work = path.join(env.root, "p24-rex");
    const repo = makeRepo(work, "repo", { stateDir: env.stateDir });
    const fakeMuse = createFakeMuseBin(work, "muse-p24");
    const fakeRex = createFakeRexBin(work);
    const stateDir = path.join(work, "muse-state");

    const metaFile = path.join(work, "lane.meta.json");
    const sidecar = path.join(work, "executor.out.rex.json");
    const tabDir = path.join(work, "rex-tab");
    const workDir = path.join(work, "rex-work");
    write(metaFile, {
      sidecar,
      tab_dir: tabDir,
      work_dir: workDir,
      tab: "build test w1",
      label: "L-1 T-1 i1",
      lane_key: "L-1",
    });

    // 1. Positive control: ordinary task under Rex reaches runInRex
    fakeMuse.setBehavior({ rexHookEvent: true, rexSessionId: "ord-rex-sess-1", stdout: "ordinary rex ok\n", exitCode: 0 });
    const ordRex = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--model", "muse-spark-1.3", "ordinary under rex"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({
        MUSE_BIN: fakeMuse.binPath,
        MUSE_PLUGIN_STATE_DIR: stateDir,
        REX_BIN: fakeRex.binPath,
        REX_SESSION: "sess-live-1",
        SPEC_LANE_META: metaFile,
      }),
    });
    assert.equal(ordRex.status, 0, ordRex.stderr);
    assert.ok(fakeRex.calls().some((c) => c.argv[0] === "session" && c.argv[1] === "inspect"), "ordinary control must query Rex");
    assert.ok(fakeRex.calls().some((c) => c.argv[0] === "run"), "ordinary control must place block via runInRex");
    const ordRexCalls = fakeMuse.calls();
    assert.equal(ordRexCalls.length, 1);
    assert.ok(ordRexCalls[0].argv.includes("--trust-workspace"), "ordinary Rex task retains --trust-workspace");
    assert.equal(ordRexCalls[0].argv.includes("--disable-sandbox"), false, "ordinary Rex task must not disable sandbox");

    // 2. Establish an ordinary headless session to verify resume history stays separate
    fakeMuse.clearCalls();
    fakeRex.clearCalls();
    fakeMuse.setBehavior({ stdout: "ordinary headless ok\n", exitCode: 0 });
    const ordBefore = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--model", "muse-spark-1.3", "ordinary before full access"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(ordBefore.status, 0, ordBefore.stderr);
    const ordBeforeCall = fakeMuse.calls()[0];
    const ordSessionId = ordBeforeCall.argv[ordBeforeCall.argv.indexOf("--session-id") + 1];
    assert.ok(ordSessionId);
    assert.equal(ordBeforeCall.argv.includes("--disable-sandbox"), false);

    // 3. Full-access task WITH valid Rex metadata via lane-iter -> zero Rex calls, single headless launch
    fakeMuse.clearCalls();
    fakeRex.clearCalls();
    fs.rmSync(sidecar, { force: true });
    const outRex = path.join(work, "out-full-rex");
    fs.mkdirSync(outRex, { recursive: true });
    const laneMetaInOut = path.join(outRex, "lane.meta.json");
    write(laneMetaInOut, {
      sidecar: path.join(outRex, "executor.out.rex.json"),
      tab_dir: path.join(work, "rex-tab-2"),
      work_dir: path.join(work, "rex-work-2"),
      tab: "build test w1",
      label: "L-2 T-2 i1",
      lane_key: "L-2",
    });
    const promptFile = path.join(work, "prompt.md");
    const checksFile = path.join(work, "checks.json");
    write(promptFile, "Privileged task under Rex.\n");
    write(checksFile, [{ ac: "AC-1", cmd: "test -f src/p.txt" }]);
    const baseHead = git(repo, "rev-parse", "HEAD");
    fakeMuse.setBehavior({ files: { "src/p.txt": "ok\n" }, stdout: "done\n", exitCode: 0 });

    const rFullRex = spawnSync(process.execPath, [
      LANE_ITER,
      "--repo", repo,
      "--worktree", path.join(work, "wt-full-rex"),
      "--branch", "br-full-rex",
      "--base", baseHead,
      "--executor", MUSE_COMPANION,
      "--executor-lane", "muse",
      "--executor-model", "muse-spark-1.3",
      "--executor-effort", "high",
      "--prompt-file", promptFile,
      "--checks-file", checksFile,
      "--out-dir", outRex,
      "--iter", "1",
      "--path-env", process.env.PATH,
      "--hooks-dir", HOOKS_DIR,
    ], {
      encoding: "utf8",
      env: isolatedEnv({
        MUSE_BIN: fakeMuse.binPath,
        MUSE_PLUGIN_STATE_DIR: stateDir,
        REX_BIN: fakeRex.binPath,
        REX_SESSION: "sess-live-1",
      }),
    });
    assert.equal(rFullRex.status, 0, rFullRex.stderr);
    assert.equal(fakeRex.calls().length, 0, "full-access task under Rex must make ZERO rex calls");
    assert.equal(fs.existsSync(path.join(outRex, "executor.out.rex.json")), false, "no rex sidecar may be written");
    const fullRexCalls = fakeMuse.calls();
    assert.equal(fullRexCalls.length, 1);
    assert.equal(fullRexCalls[0].argv[0], "exec");
    assert.equal(fullRexCalls[0].argv[fullRexCalls[0].argv.indexOf("--approval-mode") + 1], "never");
    assert.ok(fullRexCalls[0].argv.includes("--disable-sandbox"));
    assert.equal(fullRexCalls[0].argv.includes("--yolo"), false);
    assert.equal(fullRexCalls[0].argv.includes("--trust-workspace"), false);
    assert.equal(fullRexCalls[0].argv.includes("-c"), false);

    // 4. Full-access task WITHOUT Rex metadata -> identical headless args
    fakeMuse.clearCalls();
    const outNoRex = path.join(work, "out-full-norex");
    const rFullNoRex = spawnSync(process.execPath, [
      LANE_ITER,
      "--repo", repo,
      "--worktree", path.join(work, "wt-full-norex"),
      "--branch", "br-full-norex",
      "--base", baseHead,
      "--executor", MUSE_COMPANION,
      "--executor-lane", "muse",
      "--executor-model", "muse-ember-1.1",
      "--executor-effort", "medium",
      "--prompt-file", promptFile,
      "--checks-file", checksFile,
      "--out-dir", outNoRex,
      "--iter", "1",
      "--path-env", process.env.PATH,
      "--hooks-dir", HOOKS_DIR,
    ], {
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(rFullNoRex.status, 0, rFullNoRex.stderr);
    const fullNoRexCalls = fakeMuse.calls();
    assert.equal(fullNoRexCalls.length, 1);
    assert.equal(fullNoRexCalls[0].argv[0], "exec");
    assert.ok(fullNoRexCalls[0].argv.includes("--disable-sandbox"));
    assert.equal(fullNoRexCalls[0].argv.includes("--yolo"), false);
    assert.equal(fullNoRexCalls[0].argv.includes("--trust-workspace"), false);

    // 5. Child failure on full-access task -> zero retries, exactly one launch, zero Rex calls
    fakeMuse.clearCalls();
    fakeRex.clearCalls();
    fakeMuse.setBehavior({ stdout: "boom\n", exitCode: 9 });
    const failFull = spawnSync(process.execPath, [
      MUSE_COMPANION, "task", "--full-access", "--fresh", "--model", "muse-spark-1.3", "failing privileged task",
    ], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({
        MUSE_BIN: fakeMuse.binPath,
        MUSE_PLUGIN_STATE_DIR: stateDir,
        REX_BIN: fakeRex.binPath,
        REX_SESSION: "sess-live-1",
        SPEC_LANE_META: metaFile,
      }),
    });
    assert.equal(failFull.status, 9);
    assert.equal(fakeMuse.calls().length, 1, "failed full-access child must never be launched twice");
    assert.equal(fakeRex.calls().length, 0);

    // 6. Next ordinary task in SAME repo & state dir does NOT inherit --disable-sandbox, and --resume-last still resumes ordinary session
    fakeMuse.clearCalls();
    fakeMuse.setBehavior({ stdout: "ordinary after full access\n", exitCode: 0 });
    const ordAfter = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--model", "muse-spark-1.3", "ordinary after full access"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(ordAfter.status, 0, ordAfter.stderr);
    const ordAfterCall = fakeMuse.calls()[0];
    assert.equal(ordAfterCall.argv.includes("--disable-sandbox"), false, "ordinary task after full-access must NOT inherit --disable-sandbox");
    assert.equal(ordAfterCall.argv.includes("--yolo"), false);
    assert.equal(ordAfterCall.argv.includes("--trust-workspace"), false);

    // Now run a fresh full-access task in the repo (testing default model/effort and explicit model/effort stderr) and then --resume-last on an ordinary task: it must resume ordAfter's session, NOT full-access's!
    const ordAfterSess = ordAfterCall.argv[ordAfterCall.argv.indexOf("--session-id") + 1];
    assert.match(ordAfter.stderr, /muse-companion: task session=\S+ write-capable model=muse-spark-1\.3 effort=default timeout=1800s/);
    fakeMuse.clearCalls();
    const fullDefaultModel = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--full-access", "--fresh", "full default model"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(fullDefaultModel.status, 0, fullDefaultModel.stderr);
    assert.match(fullDefaultModel.stderr, /muse-companion: task session=\S+ full-access model=muse-wonder-1\.0 effort=default timeout=1800s/);
    const fullDefaultCall = fakeMuse.calls()[0];
    assert.equal(fullDefaultCall.argv[fullDefaultCall.argv.indexOf("--model") + 1], "muse-wonder-1.0");
    assert.equal(fullDefaultCall.argv.includes("--reasoning-effort"), false);
    assert.ok(fullDefaultCall.argv.includes("--disable-sandbox"));

    fakeMuse.clearCalls();
    const fullBetween = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--full-access", "--fresh", "--model", "muse-spark-1.3", "--effort", "high", "--timeout-sec", "90", "full between"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(fullBetween.status, 0, fullBetween.stderr);
    assert.match(fullBetween.stderr, /muse-companion: task session=\S+ full-access model=muse-spark-1\.3 effort=high timeout=90s/);
    const fullBetweenSess = fakeMuse.calls()[0].argv[fakeMuse.calls()[0].argv.indexOf("--session-id") + 1];
    assert.notEqual(fullBetweenSess, ordAfterSess);

    fakeMuse.clearCalls();
    const ordResumed = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--resume-last", "continue ordinary"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(ordResumed.status, 0, ordResumed.stderr);
    assert.match(ordResumed.stderr, /muse-companion: task session=\S+ \(resumed\) write-capable model=muse-wonder-1\.0 effort=default timeout=1800s/);
    const ordResumedCall = fakeMuse.calls()[0];
    assert.equal(ordResumedCall.argv[ordResumedCall.argv.indexOf("--session-id") + 1], ordAfterSess, "full-access session must not overwrite ordinary resume history");
    assert.equal(ordResumedCall.argv.includes("--disable-sandbox"), false);

    // 7. Review and read-only attestation AFTER full-access task preserve --disable-write and OS read-only wrapping
    const hasDarwinSandbox = process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec");
    write(path.join(repo, "dirty.txt"), "uncommitted change for review\n");
    fakeMuse.clearCalls();
    fakeMuse.setBehavior({
      attemptWriteFile: "ro-should-fail.txt",
      stdout: "VERDICT: APPROVE\n",
      exitCode: 0,
    });
    const revAfter = spawnSync(process.execPath, [MUSE_COMPANION, "review", "--scope", "working-tree", "--model", "muse-spark-1.3"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(revAfter.status, 0, revAfter.stderr);
    const revCall = fakeMuse.calls()[0];
    assert.ok(revCall.argv.includes("--disable-write"));
    assert.equal(
      revCall.argv.includes("--disable-sandbox"),
      hasDarwinSandbox,
      "read-only review passes --disable-sandbox only when wrapped by darwin sandbox-exec",
    );
    if (hasDarwinSandbox) {
      assert.match(revAfter.stderr, /sandbox denies writes under/);
      assert.equal(revCall.writeAttempt.ok, false, "macOS OS sandbox must deny writes in review");
      assert.equal(fs.existsSync(path.join(repo, "ro-should-fail.txt")), false);
    }

    fakeMuse.clearCalls();
    const attAfter = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--read-only", "--fresh", "--model", "muse-spark-1.3", "attest changes"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.equal(attAfter.status, 0, attAfter.stderr);
    assert.match(attAfter.stderr, /muse-companion: task session=\S+ read-only model=muse-spark-1\.3 effort=default timeout=1800s/);
    const attCall = fakeMuse.calls()[0];
    assert.ok(attCall.argv.includes("--disable-write"));
    assert.equal(
      attCall.argv.includes("--disable-sandbox"),
      hasDarwinSandbox,
      "read-only task passes --disable-sandbox only when wrapped by darwin sandbox-exec",
    );
    if (hasDarwinSandbox) {
      assert.match(attAfter.stderr, /sandbox denies writes under/);
      assert.equal(attCall.writeAttempt.ok, false, "macOS OS sandbox must deny writes in read-only attestation");
      assert.equal(fs.existsSync(path.join(repo, "ro-should-fail.txt")), false);
    }

    // With OS sandbox opt-out in the isolated stub, read-only paths keep --disable-write and must NOT disable Muse's own sandbox
    fakeMuse.clearCalls();
    fakeMuse.setBehavior({ stdout: "ATTEST opt-out ok\n", exitCode: 0 });
    const attNoSandbox = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--read-only", "--fresh", "--model", "muse-spark-1.3", "attest without os sandbox"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir, COMPANION_NO_SANDBOX: "1" }),
    });
    assert.equal(attNoSandbox.status, 0, attNoSandbox.stderr);
    const attNoSandboxCall = fakeMuse.calls()[0];
    assert.ok(attNoSandboxCall.argv.includes("--disable-write"));
    assert.equal(
      attNoSandboxCall.argv.includes("--disable-sandbox"),
      false,
      "read-only task with COMPANION_NO_SANDBOX=1 must keep Muse's own sandbox enabled",
    );

    fakeMuse.clearCalls();
    const revNoSandbox = spawnSync(process.execPath, [MUSE_COMPANION, "review", "--scope", "working-tree", "--model", "muse-spark-1.3"], {
      cwd: repo,
      encoding: "utf8",
      env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir, COMPANION_NO_SANDBOX: "1" }),
    });
    assert.equal(revNoSandbox.status, 0, revNoSandbox.stderr);
    const revNoSandboxCall = fakeMuse.calls()[0];
    assert.ok(revNoSandboxCall.argv.includes("--disable-write"));
    assert.equal(
      revNoSandboxCall.argv.includes("--disable-sandbox"),
      false,
      "read-only review with COMPANION_NO_SANDBOX=1 must keep Muse's own sandbox enabled",
    );
  });
});

describe("Failure sweep: count every injected failure and distinguish prelaunch refusals from launched failures", () => {
  test("injects bad flags, missing option support, nonzero exit, timeout, absent/malformed receipts, pinned switches, check failure, and passing control", async () => {
    const work = path.join(env.root, "sweep-exec");
    const repo = makeRepo(work, "repo", { stateDir: env.stateDir });
    const fakeMuse = createFakeMuseBin(work, "muse-sweep");
    const stateDir = path.join(work, "muse-state");

    const counts = {
      prelaunch_bad_flags: 0,
      prelaunch_unsupported_option: 0,
      launched_nonzero_exit: 0,
      launched_timeout: 0,
      receipt_absent_exit: 0,
      receipt_malformed_exit: 0,
      pinned_muse_after_switch: 0,
      pinned_agy_after_switch: 0,
      launched_check_failure: 0,
      passing_control: 0,
    };

    // Pre-launch: bad flags on companion
    const badFlag = spawnSync(process.execPath, [MUSE_COMPANION, "task", "--read-only", "--full-access", "x"], {
      cwd: repo, encoding: "utf8", env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }),
    });
    assert.notEqual(badFlag.status, 0);
    assert.equal(fakeMuse.calls().length, 0);
    counts.prelaunch_bad_flags++;

    // Pre-launch: unsupported option in runner (--qa-mcp-config)
    const promptFile = path.join(work, "p.md");
    const checksFile = path.join(work, "c.json");
    const mcpFile = path.join(work, "m.json");
    write(promptFile, "sweep\n");
    write(checksFile, [{ ac: "AC-1", cmd: "node --test test/s.test.mjs" }]);
    write(mcpFile, { mcpServers: { playwright: IDENTICAL_PLAYWRIGHT } });
    const outPre = path.join(work, "out-pre");
    const rPre = spawnSync(process.execPath, [
      LANE_ITER, "--repo", repo, "--worktree", path.join(work, "wt-pre"), "--branch", "br-pre",
      "--base", git(repo, "rev-parse", "HEAD"), "--executor", MUSE_COMPANION, "--executor-lane", "muse",
      "--prompt-file", promptFile, "--checks-file", checksFile, "--qa-mcp-config", mcpFile,
      "--out-dir", outPre, "--iter", "1", "--path-env", process.env.PATH, "--hooks-dir", HOOKS_DIR,
    ], { encoding: "utf8", env: isolatedEnv({ MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }) });
    assert.equal(rPre.status, 1);
    assert.ok(read(path.join(outPre, "result.json")).error, "pre-launch refusal records runner error");
    assert.equal(fakeMuse.calls().length, 0, "pre-launch refusal spawns zero models");
    counts.prelaunch_unsupported_option++;

    // Build for launched failure cases
    const plan = path.join(work, "sweep.plan.md");
    write(plan, [
      "# sweep plan",
      "> Status: APPROVED by user on 2026-12-29",
      "## Steps",
      "1. **Step 1.** Files: `src/s.mjs`, `test/s.test.mjs`.",
      "   Depends on: none",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [behavioral_test] [new] `node --test test/s.test.mjs` |",
    ].join("\n"));
    dock.setControl({ model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf({ steps: 1 })) });
    const run = await createNewRulesBuild(tools, work, {
      name: "sweep-build",
      repo,
      plan,
      plan_opts: { steps: 1 },
      params: { executor: "muse", executor_model: "muse-spark-1.3", attester: "codex", mutation: false, lane_iter_cap: 10 },
    });
    await tools.route_wave.run({ run_id: run.run_id, candidates: ["T-1"] });

    const goodFiles = {
      "src/s.mjs": "export const v = 1;\n",
      "test/s.test.mjs": "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { v } from '../src/s.mjs';\ntest('v', () => assert.equal(v, 1));\n",
    };

    // Launched nonzero exit
    fakeMuse.clearCalls();
    const l1 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: goodFiles, stdout: "ok\n", exitCode: 3 });
    assert.equal(runAssignedCommand(l1.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    assert.equal(fakeMuse.calls().length, 1);
    assert.equal(read(path.join(l1.out_dir, "result.json")).error, undefined);
    const rec1 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: l1.lane_id });
    assert.equal(rec1.all_passed, false);
    counts.launched_nonzero_exit++;

    // Launched timeout
    fakeMuse.clearCalls();
    const l2 = await tools.assign_lane_iteration.run({
      run_id: run.run_id, task_id: "T-1", executor_timeout_sec: 1, executor_timeout_reason: "sweep timeout",
    });
    fakeMuse.setBehavior({ files: { "src/s.mjs": "export const v = 1;\n// t\n" }, sleepMs: 5000, exitCode: 0 });
    assert.equal(runAssignedCommand(l2.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    assert.equal(fakeMuse.calls().length, 1);
    const resL2 = read(path.join(l2.out_dir, "result.json"));
    const rec2 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: l2.lane_id });
    assert.equal(rec2.all_passed, false);
    assert.equal(rec2.executor_timed_out, true);
    counts.launched_timeout++;

    const sweepPassingReceipt = {
      ...resL2,
      base_sha: resL2.head_sha,
      head_sha: resL2.head_sha,
      committed: false,
      executor_exit: 0,
      executor_timed_out: false,
      all_passed: true,
    };

    // Absent executor_exit receipt
    const l3 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    const j3 = { ...sweepPassingReceipt, iter: l3.iteration };
    delete j3.executor_exit;
    write(path.join(l3.out_dir, "result.json"), j3);
    assert.equal((await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: l3.lane_id })).all_passed, false);
    counts.receipt_absent_exit++;

    // Malformed (string) executor_exit receipt
    const l4 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    write(path.join(l4.out_dir, "result.json"), { ...sweepPassingReceipt, iter: l4.iteration, executor_exit: "0" });
    assert.equal((await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: l4.lane_id })).all_passed, false);
    counts.receipt_malformed_exit++;

    // Launched check failure after exit 0
    const l5 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: { "src/s.mjs": "export const v = 999;\n" }, exitCode: 0 });
    assert.equal(runAssignedCommand(l5.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    const rec5 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: l5.lane_id });
    assert.equal(rec5.executor_exit, 0);
    assert.equal(rec5.all_passed, false);
    counts.launched_check_failure++;

    // Pinned Muse lane after switch away
    await tools.set_run_executor.run({ run_id: run.run_id, executor: "agy", reason: "switch away" });
    const l6 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: goodFiles, exitCode: 7 });
    assert.equal(runAssignedCommand(l6.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    assert.equal((await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: l6.lane_id })).all_passed, false);
    counts.pinned_muse_after_switch++;

    // Passing control on same pinned Muse lane
    const l7 = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fakeMuse.setBehavior({ files: { "src/s.mjs": "export const v = 1;\n// pass\n" }, exitCode: 0 });
    assert.equal(runAssignedCommand(l7.command, { MUSE_BIN: fakeMuse.binPath, MUSE_PLUGIN_STATE_DIR: stateDir }).status, 0);
    const rec7 = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: l7.lane_id });
    assert.equal(rec7.all_passed, true);
    assert.equal(rec7.lane_status, "attesting");
    counts.passing_control++;

    // Pinned agy lane after switch to muse
    const repo2 = makeRepo(work, "repo-agy", { stateDir: env.stateDir });
    const run2 = await createNewRulesBuild(tools, work, {
      name: "sweep-agy",
      repo: repo2,
      plan,
      plan_opts: { steps: 1 },
      params: { executor: "agy", attester: "codex", mutation: false },
    });
    await tools.route_wave.run({ run_id: run2.run_id, candidates: ["T-1"] });
    const la = await tools.assign_lane_iteration.run({ run_id: run2.run_id, task_id: "T-1" });
    await tools.set_run_executor.run({ run_id: run2.run_id, executor: "muse", executor_model: "muse-spark-1.3", reason: "switch to muse" });
    const agyScript = path.join(work, "agy1.sh");
    write(agyScript, "#!/bin/sh\nmkdir -p src test\necho 'export const v = 1;' > src/s.mjs\necho \"import test from 'node:test'; import assert from 'node:assert/strict'; import { v } from '../src/s.mjs'; test('v', () => assert.equal(v, 1));\" > test/s.test.mjs\nexit 1\n");
    fs.chmodSync(agyScript, 0o755);
    assert.equal(runAssignedCommand(la.command, { SPEC_RALPH_EXECUTOR_CMD: agyScript }).status, 0);
    const recA = await tools.record_lane_iteration.run({ run_id: run2.run_id, lane_id: la.lane_id });
    assert.equal(recA.all_passed, true);
    assert.equal(recA.lane_status, "attesting");
    counts.pinned_agy_after_switch++;

    assert.deepEqual(counts, {
      prelaunch_bad_flags: 1,
      prelaunch_unsupported_option: 1,
      launched_nonzero_exit: 1,
      launched_timeout: 1,
      receipt_absent_exit: 1,
      receipt_malformed_exit: 1,
      pinned_muse_after_switch: 1,
      pinned_agy_after_switch: 1,
      launched_check_failure: 1,
      passing_control: 1,
    });
  });
});
