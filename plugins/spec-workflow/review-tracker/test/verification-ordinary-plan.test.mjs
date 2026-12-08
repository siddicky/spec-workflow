// Ordinary plans are unchanged by lifecycle-aware verification (plan step 4, AC-3; the parent plan's step 11, AC-17).
// Each pinned body is one function registered twice, once with this plan's id (P-3.n) and once with the parent's (P-17.n).
//
// P-3.1's reference report, fixtures/ordinary-plan-report.main.md, was written by the tracker at commit 448df88 (the parent
// build's base), run from a detached worktree with the same scenario as `ordinaryScenario` below (same plan, repo and
// executor, and the same frozen clock FROZEN_AT; a scratch script imported that commit's server/review-tracker.mjs and
// test/helpers/realign.mjs), then put through `normalizeReport`. The code under test never writes the fixture.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, git, makeRepo, writePlan, claimsOf, runtimeFor, execRules, installFakeDocker, createNewRulesBuild, drivers, refused,
} from "./helpers/realign.mjs";
import { commandClaim, snapshot } from "../server/orbstack.mjs";
import { loadRecipe } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-ordinary-plan-");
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
// the PATH before the fake docker goes first on it: the real `docker` P-3.2's base proof runs one bullet with
const HOST_PATH = process.env.PATH;
const dock = installFakeDocker(root, {});
const call = (name, args) => tools[name].run(args);
const verificationRows = (preflight) => preflight.environment.filter((e) => e.kind === "verification");
const execsOf = (calls) => calls.filter((c) => c.sub === "exec");
const reportOf = (run) => fs.readFileSync(path.join(path.dirname(run.state_file), "report.md"), "utf8");
const FIXTURE = path.join(HERE, "fixtures", "ordinary-plan-report.main.md");
const QUALIFIED = "- Preflight verification: qualified";
// The clock P-3.1 runs under, in both the reference run and this one: `Date` is frozen at a fixed past instant, so every
// duration in "## Time waiting" is 0.0 and its longest-waits table (sorted by minutes, then ready time) is in event order.
// File mtimes stay real time, later than the frozen clock, so no output file cuts a worker span short: the
// executor_finished / attester_finished / merge_finished ready rows that a real clock produces drop out on both sides.
// The instant must stay in the past: a future one would put every output's mtime before its assignment (a stale output).
const FROZEN_AT = Date.parse("2026-01-01T00:00:00.000Z");

// The tools with every create_impl_run call recorded: -> {tools, created: [the arguments of each call]}
function recordingCreates() {
  const created = [];
  const wrapped = { ...tools, create_impl_run: { ...tools.create_impl_run, run: (args) => { created.push(args); return tools.create_impl_run.run(args); } } };
  return { tools: wrapped, created };
}
// the arguments createNewRulesBuild passed to create_impl_run at 448df88 for a single-repo build given only repo, plan and
// plan_opts (its `call` object then: plan_path, repo, path_env, qa_mcp_servers, runtime)
const BASE_CREATE_KEYS = ["path_env", "plan_path", "qa_mcp_servers", "repo", "runtime"];

// the Files: paths of a plan's steps
const stepFilesOf = (planFile) => [...fs.readFileSync(planFile, "utf8").matchAll(/Files: ([^\n]*)/g)].flatMap((m) => [...m[1].matchAll(/`([^`]+)`/g)].map((f) => f[1]));

// a new-rules build that probes on the default: rules 2 and the qualified preflight policy in its state
function assertProbingNewRules(run) {
  const state = read(run.state_file);
  assert.equal(state.rules, 2, "a rules-2 build");
  assert.deepEqual(state.preflight_verification, { policy: "qualified" }, "probing was on (the default)");
}

// Run one literal command through /bin/sh without blocking the event loop (P-3.2's curl talks to a server in this process).
function runLiteral(command, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

function runShell(command, env = {}) {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 180000, env: { ...process.env, ...env } });
  assert.equal(ran.status, 0, `${command}\n${ran.stdout}\n${ran.stderr}`);
}

// ---- the ordinary scenario (P-3.1), the same one the fixture was generated from

// Two Verification commands that exit 0 on the base and on every merged head, on the host and (through the fake docker) in
// the container.
const ORDINARY_VERIFICATION = ["test -f README.md", "git --version"];

// The report with everything that changes from run to run replaced by a fixed placeholder: the temp paths (longest first),
// evidence ids, the run id (and its 8-hex form in branch and directory names), timestamps and commit shas. Nothing else is
// masked: "## Time waiting" is compared in full, which the frozen clock (FROZEN_AT) makes possible.
function normalizeReport(text, { dir, runId }) {
  let out = text;
  const paths = [...new Set([dir, fs.realpathSync(dir), path.dirname(dir)])].sort((a, b) => b.length - a.length);
  for (const p of paths) out = out.split(p).join("<root>");
  out = out.replace(/\bE-[0-9a-f]+\b/g, "E-<evidence>");
  if (runId) {
    out = out.split(runId).join("<run>");
    const short = /^i-([0-9a-f]{8})/.exec(runId)?.[1] ?? runId.replace(/^i-/, "").slice(0, 8);
    out = out.split(short).join("<run8>");
  }
  out = out.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, "<time>");
  out = out.replace(/\b[0-9a-f]{40}\b/g, "<sha>");
  return out;
}

// The impl_status.next_actions loop of the incident test, for a build whose every merge passes: each call it names is made.
async function driveByNext(run, executors) {
  const dir = path.dirname(run.state_file);
  for (let step = 0; step < 60; step++) {
    const status = await call("impl_status", { run_id: run.run_id });
    assert.ok(status.next_actions.length, `no next action: ${JSON.stringify(status.next)}`);
    const { tool, args } = status.next_actions[0];
    switch (tool) {
      case "assign_lane_iteration": {
        const lane = await call(tool, args);
        runShell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executors[args.task_id] });
        break;
      }
      case "assign_lane_attest": {
        const attest = await call(tool, args);
        const task = read(run.state_file).lanes.find((l) => l.id === args.lane_id).task_id;
        write(attest.output_file, `ATTEST ${task}: FIXED — checked the diff and ran it\n`);
        break;
      }
      case "assign_wave_merge": runShell((await call(tool, args)).command); break;
      case "record_wave_merge": {
        const recorded = await call(tool, args);
        assert.equal(recorded.all_checks_passed, true, JSON.stringify(recorded));
        break;
      }
      case "open_wave_gate": {
        const gate = await call(tool, args);
        for (const lane of gate.gate_lanes ?? []) {
          const prompt = path.join(dir, `gate-${gate.cycle}-${lane.lane}.md`);
          write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
          const out = path.join(dir, `gate-${gate.cycle}-${lane.lane}.out`);
          const canned = path.join(dir, `gate-${gate.cycle}-${lane.lane}.canned`);
          write(canned, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP\n"}`);
          const assigned = await call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt, command: `cat ${JSON.stringify(canned)} > ${JSON.stringify(out)}`, output_file: out });
          runShell(assigned.command);
          await call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
        }
        break;
      }
      case "close_impl_run":
        assert.equal(args.outcome, "complete", JSON.stringify(status.next));
        return call(tool, { ...args, reason: "fixture" });
      default:
        await call(tool, args);
    }
  }
  assert.fail("the run did not close within 60 calls");
}

// A one-step ordinary plan with the two Verification commands, created with only what createNewRulesBuild passes, built by
// impl_status.next and closed. -> {dir, run, closed, report}
async function ordinaryScenario(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const plan_opts = { steps: 1, verification: ORDINARY_VERIFICATION };
  const repo = makeRepo(dir, "ordinary", { stateDir });
  const plan = writePlan(dir, "ordinary", plan_opts);
  // both commands exit 0 on the base: each literal command, run in the base checkout
  for (const cmd of ORDINARY_VERIFICATION) {
    const ran = spawnSync("/bin/sh", ["-c", cmd], { cwd: repo, encoding: "utf8" });
    assert.equal(ran.status, 0, `${cmd} exits 0 on the base\n${ran.stdout}\n${ran.stderr}`);
  }
  dock.setControl({ exec: execRules(claimsOf(plan_opts)) });
  const recording = recordingCreates();
  const run = await createNewRulesBuild(recording.tools, dir, { repo, plan, plan_opts });
  const closed = await driveByNext(run, { "T-1": "mkdir -p src && echo 1 > src/f1.txt" });
  return { dir, repo, run, closed, created: recording.created, report: reportOf(run) };
}

async function ordinaryPlanUnchanged(t, label) {
  t.mock.timers.enable({ apis: ["Date"], now: FROZEN_AT });
  const { dir, run, closed, created, report } = await ordinaryScenario(path.join(root, label));
  for (const row of verificationRows(run.preflight)) assert.equal(row.disposition, "ready", JSON.stringify(row));
  assert.deepEqual(verificationRows(run.preflight).map((r) => r.item).sort(), [...ORDINARY_VERIFICATION].sort());
  assert.equal(run.preflight.ready, true);
  // created with no parameter beyond those createNewRulesBuild passed at 448df88
  assert.equal(created.length, 1);
  assert.deepEqual(Object.keys(created[0]).sort(), BASE_CREATE_KEYS);
  assertProbingNewRules(run);
  // built: the merge ran both literal commands on the host and they passed
  const merged = read(run.state_file).waves.at(-1).merge.verification;
  for (const cmd of ORDINARY_VERIFICATION) {
    const host = merged.find((c) => c.cmd === cmd);
    assert.ok(host && host.exit === 0, `${cmd} passed on the merged head: ${JSON.stringify(host)}`);
  }
  assert.equal(closed.outcome, "complete", JSON.stringify(closed));
  const produced = normalizeReport(report, { dir, runId: run.run_id }).split("\n");
  const reference = fs.readFileSync(FIXTURE, "utf8").split("\n");
  assert.equal(produced.filter((l) => l === QUALIFIED).length, 1, `the report has one qualified line:\n${produced.join("\n")}`);
  assert.deepEqual(produced.filter((l) => l !== QUALIFIED), reference, "the report differs from the 448df88 report by more than the qualified line");
  assert.equal(produced.length, reference.length + 1);
}

// ---- P-3.2: the forms an existing plan uses are all active

const ORDINARY_FORMS = [
  "node --test test/*.test.mjs",
  "/opt/tools/bin/lint src",
  "./vendor/bin/pest",
  "./node_modules/.bin/eslint src",
  "git show HEAD:docs/plan-format.md",
  "\"tools/missing-check\" src",
  "$TOOLS/bin/check src",
  "node --test test/$SUITE.test.mjs",
  "~/bin/check src",
  "./tools/*/check",
  "node -e \"require('./lib/a.js')\"",
  "curl http://localhost:3000/health",
  "cd sub && ./run.sh",
  "npx tsc -p . --outDir build/generated",
  "node scripts/gen.mjs --out=build/gen.json",
  "cp src/a.json build/out/a.json",
];
// The recipe's setup installs the gitignored node_modules tools, absent from a clean checkout: eslint, and the tsc `npx`
// runs (copied from the committed devtools/tsc.sh, which creates its --outDir).
const ESLINT_SETUP = "mkdir -p node_modules/.bin && printf '#!/bin/sh\\nexit 0\\n' > node_modules/.bin/eslint && chmod +x node_modules/.bin/eslint";
const TSC_SETUP = "mkdir -p node_modules/.bin && cp devtools/tsc.sh node_modules/.bin/tsc && chmod +x node_modules/.bin/tsc";
const SETUP_CMDS = [ESLINT_SETUP, TSC_SETUP];
// The recipe's secret files: the gitignored pest in the checkout, which preflight copies into its worktree.
const SECRET_FILES = ["vendor/bin/pest"];
// The committed files the bullets run or read on the base.
const FORMS_FILES = {
  ".gitignore": "vendor/\nnode_modules/\n",
  "docs/plan-format.md": "# plan format\n",
  "src/a.json": "{}\n",
  "lib/a.js": "module.exports = 1;\n",
  "test/ok.test.mjs": "import { test } from \"node:test\";\ntest(\"ok\", () => {});\n",
  "tools/missing-check": "#!/bin/sh\ntest -d \"$1\"\n",
  "tools/x/check": "#!/bin/sh\nexit 0\n",
  "sub/run.sh": "#!/bin/sh\nexit 0\n",
  "scripts/gen.mjs": "import fs from \"node:fs\";\nimport path from \"node:path\";\nconst out = process.argv.find((a) => a.startsWith(\"--out=\")).slice(\"--out=\".length);\nfs.mkdirSync(path.dirname(out), { recursive: true });\nfs.writeFileSync(out, \"{}\\n\");\n",
  "devtools/tsc.sh": "#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --outDir ]; then mkdir -p \"$2\" && : > \"$2/.setup-tsc\"; fi\n  shift\ndone\n",
  "build/out/.keep": "",
};
const FORMS_EXECUTABLE = ["tools/missing-check", "tools/x/check", "sub/run.sh", "devtools/tsc.sh"];
const FORMS_OUTPUTS = ["build/generated", "build/gen.json", "build/out/a.json"];
// the approved environment's program the bullet `/opt/tools/bin/lint src` names. The test installs it at /opt/tools itself
// where it can write /opt (the approved container runs as root) and runs the bullet directly; a host that cannot write /opt
// (macOS) runs that one bullet in a container with the program mounted there.
const LINT = "#!/bin/sh\ntest -d \"$1\"\n";
const LINT_PATH = "/opt/tools/bin/lint";
// The fixture's own `curl`, first on the base proof's PATH (the approved image has no curl): a real HTTP GET of its one URL
// argument that prints the body and, like curl without -f, exits 0 on any HTTP response and 7 when it cannot connect. It sends
// the test's own token so the test's server counts only this fixture's requests (another lane's curl may reach it too).
const CURL = (node, token) => `#!${node}
const http = require("node:http");
const url = process.argv.slice(2).find((a) => !a.startsWith("-"));
http.get(url, { headers: { "x-fixture-curl": ${JSON.stringify(token)} } }, (res) => { res.pipe(process.stdout); res.on("end", () => process.exit(0)); }).on("error", (e) => { process.stderr.write(\`curl: (7) \${e.message}\\n\`); process.exit(7); });
`;
// Install the lint program at LINT_PATH when /opt/tools is absent and writable. -> a function removing it, or null.
function installLint() {
  if (fs.existsSync("/opt/tools")) return null;
  try {
    write(LINT_PATH, LINT);
    fs.chmodSync(LINT_PATH, 0o755);
  } catch {
    fs.rmSync("/opt/tools", { recursive: true, force: true });
    return null;
  }
  return () => fs.rmSync("/opt/tools", { recursive: true, force: true });
}
const CONTAINER_IMAGE = "node:26-bookworm-slim";
// a probe that runs the literal command itself in the service (never an `echo <claim>: ok` stand-in)
const literalCheck = (cmd) => ({ service: "web", argv: ["sh", "-c", cmd], expected: `${commandClaim(cmd)}: ok`, observation: `${cmd} passes` });

// Every bullet, run literally on the base: a clone of the base commit with the checkout's gitignored files copied in and the
// recipe's setup run, on the host with TOOLS, SUITE and HOME set, the fixture's curl first on PATH, a server answering on
// localhost:3000 and the absolute /opt/tools program (see LINT). -> {[cmd]: {status, stdout, stderr}}
async function runOnBase(repo, { home, toolsDir, fixtureBin, health }) {
  const base = path.join(path.dirname(repo), "base-proof");
  execFileGit(["clone", "-q", repo, base]);
  fs.cpSync(path.join(repo, "vendor"), path.join(base, "vendor"), { recursive: true });
  const env = { ...process.env, PATH: `${fixtureBin}${path.delimiter}${HOST_PATH}`, HOME: home, TOOLS: toolsDir, SUITE: "ok" };
  delete env.NODE_TEST_CONTEXT;
  // the setup run here is the approved recipe's
  assert.deepEqual(loadRecipe(repo).recipe.setup_cmds, SETUP_CMDS);
  for (const cmd of SETUP_CMDS) {
    const ran = await runLiteral(cmd, { cwd: base, env });
    assert.equal(ran.status, 0, `setup ${cmd}\n${ran.stderr}`);
  }
  assert.ok(fs.existsSync(path.join(base, "node_modules", ".bin", "eslint")), "the recipe's setup installs eslint");
  for (const p of FORMS_OUTPUTS) assert.ok(!fs.existsSync(path.join(base, p)), `${p} is absent from the base`);
  const lintDir = path.join(path.dirname(repo), "opt-tools");
  write(path.join(lintDir, "bin", "lint"), LINT);
  fs.chmodSync(path.join(lintDir, "bin", "lint"), 0o755);
  const hitsBefore = health.hits();
  const results = {};
  const removeLint = installLint();
  const lintInPlace = removeLint !== null;
  try {
    for (const cmd of ORDINARY_FORMS) {
      results[cmd] = cmd.startsWith("/opt/tools/") && !lintInPlace
        ? await runLiteral(`docker run --rm --pull never --network none -v ${JSON.stringify(`${base}:/w`)} -v ${JSON.stringify(`${lintDir}:/opt/tools:ro`)} -w /w ${CONTAINER_IMAGE} sh -c ${JSON.stringify(cmd)}`, { cwd: base, env })
        : await runLiteral(cmd, { cwd: base, env });
    }
  } finally {
    if (removeLint) removeLint();
  }
  assert.equal(health.hits() - hitsBefore, 1, "curl reached the server on localhost:3000 from the base proof");
  // the output bullets did their work with the base's own tools (the setup-installed tsc, not a registry download)
  for (const p of FORMS_OUTPUTS) assert.ok(fs.existsSync(path.join(base, p)), `${p} was written on the base`);
  assert.equal(fs.readFileSync(path.join(base, "build/out/a.json"), "utf8"), "{}\n");
  assert.ok(fs.existsSync(path.join(base, "build/generated/.setup-tsc")), "npx ran the tsc the recipe's setup installed");
  return results;
}
const execFileGit = (args) => spawnSync("git", args, { encoding: "utf8" });

// A server this test owns on localhost:3000 for the curl bullet, counting the /health hits that carry `token` (the fixture curl's). Another process (another lane
// running this same test) may hold 3000: binding is retried until the port is free, for at most HEALTH_PORT_WAIT_MS, and it
// never answers through someone else's server. Ownership is checked on both 127.0.0.1 and ::1 (curl may resolve localhost to
// either) with a token only this server knows. The caller holds it until its preflight and build finish. -> {hits(), close()}
const HEALTH_PORT_WAIT_MS = 120000;
async function healthServer(token) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/health" && req.headers["x-fixture-curl"] === token) hits++;
    if (req.url === `/${token}`) { res.writeHead(200); res.end(token); return; }
    res.writeHead(req.url === "/health" ? 200 : 404);
    res.end("ok\n");
  });
  const deadline = Date.now() + HEALTH_PORT_WAIT_MS;
  let lastError;
  for (;;) {
    lastError = await new Promise((resolve) => {
      const onError = (err) => { server.off("listening", onListening); resolve(err); };
      const onListening = () => { server.off("error", onError); resolve(null); };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(3000);
    });
    if (!lastError) {
      const answers = await Promise.all(["127.0.0.1", "::1"].map((host) => ownerAnswer(host, token)));
      if (answers.every((a) => a === token)) break;
      await new Promise((resolve) => server.close(resolve));
      lastError = new Error(`localhost:3000 is shared with another server (127.0.0.1 -> ${answers[0]}, ::1 -> ${answers[1]})`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`port 3000 stayed taken for ${HEALTH_PORT_WAIT_MS / 1000}s; the curl bullet needs this test's own server there: ${lastError.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { hits: () => hits, close: () => new Promise((resolve) => server.close(resolve)) };
}
// What host:3000 answers for /<token>, or a description of the failure.
function ownerAnswer(host, token) {
  return new Promise((resolve) => {
    const req = http.get({ host, port: 3000, path: `/${token}`, timeout: 2000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { body += d; });
      res.on("end", () => resolve(body));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => resolve(`error ${err.code ?? err.message}`));
  });
}

// The `docker` P-3.2's preflight runs under, first on PATH ahead of the helper's fake: every call is handed on unchanged to
// the next `docker` on PATH (the helper's own, which records it in its call log and answers), and for an `exec` that answer
// is thrown away: the exec's argv runs for real, in the detached worktree the preflight made for the base commit (where it
// copied the recipe's secret_files and ran its setup_cmds), with the fixture's environment, and the docker answers with that
// run's own stdout, stderr and exit code. Each real run is logged to runs.jsonl beside it as {argv, cwd, status, stdout}.
// control.json: {repo, base, env, lintInPlace, lintDir, image}. It never falls back to another checkout: with no single
// such worktree it fails.
const EXECUTING_DOCKER = (node) => String.raw`#!${node}
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const here = path.dirname(fs.realpathSync(process.argv[1]));
const control = JSON.parse(fs.readFileSync(path.join(here, "control.json"), "utf8"));
const args = process.argv.slice(2);
const real = (d) => { try { return fs.realpathSync(d); } catch { return null; } };
const rest = (process.env.PATH || "").split(path.delimiter).filter((d) => d && real(d) !== here);
const next = rest.map((d) => path.join(d, "docker")).find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
const fail = (msg) => { process.stderr.write("executing docker: " + msg + "\n"); process.exit(125); };
if (!next || !path.basename(path.dirname(next)).startsWith("rt-preflight-docker-")) fail("the next docker on PATH is not the helper's fake: " + next);
const answered = spawnSync(next, args, { cwd: process.cwd(), env: { ...process.env, PATH: rest.join(path.delimiter) }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const at = args.indexOf("exec");
if (at < 0 || !args.includes("compose")) {
  process.stdout.write(answered.stdout || "");
  process.stderr.write(answered.stderr || "");
  process.exit(answered.status ?? 1);
}
let k = at + 1;
while (args[k] && args[k].startsWith("-")) k += args[k] === "-e" || args[k] === "--env" ? 2 : 1;
const argv = args.slice(k + 1);
const listed = spawnSync("git", ["-C", control.repo, "worktree", "list", "--porcelain"], { encoding: "utf8" });
if (listed.status !== 0) fail("git worktree list failed: " + listed.stderr);
const trees = listed.stdout.split("\n\n").map((block) => {
  const line = (key) => block.split("\n").find((l) => l === key || l.startsWith(key + " "));
  return { dir: line("worktree")?.slice("worktree ".length), head: line("HEAD")?.slice("HEAD ".length), detached: !!line("detached") };
}).filter((t) => t.dir && t.detached && t.head === control.base && path.basename(path.dirname(t.dir)).startsWith("spec-ralph-preflight-"));
if (trees.length !== 1) fail("expected one preflight worktree of " + control.repo + " at " + control.base + ", found " + JSON.stringify(trees));
const cwd = trees[0].dir;
const cmd = argv[0] === "sh" && argv[1] === "-c" ? argv[2] : null;
const ran = cmd !== null && cmd.startsWith("/opt/tools/") && !control.lintInPlace
  ? spawnSync("/bin/sh", ["-c", "docker run --rm --pull never --network none -v " + JSON.stringify(cwd + ":/w") + " -v " + JSON.stringify(control.lintDir + ":/opt/tools:ro") + " -w /w " + control.image + " sh -c " + JSON.stringify(cmd)], { cwd, env: control.env, encoding: "utf8", timeout: 120000 })
  : spawnSync(argv[0], argv.slice(1), { cwd, env: control.env, encoding: "utf8", timeout: 120000 });
const status = ran.status ?? 1;
fs.appendFileSync(path.join(here, "runs.jsonl"), JSON.stringify({ argv, cwd, status, stdout: ran.stdout || "" }) + "\n");
process.stdout.write(ran.stdout || "");
process.stderr.write((ran.stderr || "") + (ran.error ? String(ran.error.message) + "\n" : ""));
process.exit(status);
`;

// Install the executing docker in its own directory. -> {dir, runs()}
function installExecutingDocker(dir, control) {
  write(path.join(dir, "docker"), EXECUTING_DOCKER(process.execPath));
  fs.chmodSync(path.join(dir, "docker"), 0o755);
  write(path.join(dir, "control.json"), control);
  const runs = path.join(dir, "runs.jsonl");
  return { dir, runs: () => (fs.existsSync(runs) ? fs.readFileSync(runs, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

// The tools with preflight_impl_run run with `dir` first on PATH (ahead of the fake docker the helper puts there).
function preflightUnder(dir) {
  return { ...tools, preflight_impl_run: { ...tools.preflight_impl_run, run: async (args) => {
    const saved = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${saved}`;
    try { return await tools.preflight_impl_run.run(args); } finally { process.env.PATH = saved; }
  } } };
}

async function ordinaryFormsActive(label) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir, { recursive: true });
  const repo = makeRepo(dir, "forms", { stateDir, recipeOverrides: { setup_cmds: SETUP_CMDS, secret_files: SECRET_FILES }, files: FORMS_FILES });
  for (const f of FORMS_EXECUTABLE) fs.chmodSync(path.join(repo, f), 0o755);
  git(repo, "add", "."); // the mode changes
  if (git(repo, "status", "--porcelain")) git(repo, "commit", "-qm", "executable");
  // gitignored and present in the checkout, never committed
  write(path.join(repo, "vendor", "bin", "pest"), "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(repo, "vendor", "bin", "pest"), 0o755);
  // the programs outside the repo that `$TOOLS/bin/check` and `~/bin/check` name
  const toolsDir = path.join(dir, "tools-env");
  const home = process.env.HOME;
  for (const p of [path.join(toolsDir, "bin", "check"), path.join(home, "bin", "check")]) {
    write(p, "#!/bin/sh\ntest -d \"$1\"\n");
    fs.chmodSync(p, 0o755);
  }
  assert.equal(git(repo, "status", "--porcelain"), "", "the checkout is clean");
  assert.ok(!fs.existsSync(path.join(repo, "node_modules")), "eslint is absent from the clean checkout");
  for (const p of ["vendor/bin/pest", "node_modules/.bin/eslint"]) assert.equal(spawnSync("git", ["-C", repo, "check-ignore", "-q", p]).status, 0, `${p} is gitignored`);
  for (const p of FORMS_OUTPUTS) {
    assert.ok(!fs.existsSync(path.join(repo, p)), `${p} is absent`);
    assert.equal(spawnSync("git", ["-C", repo, "check-ignore", "-q", p]).status, 1, `${p} is not ignored`);
    assert.equal(git(repo, "ls-tree", "-r", "--name-only", "HEAD", p), "", `${p} is absent from the base`);
  }

  const fixtureBin = path.join(dir, "fixture-bin");
  const curlToken = `fixture-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  write(path.join(fixtureBin, "curl"), CURL(process.execPath, curlToken));
  fs.chmodSync(path.join(fixtureBin, "curl"), 0o755);
  const health = await healthServer(curlToken);
  let run;
  let realRuns;
  try {
    // every bullet passes on the base: the literal command exits 0
    const onBase = await runOnBase(repo, { home, toolsDir, fixtureBin, health });
    for (const cmd of ORDINARY_FORMS) assert.equal(onBase[cmd].status, 0, `${cmd} exits 0 on the base\n${onBase[cmd].stdout}\n${onBase[cmd].stderr}`);
    assert.equal(git(repo, "status", "--porcelain"), "", "the base proof left the checkout clean");
    for (const p of FORMS_OUTPUTS) assert.ok(!fs.existsSync(path.join(repo, p)), `${p} is still absent from the checkout`);
    ({ run, realRuns } = await createFormsBuild(dir, repo, { home, toolsDir, fixtureBin, health }));
  } finally {
    await health.close();
  }
  checkFormsBuild(repo, run, realRuns);
  // the ESLint bullet also runs from the deployment snapshot of the base commit, with the approved recipe's setup output in
  // it (the tree a deployment's container is built from), not only in preflight's own worktree
  const base = git(repo, "rev-parse", "HEAD");
  const snapshotDir = path.join(dir, "deployment-snapshot");
  fs.mkdirSync(snapshotDir);
  const fixturePath = `${fixtureBin}${path.delimiter}${HOST_PATH}`;
  const taken = snapshot([{ dir: repo, rel: "." }], snapshotDir, { setupOutput: { ".": { setup_cmds: SETUP_CMDS, secret_files: SECRET_FILES } }, pathEnv: fixturePath });
  assert.equal(taken.heads["."], base, "the snapshot is of the base commit");
  assert.ok(fs.existsSync(path.join(snapshotDir, "node_modules", ".bin", "eslint")), "the setup-installed eslint is in the deployment snapshot");
  for (const file of SECRET_FILES) assert.ok(!fs.existsSync(path.join(snapshotDir, file)), `${file} is not in the deployment snapshot`);
  const eslintCmd = "./node_modules/.bin/eslint src";
  const fromSnapshot = spawnSync("/bin/sh", ["-c", eslintCmd], { cwd: snapshotDir, env: { ...process.env, PATH: fixturePath }, encoding: "utf8", timeout: 60000 });
  assert.equal(fromSnapshot.status, 0, `${eslintCmd} exits 0 in the deployment snapshot\n${fromSnapshot.stdout}\n${fromSnapshot.stderr}`);
  assert.ok(!fs.existsSync(path.join(repo, "node_modules")), "the snapshot's setup left the checkout clean");
  const obligations = (await call("impl_status", { run_id: run.run_id })).verification_obligations;
  assert.deepEqual(obligations.map((o) => o.cmd).sort(), [...ORDINARY_FORMS].sort());
  for (const o of obligations) {
    assert.equal(o.state, "active", JSON.stringify(o));
    assert.deepEqual(o.waiting_on ?? [], []);
  }
  assert.ok(run.run_id, "the build is created");
  assert.ok(fs.existsSync(run.state_file));
}

// The forms plan, preflighted with every probe run for real in the preflight's worktree (see EXECUTING_DOCKER) and created.
// -> {run, realRuns}
async function createFormsBuild(dir, repo, { home, toolsDir, fixtureBin, health }) {

  const plan_opts = { steps: 2, verification: ORDINARY_FORMS };
  const plan = writePlan(dir, "forms", plan_opts);
  for (const p of FORMS_OUTPUTS) assert.ok(!stepFilesOf(plan).some((f) => f === p || f.startsWith(`${p}/`)), `${p} is in no step's Files:`);
  // each command's preflight probe runs the literal command, and its answer is that command's real run in the preflight's
  // worktree: no `probes`, so nothing is replayed
  const claims = claimsOf(plan_opts);
  const runtime = runtimeFor(claims);
  for (const cmd of ORDINARY_FORMS) runtime.checks[commandClaim(cmd)] = literalCheck(cmd);
  const removeLint = installLint();
  const env = { PATH: `${fixtureBin}${path.delimiter}${HOST_PATH}`, HOME: home, TOOLS: toolsDir, SUITE: "ok" };
  const executing = installExecutingDocker(path.join(dir, "executing-docker"), {
    repo, base: git(repo, "rev-parse", "HEAD"), env, lintInPlace: removeLint !== null, lintDir: path.join(dir, "opt-tools"), image: CONTAINER_IMAGE,
  });
  const hitsBefore = health.hits();
  let run;
  try {
    run = await createNewRulesBuild(preflightUnder(executing.dir), dir, { repo, plan, plan_opts, runtime });
  } finally {
    if (removeLint) removeLint();
  }
  assert.equal(health.hits() - hitsBefore, 1, "the preflight's curl reached the server on localhost:3000");
  return { run, realRuns: executing.runs() };
}

function checkFormsBuild(repo, run, realRuns) {
  assert.equal(run.preflight.ready, true);
  // the recipe's secret file and setup commands were applied in the preflight's worktree
  const rowOf = (kind, item) => run.preflight.environment.find((e) => e.kind === kind && e.item === item);
  for (const file of SECRET_FILES) assert.equal(rowOf("secret_file", file)?.ok, true, JSON.stringify(rowOf("secret_file", file)));
  for (const cmd of SETUP_CMDS) assert.equal(rowOf("setup_cmd", cmd)?.ok, true, JSON.stringify(rowOf("setup_cmd", cmd)));
  // every bullet ran for real, once, as the literal command, in the preflight's own worktree, and exited 0 there
  for (const cmd of ORDINARY_FORMS) {
    const mine = realRuns.filter((r) => JSON.stringify(r.argv) === JSON.stringify(["sh", "-c", cmd]));
    assert.equal(mine.length, 1, `${cmd} ran once for real: ${JSON.stringify(realRuns)}`);
    assert.equal(mine[0].status, 0, `${cmd} exits 0 where preflight runs it: ${JSON.stringify(mine[0])}`);
    assert.match(path.basename(path.dirname(mine[0].cwd)), /^spec-ralph-preflight-/, JSON.stringify(mine[0]));
    assert.ok(!mine[0].cwd.startsWith(path.dirname(repo) + path.sep), `not the checkout or the base proof: ${mine[0].cwd}`);
  }
  assert.equal(git(repo, "status", "--porcelain"), "", "the preflight left the checkout clean");
  for (const p of FORMS_OUTPUTS) assert.ok(!fs.existsSync(path.join(repo, p)), `${p} is still absent from the checkout`);
  const probed = execsOf(run.preflight.dockerCalls).map((c) => c.argv);
  for (const cmd of ORDINARY_FORMS) assert.equal(probed.filter((argv) => JSON.stringify(argv) === JSON.stringify(["sh", "-c", cmd])).length, 1, `the probe ran ${cmd} itself: ${JSON.stringify(probed)}`);
  for (const argv of probed) assert.ok(!(argv[0] === "echo" && ORDINARY_FORMS.some((cmd) => argv[1] === `${commandClaim(cmd)}: ok`)), `no command was probed with a stand-in: ${JSON.stringify(argv)}`);
  const rows = verificationRows(run.preflight);
  assert.deepEqual(rows.map((r) => r.item).sort(), [...ORDINARY_FORMS].sort());
  for (const row of rows) {
    assert.equal(row.disposition, "ready", JSON.stringify(row));
    assert.equal(row.ok, true);
    // the row's exit is the real run's
    assert.equal(row.exit, 0, JSON.stringify(row));
  }
}

// ---- P-3.3: a manual procedure or an operator reason makes the item ready without a probe, not complete

// A one-step build whose one Verification command is covered by a manual procedure ("manual"), an operator reason
// ("reason") or nothing ("none", the control: its command keeps its runtime check). Probing is left at its default.
// `execs` is every exec the build's preflight and creation made: the preflight's own fake docker and the one on PATH.
async function coveredBuild(dir, name, cover, verification, files = {}) {
  const claim = commandClaim(verification[0]);
  const plan_opts = { steps: 1, verification };
  const claims = claimsOf(plan_opts);
  const repo = makeRepo(dir, name, { stateDir, files });
  const runtime = runtimeFor(claims, cover === "manual" ? { manual: [claim] } : cover === "reason" ? { skip: [claim] } : {});
  const unprovable = cover === "reason" ? { [claim]: "the operator checks this by hand on a phone" } : undefined;
  dock.setControl({ exec: execRules(cover === "none" ? claims : claims.filter((c) => c !== claim)) });
  const before = dock.calls().length;
  const recording = recordingCreates();
  const run = await createNewRulesBuild(recording.tools, dir, { repo, plan: writePlan(dir, name, plan_opts), plan_opts, runtime, unprovable });
  const execs = [...execsOf(run.preflight.dockerCalls), ...execsOf(dock.calls().slice(before))];
  return { repo, run, claim, execs, created: recording.created };
}

async function landWave(run, { recordMerge = true } = {}) {
  const d = drivers(tools);
  await d.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await d.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await d.attest(run, lane.lane_id, "T-1");
  if (recordMerge) await d.merge(run);
  return d;
}

async function coveredItemsReady(label) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir, { recursive: true });

  // the control: the same kind of plan with the command uncovered is probed once at preflight, so zero execs below means the
  // covered command was not probed, not that probing was off
  const control = await coveredBuild(dir, "control", "none", ["test -f README.md"]);
  assert.equal(verificationRows(control.run.preflight).find((r) => r.item === "test -f README.md").disposition, "ready");
  assert.deepEqual(control.execs.map((c) => c.argv), [["echo", `${control.claim}: ok`]], "the uncovered command is probed once");

  // a manual procedure covers the passing command: ready, no probe, created, and complete still needs the manual receipt
  const manual = await coveredBuild(dir, "manual", "manual", ["test -f README.md"]);
  // the covered command passes on the base: the literal command, run in the base checkout
  const onBase = spawnSync("/bin/sh", ["-c", "test -f README.md"], { cwd: manual.repo, encoding: "utf8" });
  assert.equal(onBase.status, 0, `test -f README.md exits 0 on the base\n${onBase.stderr}`);
  // probing on by default: the creation named no preflight_verification, and the rules-2 build recorded the probing policy
  assert.ok(!Object.hasOwn(manual.created[0], "preflight_verification"), JSON.stringify(manual.created[0]));
  assertProbingNewRules(manual.run);
  const manualRow = verificationRows(manual.run.preflight).find((r) => r.item === "test -f README.md");
  assert.equal(manualRow.disposition, "ready", JSON.stringify(manualRow));
  assert.equal(manualRow.detail, "ready: manual procedure");
  assert.equal(manual.run.preflight.ready, true);
  assert.deepEqual(manual.execs, [], "nothing is probed: the plan's one command is covered");
  assert.ok(manual.run.run_id, "creation succeeds");
  const d1 = await landWave(manual.run, { recordMerge: false });
  await d1.assignMerge(manual.run);
  // the host check passes, but the merge is not recorded without the manual receipt, and the run cannot close complete
  const mergeRefusal = await refused(call("record_wave_merge", { run_id: manual.run.run_id }));
  assert.match(mergeRefusal, /OrbStack evidence required/);
  assert.ok(mergeRefusal.includes(manual.claim), mergeRefusal);
  const manualObligation = (await call("impl_status", { run_id: manual.run.run_id })).verification_obligations.find((o) => o.claim === manual.claim);
  assert.equal(manualObligation.disposition, "pending", JSON.stringify(manualObligation));
  await refused(call("close_impl_run", { run_id: manual.run.run_id, outcome: "complete", reason: "fixture" }));

  // an operator reason covers the command: ready, no probe, created, and complete still needs the host pass
  const reason = await coveredBuild(dir, "reason", "reason", ["test -f docs/never.md"]);
  assert.ok(!Object.hasOwn(reason.created[0], "preflight_verification"), JSON.stringify(reason.created[0]));
  assertProbingNewRules(reason.run);
  const reasonRow = verificationRows(reason.run.preflight).find((r) => r.item === "test -f docs/never.md");
  assert.equal(reasonRow.disposition, "ready", JSON.stringify(reasonRow));
  assert.equal(reasonRow.detail, "ready: operator reason");
  assert.equal(reason.run.preflight.ready, true);
  assert.deepEqual(reason.execs, [], "nothing is probed: the plan's one command is covered");
  assert.ok(reason.run.run_id, "creation succeeds");
  const d2 = await landWave(reason.run, { recordMerge: false });
  await d2.assignMerge(reason.run);
  const merged = await call("record_wave_merge", { run_id: reason.run.run_id });
  assert.equal(merged.all_checks_passed, false, "the host check fails on the merged head");
  const hostRow = read(reason.run.state_file).waves.at(-1).merge.verification.find((c) => c.cmd === "test -f docs/never.md");
  assert.ok(hostRow && hostRow.exit !== 0, JSON.stringify(hostRow));
  d2.gateOpen(reason.run);
  const reasonObligation = (await call("impl_status", { run_id: reason.run.run_id })).verification_obligations.find((o) => o.claim === reason.claim);
  assert.equal(reasonObligation.disposition, "pending", JSON.stringify(reasonObligation));
  assert.match(reasonObligation.reason, /host check failed/);
  await refused(call("close_impl_run", { run_id: reason.run.run_id, outcome: "complete", reason: "fixture" }));

  // an operator reason covers a command that passes on the base: ready, no probe, created, and completion still waits for
  // the host pass, which the operator reason does not replace
  const PASSING = "test -f docs/plan-format.md";
  const passing = await coveredBuild(dir, "reason-pass", "reason", [PASSING], { "docs/plan-format.md": "# plan format\n" });
  const passingOnBase = spawnSync("/bin/sh", ["-c", PASSING], { cwd: passing.repo, encoding: "utf8" });
  assert.equal(passingOnBase.status, 0, `${PASSING} exits 0 on the base\n${passingOnBase.stderr}`);
  assert.ok(!Object.hasOwn(passing.created[0], "preflight_verification"), JSON.stringify(passing.created[0]));
  assertProbingNewRules(passing.run);
  const passingRow = verificationRows(passing.run.preflight).find((r) => r.item === PASSING);
  assert.equal(passingRow.disposition, "ready", JSON.stringify(passingRow));
  assert.equal(passingRow.detail, "ready: operator reason");
  assert.equal(passing.run.preflight.ready, true);
  assert.deepEqual(passing.execs, [], "nothing is probed: the plan's one command is covered");
  assert.ok(passing.run.run_id, "creation succeeds");
  const d3 = await landWave(passing.run, { recordMerge: false });
  await d3.assignMerge(passing.run);
  // before the host pass is recorded, the obligation is pending and the run cannot close complete
  const beforeHost = (await call("impl_status", { run_id: passing.run.run_id })).verification_obligations.find((o) => o.claim === passing.claim);
  assert.equal(beforeHost.disposition, "pending", JSON.stringify(beforeHost));
  await refused(call("close_impl_run", { run_id: passing.run.run_id, outcome: "complete", reason: "fixture" }));
  const passed = await call("record_wave_merge", { run_id: passing.run.run_id });
  assert.equal(passed.all_checks_passed, true, JSON.stringify(passed));
  const passHost = read(passing.run.state_file).waves.at(-1).merge.verification.find((c) => c.cmd === PASSING);
  assert.equal(passHost?.exit, 0, JSON.stringify(passHost));
  // the host pass is what settles it: the operator reason waives only the container proof
  const afterHost = (await call("impl_status", { run_id: passing.run.run_id })).verification_obligations.find((o) => o.claim === passing.claim);
  assert.equal(afterHost.disposition, "waived", JSON.stringify(afterHost));

  // a manually covered bullet whose program is missing and that no step produces stays blocked
  const missing = "./tools/missing.sh";
  const missingClaim = commandClaim(missing);
  const plan_opts = { steps: 1, verification: [missing] };
  const repo = makeRepo(dir, "missing", { stateDir });
  const missingPlan = writePlan(dir, "missing", plan_opts);
  // the program itself is missing, and no step's Files: names it
  assert.ok(!fs.existsSync(path.join(repo, "tools", "missing.sh")), "tools/missing.sh is absent");
  assert.ok(!stepFilesOf(missingPlan).includes("tools/missing.sh"), `no step produces tools/missing.sh: ${stepFilesOf(missingPlan)}`);
  assert.ok(stepFilesOf(missingPlan).length > 0, "the plan's Files: are read");
  const result = await call("preflight_impl_run", {
    plan_path: missingPlan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null },
    runtime: runtimeFor(claimsOf(plan_opts), { manual: [missingClaim] }),
  });
  const row = verificationRows(result).find((r) => r.item === missing);
  assert.equal(row.disposition, "blocked", JSON.stringify(row));
  assert.equal(row.ok, false);
  assert.match(row.detail, /no declared producer for tools\/missing\.sh/);
  assert.notEqual(result.ready, true);
}

// ---- P-3.4: the pin gate refuses a pin on a describe() suite

function pinGate(pins, file) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [path.join(HERE, "helpers", "require-pins.mjs"), "--pins", pins, file], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
}

function pinGatePrerequisite(label) {
  const dir = path.join(root, label);
  const suite = path.join(dir, "suite.test.mjs");
  write(suite, `import { test, describe } from "node:test";\ndescribe("P-9.9 a suite named with the pin", () => {\n  test.skip("a skipped test inside it", () => {});\n});\ntest("an unrelated passing test", () => {});\n`);
  const onSuite = pinGate("P-9.9", suite);
  assert.equal(onSuite.status, 1, `${onSuite.stdout}\n${onSuite.stderr}`);
  assert.match(`${onSuite.stdout}${onSuite.stderr}`, /pin P-9\.9 names a describe\(\) suite, not a test/);

  const passing = path.join(dir, "passing.test.mjs");
  write(passing, `import { test } from "node:test";\ntest("P-9.9 a passing top-level test", () => {});\n`);
  const onTest = pinGate("P-9.9", passing);
  assert.equal(onTest.status, 0, `${onTest.stdout}\n${onTest.stderr}`);
}

test("P-3.1 an ordinary plan with two passing Verification commands preflights ready, creates with no new parameter, closes complete, and its report differs from 448df88's only by the qualified line", (t) => ordinaryPlanUnchanged(t, "p31"));
test("P-17.1 an ordinary plan with two passing Verification commands preflights ready, creates with no new parameter, closes complete, and its report differs from 448df88's only by the qualified line", (t) => ordinaryPlanUnchanged(t, "p171"));
test("P-3.2 every ordinary Verification form passing on base is active, preflight is ready and the build is created", () => ordinaryFormsActive("p32"));
test("P-17.2 every ordinary Verification form passing on base is active, preflight is ready and the build is created", () => ordinaryFormsActive("p172"));
test("P-3.3 a manual procedure or an operator reason makes its item ready with no probe and creation succeeds, completion still needs the receipt or the host pass, and an unproduced missing program stays blocked", () => coveredItemsReady("p33"));
test("P-17.3 a manual procedure or an operator reason makes its item ready with no probe and creation succeeds, completion still needs the receipt or the host pass, and an unproduced missing program stays blocked", () => coveredItemsReady("p173"));
test("P-3.4 the pin gate refuses a pin naming a describe() suite with a skipped test and accepts it on a passing test", () => pinGatePrerequisite("p34"));
test("P-17.4 the pin gate refuses a pin naming a describe() suite with a skipped test and accepts it on a passing test", () => pinGatePrerequisite("p174"));
