// The environment preflight of a new-rules build (PD-4, PD-7, PD-10): the approved recipe of every repo of the request is
// checked end to end, in a temporary detached worktree of each repo's base commit, and every result comes back in one list
// [{kind, item, ok, detail}]. It stops at no failure.
//
//   secret_file  each secret file copied from the operator's checkout into the worktree (a missing one: its path only)
//   setup_cmd    each setup command, run in the worktree with the request's path_env
//   tool         each tool's argv, run in the worktree after setup; exit 0 required
//   deployment   one deployment of the approved recipe (a workspace: PD-7's union, started once for the request) on the
//                base commit; its start, and its stop when that failed
//   service      each listed service: running and healthy, or not
//
// The operator's checkout is not touched (a worktree is added to its git metadata and removed again). The temporary
// worktrees are removed and the deployment is stopped on every path. A detail carries an exit code and the path of a log,
// never program output: a setup command or a tool may print a secret, and the result is stored by the caller's tools.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { approvedRecipe, trialRecipe, mergedCompose } from "./environment.mjs";
import { deploymentStore } from "./orbstack.mjs";

const SETUP_TIMEOUT_SEC = 900;
const TOOL_TIMEOUT_SEC = 600;

const git = (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
const item = (kind, name, ok, detail, repo) => ({ kind, item: name, ok, detail, ...(repo ? { repo } : {}) });
const tail = (text) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 400);

// One program, its output (both streams) to a log file. -> {exit, timed_out, error?}
function runLogged(file, args, { cwd, env, log, timeoutSec }) {
  return new Promise((resolve) => {
    let fd = null;
    let child = null;
    let timedOut = false;
    let finished = false;
    let timer = null;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (child?.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* the group is gone */ } }
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
      resolve({ timed_out: timedOut, ...result });
    };
    try {
      fd = fs.openSync(log, "w", 0o600);
      child = spawn(file, args, { cwd, env, stdio: ["ignore", fd, fd], detached: true });
    } catch (err) {
      return finish({ exit: null, error: err.code ?? err.message });
    }
    timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }, timeoutSec * 1000);
    child.on("error", (err) => finish({ exit: null, error: err.code ?? err.message }));
    child.on("close", (code, signal) => finish({ exit: code ?? (signal ? 128 : null) }));
  });
}

const outcome = (r, log) => {
  if (r.error) return { ok: false, detail: `could not start (${r.error})` };
  if (r.timed_out) return { ok: false, detail: `timed out (log: ${log})` };
  if (r.exit === 0) return { ok: true, detail: "exit 0" };
  return { ok: false, detail: `exit ${r.exit} (log: ${log})` };
};

// A listed service is ok when a container of it is running and healthy (or has no health check).
function serviceItem(name, rows, repo) {
  const mine = (rows ?? []).filter((row) => row.service === name);
  if (!mine.length) return item("service", name, false, "no container", repo);
  const bad = mine.find((row) => row.state !== "running" || (row.health && row.health !== "healthy"));
  if (bad) return item("service", name, false, bad.state !== "running" ? `not running (${bad.state})` : `not healthy (${bad.health})`, repo);
  return item("service", name, true, mine.every((row) => row.health === "healthy") ? "running, healthy" : "running", repo);
}

// repos: {alias: path of the checkout}; for a workspace request workspaceRoot is the workspace root (each repo's worktree is
// laid out at its path relative to it, so the merged model's directories resolve). -> {ok, environment, base, recipes}
//   base     {alias: base commit}   recipes  {alias: recipe sha256}, both as the preflight saw them
export async function runEnvironmentPreflight({ repos, pathEnv, stateDir, deploymentStateDir = stateDir, workspaceRoot = null, mode = "approved", verification = [], claimCeiling }) {
  const trial = mode === "trial"; // bin/check-environment.mjs --trial: runs a valid recipe that has no approval yet; only that script passes it
  const environment = [];
  const aliases = Object.keys(repos).sort();
  const workspace = workspaceRoot !== null;
  const label = (alias) => (workspace ? alias : undefined);

  // an unapproved recipe is refused before any command runs: nothing below starts
  const approved = {};
  for (const alias of aliases) {
    const a = trial ? trialRecipe(stateDir, repos[alias]) : approvedRecipe(stateDir, repos[alias]);
    if (!a.approved) environment.push(item("recipe", alias, false, a.detail ?? `the recipe is not approved (${a.reason})`, label(alias)));
    else approved[alias] = a;
  }
  if (environment.length) return { ok: false, environment, base: {}, recipes: {} };
  const base = {};
  const recipes = {};
  for (const alias of aliases) {
    const head = git(repos[alias], ["rev-parse", "--verify", "HEAD"]);
    if (head.status !== 0) return { ok: false, environment: [item("recipe", alias, false, "the repo has no base commit", label(alias))], base: {}, recipes: {} };
    base[alias] = head.stdout.trim();
    recipes[alias] = approved[alias].sha256;
  }

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spec-ralph-preflight-")));
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "spec-ralph-preflight-logs-"));
  const trees = []; // {alias, repo, dir, rel, secrets}
  let store = null;
  let deploymentId = null;
  let stopFailed = false; // reported already
  const runId = `i-${crypto.randomUUID()}`;
  let counter = 0;
  const logFile = () => path.join(logs, `${String(++counter).padStart(3, "0")}.log`);
  try {
    const { copySecretFiles } = await import("../bin/lane-iter.mjs");
    const env = { ...process.env, PATH: pathEnv, ...(workspace ? { SPEC_RALPH_WS: path.join(tmp, "ws") } : {}) };
    for (const alias of aliases) {
      const repo = repos[alias];
      const rel = workspace ? path.relative(workspaceRoot, repo) || "." : ".";
      const dir = workspace ? path.join(tmp, "ws", rel) : path.join(tmp, "wt");
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      const added = git(repo, ["worktree", "add", "--detach", dir, base[alias]]);
      if (added.status !== 0) {
        environment.push(item("worktree", alias, false, `could not make the temporary worktree: ${tail(added.stderr)}`, label(alias)));
        continue;
      }
      const secrets = approved[alias].secret_files ?? [];
      trees.push({ alias, repo, dir, rel, secrets });

      // (a) the secret files, from the checkout
      const { missing } = copySecretFiles(repo, dir, secrets);
      for (const file of secrets) {
        environment.push(missing.includes(file)
          ? item("secret_file", file, false, "missing in the checkout", label(alias))
          : item("secret_file", file, true, "copied from the checkout", label(alias)));
      }
      // (b) setup commands, (c) tools; no failure stops the rest
      for (const cmd of approved[alias].recipe.setup_cmds ?? []) {
        const log = logFile();
        const r = await runLogged("/bin/sh", ["-c", cmd], { cwd: dir, env, log, timeoutSec: SETUP_TIMEOUT_SEC });
        const o = outcome(r, log);
        environment.push(item("setup_cmd", cmd, o.ok, o.detail, label(alias)));
      }
      for (const tool of approved[alias].recipe.tools ?? []) {
        const log = logFile();
        const r = await runLogged(tool.argv[0], tool.argv.slice(1), { cwd: dir, env, log, timeoutSec: TOOL_TIMEOUT_SEC });
        const o = outcome(r, log);
        environment.push(item("tool", tool.name, o.ok, o.detail, label(alias)));
      }
    }

    // (d) one deployment of the approved recipe on the base commit; a workspace's is PD-7's union, started once
    if (trees.length === aliases.length) {
      let model;
      let listed;
      if (workspace) {
        const merged = mergedCompose(new Map(trees.map((t) => [t.alias, { dir: t.rel, recipe: approved[t.alias].recipe, sha256: approved[t.alias].sha256 }])));
        for (const problem of merged.problems) environment.push(item("deployment", "compose", false, problem));
        model = merged.compose;
        listed = trees.flatMap((t) => approved[t.alias].recipe.services.map((name) => ({ name, alias: t.alias })));
        if (merged.problems.length) model = null;
      } else {
        model = approved[aliases[0]].recipe.compose;
        listed = approved[aliases[0]].recipe.services.map((name) => ({ name, alias: undefined }));
      }
      if (model) {
        // an ordinary tracked deployment: the tracker's own store, so a failed stop can be retried with stop_deployment
        store = deploymentStore(deploymentStateDir);
        const target = { key: "preflight", repos: trees.map((t) => ({ dir: t.dir, rel: t.rel, exclude: t.secrets.map((f) => path.resolve(t.dir, f)) })) };
        let rows = null;
        try {
          const started = await store.start(runId, target, { recipe: model });
          deploymentId = started.deployment_id;
          environment.push(item("deployment", "start", true, `started from the ${trial ? "trial" : "approved"} recipe on ${aliases.map((a) => base[a].slice(0, 12)).join(", ")}`));
          rows = (await store.status(runId, deploymentId)).services ?? [];
        } catch (err) {
          // a start that fails has already tried to stop its own deployment (the store does); a failed readiness wait
          // carries each service's own state, so a healthy sibling stays ok
          environment.push(item("deployment", "start", false, tail(err.message)));
          if (Array.isArray(err.services)) rows = err.services;
          if (err.deployment_id) deploymentId = err.deployment_id;
          if (err.cleanup_failed) {
            stopFailed = true;
            environment.push(item("deployment", "stop", false, `cleanup failed; Compose state kept in ${deploymentStateDir} (run ${runId}, deployment ${err.deployment_id}); retry stop_deployment`));
          }
        }
        for (const { name, alias } of listed) {
          environment.push(rows ? serviceItem(name, rows, alias && label(alias)) : item("service", name, false, "the deployment did not start", alias && label(alias)));
        }
        if (deploymentId && rows && !stopFailed) {
          const executed = new Map();
          for (const { cmd, definition } of verification) {
            if (!definition) {
              environment.push(item("verification", cmd, false, "no container check configured for this command"));
              continue;
            }
            const key = JSON.stringify([definition.service, definition.argv, definition.timeout_sec ?? 120]);
            try {
              if (!executed.has(key)) executed.set(key, await store.probe(runId, deploymentId, definition, claimCeiling));
              const { ok, detail, ...result } = executed.get(key);
              environment.push({ ...item("verification", cmd, ok, detail), ...result, timeout_sec: definition.timeout_sec ?? 120 });
            } catch (err) {
              environment.push(item("verification", cmd, false, err.message));
            }
          }
        }
      } else {
        for (const { name, alias } of listed) environment.push(item("service", name, false, "no deployment model", label(alias)));
      }
    }
  } catch (err) {
    environment.push(item("preflight", "internal", false, tail(err.message)));
  } finally {
    if (store && deploymentId && !stopFailed) {
      try {
        await store.stop(runId, deploymentId);
        environment.push(item("deployment", "stop", true, "stopped"));
      } catch (err) {
        environment.push(item("deployment", "stop", false, `${tail(err.message)}; Compose state kept in ${deploymentStateDir} (run ${runId}, deployment ${deploymentId}); retry stop_deployment`));
      }
    }
    for (const t of trees) git(t.repo, ["worktree", "remove", "--force", t.dir]);
    for (const alias of aliases) git(repos[alias], ["worktree", "prune"]);
    fs.rmSync(tmp, { recursive: true, force: true });
    const failed = environment.some((e) => !e.ok);
    if (!failed) fs.rmSync(logs, { recursive: true, force: true });
  }
  return { ok: environment.every((e) => e.ok), environment, base, recipes, ...(deploymentId ? { deployment: { run_id: runId, deployment_id: deploymentId } } : {}) };
}
