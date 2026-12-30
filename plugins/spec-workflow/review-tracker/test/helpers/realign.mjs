// Shared support for the tests of the realigned build rules: a temp repo with an approved environment recipe, a plan writer,
// the one function that creates a new-rules build, lane / merge / gate drivers,
// and an installer for the fake `docker` (test/fixtures/fake-docker/docker).
//
// Every directory is made under os.tmpdir() (resolved to its real path: the repo path a message carries is the real one),
// never under the repo or the working directory. New-rules tests never call the old-rules setter.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { recordApproval, loadRecipe, RECIPE_DIR, RECIPE_FILE } from "../../server/environment.mjs";
import { commandClaim } from "../../server/orbstack.mjs";
import { synthesizeCheckArgv } from "../../server/runtime-proof-batch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FAKE_DOCKER = path.join(HERE, "../fixtures/fake-docker/docker");

export const tmpRoot = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
export const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v, null, 2)); };
export const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
export const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// ---- recipes

export const recipeFor = (overrides = {}) => ({
  version: 1,
  base_branch: "main",
  setup_cmds: [],
  // an inline Compose model (the file `compose.yaml` is no source of it); `web` builds from the project directory
  compose: { services: { web: { build: { context: "." } } } },
  services: ["web"],
  tools: [],
  secret_files: [],
  ...overrides,
});

// Write a repo's recipe and, when asked, approve it the way the operator's command does (through the step-1 module).
export function installRecipe(repo, stateDir, { recipe = recipeFor(), approve = true } = {}) {
  write(path.join(repo, RECIPE_DIR, RECIPE_FILE), recipe);
  // an approval with no state dir would be written under the literal path "undefined/" in the current directory
  if (approve && !stateDir) throw new Error("installRecipe: approving a recipe needs a stateDir");
  if (approve) recordApproval(stateDir, repo);
}

// ---- repos

// A git repo on `main` with a clean working tree: README.md, a `compose.yaml` and the recipe directory excluded from git.
// recipe: "approved" (written and approved), "unapproved" (written, no record), "edited" (approved, then changed), "none".
// The `compose.yaml` is the Compose file the deployment store finds in a snapshot until builds start deployments from the
// approved recipe only (the fake docker answers `config` from its control file and never reads it).
export function makeRepo(root, name, { stateDir, recipe = "approved", recipeOverrides = {}, files = {} } = {}) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base\n");
  write(path.join(repo, "compose.yaml"), "services:\n  web:\n    build: .\n");
  for (const [f, text] of Object.entries(files)) write(path.join(repo, f), text);
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), `/${RECIPE_DIR}/\n`);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  if (recipe !== "none") installRecipe(repo, stateDir, { recipe: recipeFor(recipeOverrides), approve: recipe === "approved" || recipe === "edited" });
  if (recipe === "edited") write(path.join(repo, RECIPE_DIR, RECIPE_FILE), recipeFor({ ...recipeOverrides, setup_cmds: ["true"] }));
  return repo;
}

// A workspace root holding the given repos (each an immediate child; the marker names none, so every child that is a git repo counts)
export function makeWorkspace(root, name, aliases, opts = {}) {
  const ws = path.join(root, name);
  fs.mkdirSync(ws, { recursive: true });
  write(path.join(ws, ".spec-workspace.json"), { id: name });
  // each repo's service is its own (PD-7: two repos of one deployment may not define the same service name)
  const own = (a) => ({ recipeOverrides: { compose: { services: { [`web-${a}`]: { build: { context: "." } } } }, services: [`web-${a}`] } });
  const repos = Object.fromEntries(aliases.map((a) => [a, makeRepo(ws, a, { ...own(a), ...opts, ...(opts.perRepo?.[a] ?? {}) })]));
  return { ws, repos };
}

// ---- plans

const stepFile = (i) => `src/f${i}.txt`;

// A plan of `steps` steps; step i delivers AC-i, which checks that its file exists. `verification` are extra Verification
// bullets (commands). `repos` (alias per step) makes it a workspace plan.
export function planText({ steps = 3, verification = [], repos = null, extra = "" } = {}) {
  const lines = [];
  const rows = [];
  for (let i = 1; i <= steps; i++) {
    const alias = repos ? repos[(i - 1) % repos.length] : null;
    lines.push(`${i}. **Add file ${i}.** Files: \`${stepFile(i)}\`.\n   Depends on: none${alias ? `\n   Repo: ${alias}` : ""}`);
    rows.push(`| AC-${i} | ${i} | [static_assertion] [new] \`test -f ${stepFile(i)}\` |`);
  }
  const reposSection = repos ? `## Repos\n\n${repos.map((a) => `- \`${a}\` — the ${a} repo`).join("\n")}\n\n` : "";
  const verify = verification.length ? `\n## Verification\n\n${verification.map((c) => `- \`${c}\``).join("\n")}\n` : "";
  return `# fixture plan\n> Status: APPROVED by user on 2026-11-20\n\n${reposSection}## Steps\n\n${lines.join("\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows.join("\n")}\n${verify}${extra}`;
}

export function writePlan(root, name, opts = {}) {
  const file = path.join(root, `${name}.plan.md`);
  write(file, planText(opts));
  return file;
}

// every claim of a plan written by planText: each criterion, then each Verification command
export const claimsOf = ({ steps = 3, verification = [] } = {}) => [
  ...Array.from({ length: steps }, (_, i) => `AC-${i + 1}`),
  ...verification.map((c) => commandClaim(c)),
];

// ---- runtime configuration

// The check of one claim: a command whose output line is the expected line. The fake docker answers it (see `execRules`).
export const checkFor = (claim) => ({ service: "web", argv: ["echo", `${claim}: ok`], expected: `${claim}: ok`, observation: `${claim} holds` });
// the fake docker's answers to those checks
export const execRules = (claims) => claims.map((claim) => ({ when: `echo ${claim}: ok`, stdout: `${claim}: ok\n` }));

// A `runtime` with a check per claim, except those listed as `manual` (a procedure instead) or in `skip` (nothing)
export function runtimeFor(claims, { manual = [], skip = [] } = {}) {
  return {
    checks: Object.fromEntries(claims.filter((c) => !manual.includes(c) && !skip.includes(c)).map((c) => [c, checkFor(c)])),
    ...(manual.length ? { manual_checks: Object.fromEntries(manual.map((c) => [c, `run the procedure for ${c}`])) } : {}),
  };
}

// ---- creating a build

// The preflight a new-rules build needs before it is created (PD-4), run here with a fake `docker` of the helper's own, made
// for this call from the services the recipes list, first on the server's PATH only while the preflight runs (the call's
// `path_env` is the PATH the test had). A request the preflight refuses with build problems is left to the creation call,
// which refuses it with the same problems; a recipe whose checks fail here is a mistake in the test and is reported.
// The fake docker answers each verification probe (the call's runtime check of a claim) with exit 0 and the check's expected
// line, unless `probes` gives that claim another answer: {[claim]: {exit, output}} (a red-on-base log, a failing probe).
// The docker calls the preflight made are on the response as the non-enumerable `dockerCalls`.
export async function passingPreflight(tools, root, call, { probes = {} } = {}) {
  // a workspace's repos: its immediate children that are git repos, and the paths its marker names (a repo deeper down)
  const named = (ws) => Object.values(read(path.join(ws, ".spec-workspace.json")).repos ?? {}).map((rel) => path.join(ws, rel));
  const repos = call.workspace
    ? [...new Set([...fs.readdirSync(call.workspace).map((n) => path.join(call.workspace, n)), ...named(call.workspace)])].filter((d) => fs.existsSync(path.join(d, ".git")))
    : [call.repo];
  const services = {};
  for (const repo of repos) for (const name of loadRecipe(repo).recipe?.services ?? []) services[name] = { build: { context: "." } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-preflight-docker-"));
  const bin = path.join(dir, "docker");
  fs.copyFileSync(FAKE_DOCKER, bin);
  fs.chmodSync(bin, 0o755);
  const exec = Object.entries(call.runtime?.checks ?? {})
    .map(([claim, def]) => {
      const answer = probes[claim];
      const output = answer ? answer.output ?? "" : def.expected ? `${def.expected}\n` : "";
      return { when: [def.service, ...(synthesizeCheckArgv(def) ?? def.argv)].join(" "), stdout: output, status: answer?.exit ?? 0 };
    })
    .sort((a, b) => b.when.length - a.when.length);
  write(path.join(dir, "control.json"), { model: { services: Object.keys(services).length ? services : { web: { build: { context: "." } } } }, exec });
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${saved}`;
  try {
    const pre = await tools.preflight_impl_run.run(call);
    const failed = (pre.environment ?? []).filter((e) => !e.ok);
    if (failed.length) throw new Error(`the helper's preflight did not pass: ${JSON.stringify(failed)}`);
    // the response itself must say ready: a refusal with problems and no environment rows is not a pass either
    if (pre.ready !== true) throw new Error(`the helper's preflight response is not ready: true: ${JSON.stringify(pre)}`);
    const callsFile = path.join(dir, "calls.jsonl");
    const dockerCalls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    Object.defineProperty(pre, "dockerCalls", { value: dockerCalls, enumerable: false });
    return pre;
  } finally {
    process.env.PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The one function that creates a new-rules build. A test that expects a build to be created calls it; a test that expects a
// refusal calls the tool itself. `plan` is the plan file (default: a new three-step plan); `plan_opts` shapes it. Everything
// the call carries can be overridden through `params` (a key set to undefined is dropped). It runs a passing preflight
// first (PD-4), so a build is created whichever side of the preflight step the test was written on. The product setting
// `test_lifecycle` is false here, so callers check the rules of a build without it; a test of the setting passes it in `params`.
export async function createNewRulesBuild(tools, root, { name = "build", repo, workspace, plan, plan_opts = {}, runtime, unprovable, params = {}, probes } = {}) {
  const planFile = plan ?? writePlan(root, name, plan_opts);
  const claims = claimsOf(plan_opts);
  const call = {
    plan_path: planFile,
    ...(workspace ? { workspace } : { repo }),
    path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
    runtime: runtime ?? runtimeFor(claims.filter((c) => !Object.hasOwn(unprovable ?? {}, c))),
    ...(unprovable ? { unprovable } : {}),
    test_lifecycle: false,
    ...params,
  };
  for (const [k, v] of Object.entries(call)) if (v === undefined) delete call[k];
  const preflight = await passingPreflight(tools, root, call, { probes });
  const build = await tools.create_impl_run.run(call);
  // the preflight response the build relied on, visible to a test but not part of the build's own keys
  Object.defineProperty(build, "preflight", { value: preflight, enumerable: false });
  return build;
}

export const refused = async (promise) => {
  try { await promise; } catch (e) { return String(e.message); }
  throw new Error("the call was not refused");
};

// ---- the fake docker

// Put a copy of the fake `docker` first on PATH, with its control and call log beside it (temp directory: the fixture
// directory is never written). Returns {dir, control(obj), calls()}.
export function installFakeDocker(root, control = {}) {
  const dir = path.join(root, "fake-bin");
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, "docker");
  fs.copyFileSync(FAKE_DOCKER, bin);
  fs.chmodSync(bin, 0o755);
  const controlFile = path.join(dir, "control.json");
  const callsFile = path.join(dir, "calls.jsonl");
  write(controlFile, control);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  return {
    dir,
    setControl: (c) => write(controlFile, c),
    calls: () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}

// the receipts a run holds: [{claim, outcome, ...}]
export function receiptsOf(stateDir, runId) {
  const dir = path.join(stateDir, "orbstack", runId);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^E-[0-9a-f]{32}\.json$/.test(f)).map((f) => read(path.join(dir, f)));
}

// ---- lane, merge and gate drivers

export const drivers = (tools) => {
  const call = (name, args) => tools[name].run(args);
  const runShell = (command, env = {}) => {
    const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } });
    assert.equal(ran.status, 0, ran.stderr);
  };
  const runShellAsync = (command, env = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn("/bin/sh", ["-c", command], {
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, 120000);
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (timedOut) reject(new Error(`runShellAsync timed out after 120000ms: ${stderr}`));
        else if (code !== 0) reject(new Error(`runShellAsync failed (code=${code}, signal=${signal}): ${stderr}`));
        else resolve();
      });
    });
  return {
    call,
    runShellAsync,
    // assign a lane for the task, run the real lane-iter under a fake executor, record the iteration
    iterate: async (run, task, executor) => {
      const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
      runShell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
      const rec = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
      return { lane, rec };
    },
    // the attester's answer, written by hand
    attest: async (run, laneId, task, stance = "FIXED") => {
      const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
      write(at.output_file, `ATTEST ${task}: ${stance} — checked the diff and ran it\n`);
      return call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
    },
    // the merge runner for the wave, then its record
    merge: async (run) => {
      const a = await call("assign_wave_merge", { run_id: run.run_id });
      runShell(a.command);
      return call("record_wave_merge", { run_id: run.run_id });
    },
    // the merge runner only: the record is left to the caller
    assignMerge: async (run) => {
      const a = await call("assign_wave_merge", { run_id: run.run_id });
      runShell(a.command);
      return a;
    },
    // the wave's gate recorded OPEN without a model review (the reproduction suite's shortcut: a gate review needs companions)
    gateOpen: (run) => {
      const st = read(run.state_file);
      const w = st.waves[st.waves.length - 1];
      w.gate = { cycle: w.n, status: "OPEN", no_review: "test fixture" };
      write(run.state_file, st);
    },
    // the build's real gate: open_wave_gate, then each gate lane assigned with a command override that writes a canned
    // review (empty findings, VERDICT: SHIP), the command run, record_result, and record_wave_gate
    gateReview: async (run) => {
      const gate = await call("open_wave_gate", { run_id: run.run_id });
      for (const lane of gate.gate_lanes ?? []) {
        const dir = path.dirname(run.state_file);
        const prompt = path.join(dir, `gate-${gate.cycle}-${lane.lane}.md`);
        write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
        const review = `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP\n"}`;
        const a = await call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt });
        write(a.output_file, review);
        await call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
      }
      return call("record_wave_gate", { run_id: run.run_id });
    },
    // the real gate of a wave that landed nothing (no review is run)
    gate: async (run) => { await call("open_wave_gate", { run_id: run.run_id }); return call("record_wave_gate", { run_id: run.run_id }); },
  };
};
