// The environment preflight of a new-rules build (PD-4, PD-7, PD-10): the approved recipe of every repo of the request is
// checked end to end, in a temporary detached worktree of each repo's base commit, and every result comes back in one list
// [{kind, item, ok, detail}]. It stops at no failure.
//
//   secret_file  each secret file copied from the operator's checkout into the worktree (a missing one: its path only)
//   host_mount   each of the recipe's opt-in host mounts: its source is present
//   setup_cmd    each setup command, run in the worktree with the request's path_env
//   tool         each tool's argv, run in the worktree after setup; exit 0 required
//   deployment   one deployment of the approved recipe (a workspace: PD-7's union, started once for the request) on the
//                base commit; its start, and its stop when that failed
//   service      each listed service: running and healthy, or not
//   verification each Verification obligation the caller sends, with its disposition (verificationItem)
//   host         container memory before the deployment (always ok; a short-memory or stale-database note goes to warnings)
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
import { deploymentStore, setupProduced } from "./orbstack.mjs";
import { synthesizeCheckArgv } from "./runtime-proof-batch.mjs";

const SETUP_TIMEOUT_SEC = 900;
const TOOL_TIMEOUT_SEC = 600;

const git = (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
const item = (kind, name, ok, detail, repo) => ({ kind, item: name, ok, detail, ...(repo ? { repo } : {}) });
const tail = (text) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 400);

// Container memory, read before the deployment starts (informational: never fails the preflight, deletes nothing).
// Encore's `sqldb-*-test` databases are never cleaned up and pile up in the OrbStack VM until a recipe's own database is
// OOM-killed (4K build i-b4fa6e0a, as-spec-mysql). -> {kind: "host", item: "container memory", ok: true, detail, warning?}
// or null when docker cannot answer. `run(args)` -> {status, stdout}; the default calls the orbstack context, 15 s each.
const MEMORY_WARN_FREE_BYTES = 4 * 1024 ** 3;
const runDocker = (args) => spawnSync("docker", ["--context", "orbstack", ...args], { encoding: "utf8", timeout: 15000 });
const UNIT = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };
export function parseMemBytes(text) {
  const m = /^\s*([\d.]+)\s*([kmgt]?i?b)\s*$/i.exec(String(text ?? ""));
  return m && UNIT[m[2].toLowerCase()] ? Number(m[1]) * UNIT[m[2].toLowerCase()] : null;
}
const gib = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
export function containerMemoryItem(run = runDocker) {
  const info = run(["info", "--format", "{{.MemTotal}}"]);
  const total = info?.status === 0 ? Number(String(info.stdout).trim()) : NaN;
  if (!Number.isFinite(total) || total <= 0) return null;
  const stats = run(["stats", "--no-stream", "--format", "{{.Name}}|{{.MemUsage}}"]);
  if (stats?.status !== 0) return null;
  const rows = String(stats.stdout).split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const [name, usage = ""] = line.split("|");
    return { name, bytes: parseMemBytes(usage.split("/")[0]) ?? 0 };
  });
  const used = rows.reduce((n, r) => n + r.bytes, 0);
  const free = Math.max(0, total - used);
  const stale = rows.filter((r) => /^sqldb-.*-test/.test(r.name));
  const staleBytes = stale.reduce((n, r) => n + r.bytes, 0);
  const detail = `docker VM ${gib(total)}; ${rows.length} running container(s) use ${gib(used)} (${gib(free)} free); ${stale.length} Encore sqldb-*-test container(s) (${gib(staleBytes)})`;
  const short = free < MEMORY_WARN_FREE_BYTES;
  const warning = short || stale.length ? `container memory: ${detail}.${short ? " Less than 4 GiB is free, so a test database may be OOM-killed during the build." : ""}${stale.length ? " Stop stale Encore test databases you no longer need (docker ps --filter name=sqldb-) before starting; nothing was removed." : ""}` : null;
  return { kind: "host", item: "container memory", ok: true, detail, ...(warning ? { warning } : {}) };
}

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

const UNHEALTHY_AFTER_UP = /^start and wait for services: service \S+ is not running and healthy \(/;
const startedItem = (trial, aliases, base) =>
  item("deployment", "start", true, `started from the ${trial ? "trial" : "approved"} recipe on ${aliases.map((a) => base[a].slice(0, 12)).join(", ")}`);

// One Verification obligation at preflight -> its item {kind: "verification", item, ok, detail, disposition, claim?,
// waiting_on?, ...probe result}. `ok` is false only for `blocked`. An obligation without a `state` is `active`.
//   active    with a check definition: probed; ready, baseline-captured or blocked as the probe says. Without one: ready
//             when a manual procedure or an operator reason covers it (`covered`), else blocked.
//   deferred  not probed while a named path is missing (`missing_paths`) or it has no definition; else probed for
//             executability only: an execution-error or not-executed run is blocked, any other run stays deferred.
//   blocked   its reason, never probed.
async function verificationItem(obligation, probe) {
  const { cmd, claim, state = "active", waiting_on = [], reason, definition, covered, missing_paths = [] } = obligation;
  const row = (ok, detail, disposition, extra = {}) => ({
    ...item("verification", cmd, ok, detail), ...(claim ? { claim } : {}), disposition,
    ...(disposition === "deferred" ? { waiting_on } : {}), ...extra,
  });
  const waits = `waits on ${waiting_on.join(", ")}`;
  if (state === "blocked") return row(false, `blocked: ${reason ?? "the obligation cannot run"}`, "blocked");
  if (state === "deferred" && missing_paths.length) return row(true, `deferred: ${missing_paths.join(", ")} missing at the base; ${waits}`, "deferred");
  if (state === "deferred" && !definition) return row(true, `deferred: no container check to probe; ${waits}`, "deferred");
  if (!definition) {
    if (covered) return row(true, covered === "manual" ? "ready: manual procedure" : "ready: operator reason", "ready");
    return row(false, "no container check configured for this command", "blocked");
  }
  let result;
  try {
    result = await probe(definition);
  } catch (err) {
    return row(false, err.message, "blocked");
  }
  const { ok, detail, disposition: probed, ...measured } = result;
  const extra = { ...measured, timeout_sec: definition.timeout_sec ?? 120 };
  const cannotRun = measured.observation_class === "execution-error" || measured.observation_class === "not-executed";
  const disposition = state === "deferred" ? (cannotRun || measured.git_absent ? "blocked" : "deferred") : probed;
  if (disposition === "blocked") return row(false, `${detail} (${measured.observation_class})`, "blocked", extra);
  if (disposition === "deferred") return row(true, `deferred: the command can run at the base (${measured.observation_class}); ${waits}`, "deferred", extra);
  return row(true, detail, disposition, extra);
}

// A listed service is ok when a container of it is running and healthy (or has no health check).
function serviceItem(name, rows, repo) {
  const mine = (rows ?? []).filter((row) => row.service === name);
  if (!mine.length) return item("service", name, false, "no container", repo);
  const bad = mine.find((row) => row.state !== "running" || (row.health && row.health !== "healthy"));
  if (bad) return item("service", name, false, bad.state !== "running" ? `not running (${bad.state})` : `not healthy (${bad.health})`, repo);
  return item("service", name, true, mine.every((row) => row.health === "healthy") ? "running, healthy" : "running", repo);
}

// Do not run the claim to check its environment. It may be red on the base
// by design, or require task output that does not exist yet.
export function prerequisiteProbes(checks) {
  const probes = new Map();
  const unknown = new Map();
  for (const [claim, definition] of checks) {
    const { service, argv, prerequisites } = definition;
    const entries = [
      ...(prerequisites?.files ?? []).map((name) => ({ kind: "file", name })),
      ...(prerequisites?.executables ?? []).map((exe) => typeof exe === "string"
        ? { kind: "executable", name: exe }
        : { kind: "version", name: exe.name, version: exe.version, versionArg: exe.version_arg ?? "--version" }),
    ];
    if (prerequisites && argv?.[0] && !argv[0].includes("/")) entries.push({ kind: "executable", name: argv[0] });
    if (!prerequisites)
      unknown.set(claim, { ...item("claim-prerequisite", claim, true, "a check has undeclared command dependencies; declare prerequisites for environment inputs"), claim, disposition: "unknown" });
    for (const entry of entries) {
      const key = JSON.stringify([service, entry]);
      if (!probes.has(key)) probes.set(key, { service, ...entry, claims: new Set() });
      probes.get(key).claims.add(claim);
    }
  }
  return { probes: [...probes.values()].map(({ claims, ...probe }) => ({ ...probe, claims: [...claims] })), unknown: [...unknown.values()] };
}

async function checkPrerequisites(store, runId, deploymentId, checks, ceiling) {
  const { probes, unknown } = prerequisiteProbes(checks);
  const rows = [];
  const script = {
    file: 'test -f "$1" && test -r "$1"',
    executable: 'command -v -- "$1" >/dev/null',
    version: 'out=$("$1" "$3" 2>&1) && printf "%s\n" "$out" | grep -Eq "(^|[^[:alnum:]_.+-])v?$2($|[+-]|[^[:alnum:]_.+-])"',
  };
  async function worker() {
    for (;;) {
      const index = cursor++;
      if (index >= probes.length) return;
      const { kind, name, version, versionArg, service, claims } = probes[index];
      const versionPattern = version?.replace(/[.+]/g, "\\$&") ?? "";
      const probe = {
        service, argv: ["sh", "-c", script[kind], "preflight", name, versionPattern, versionArg ?? ""],
        timeout_sec: 15, expected: "prerequisite available", observation: "Read-only environment prerequisite",
      };
      const start = performance.now();
      let detail;
      let ok = false;
      try {
        const result = await store.probe(runId, deploymentId, probe, ceiling);
        ok = result.exit === 0 && result.disposition === "ready";
        detail = ok ? "available" : result.detail;
      } catch (err) { detail = err.message; }
      rows[index] = {
        ...item("claim-prerequisite", `${service}: ${kind} ${name}${version ? ` ${version}` : ""}`, ok, detail),
        claims, duration_ms: Math.round(performance.now() - start),
      };
    }
  }
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, probes.length) }, worker));
  return [...rows, ...unknown];
}

// repos: {alias: path of the checkout}; for a workspace request workspaceRoot is the workspace root (each repo's worktree is
// laid out at its path relative to it, so the merged model's directories resolve). -> {ok, environment, base, recipes}
//   base     {alias: base commit}   recipes  {alias: recipe sha256}, both as the preflight saw them
export async function runEnvironmentPreflight({ repos, pathEnv, stateDir, deploymentStateDir = stateDir, workspaceRoot = null, mode = "approved", verification = [], runtimeChecks = [], claimCeiling, memoryProbe = containerMemoryItem }) {
  const startedAt = performance.now();
  const timings = {};
  const trial = mode === "trial"; // bin/check-environment.mjs --trial: runs a valid recipe that has no approval yet; only that script passes it
  const environment = [];
  const warnings = []; // informational (container memory): never a failed item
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
      const tree = { alias, repo, dir, rel, secrets };
      trees.push(tree);

      // (a) the secret files, from the checkout
      const { missing } = copySecretFiles(repo, dir, secrets);
      for (const file of secrets) {
        environment.push(missing.includes(file)
          ? item("secret_file", file, false, "missing in the checkout", label(alias))
          : item("secret_file", file, true, "copied from the checkout", label(alias)));
      }
      // (b) setup commands, (c) tools; no failure stops the rest. This worktree is fresh (made above, secret files placed,
      // nothing else), so setup's run here is a clean run: its output, listed before any tool runs (a tool's cache is not
      // setup output), is what the deployment's snapshot copies (orbstack.mjs setupProduced, the rule every deployment uses).
      const setupCmds = approved[alias].recipe.setup_cmds ?? [];
      for (const cmd of setupCmds) {
        const log = logFile();
        const r = await runLogged("/bin/sh", ["-c", cmd], { cwd: dir, env, log, timeoutSec: SETUP_TIMEOUT_SEC });
        const o = outcome(r, log);
        environment.push(item("setup_cmd", cmd, o.ok, o.detail, label(alias)));
      }
      try { tree.clean_setup_output = setupCmds.length ? setupProduced(dir, secrets) : []; } catch { tree.clean_setup_output = []; }
      // (b2) a trial runs a passing setup a second time in the same worktree: a lane reruns setup in its worktree after a
      // failed iteration, so a command that fails once its git-ignored output exists (`cp -n` exits 1 on macOS when the
      // target is there) breaks every rerun (AC-14 L-23). Flagged here; the recipe is the repo's to fix.
      const firstRun = environment.slice(-setupCmds.length);
      if (trial && setupCmds.length && firstRun.every((x) => x.ok)) {
        for (const cmd of setupCmds) {
          const log = logFile();
          const r = await runLogged("/bin/sh", ["-c", cmd], { cwd: dir, env, log, timeoutSec: SETUP_TIMEOUT_SEC });
          const o = outcome(r, log);
          environment.push(item("setup_rerun", cmd, o.ok, o.ok ? "a second run in the same worktree passes"
            : `setup is not idempotent: a second run in the same worktree failed (${o.detail}). Lanes rerun setup in their worktree after a failed iteration, so every rerun would fail; make the command safe to repeat (e.g. cp -f, or [ -e target ] || cp ...)`, label(alias)));
        }
      }
      for (const tool of approved[alias].recipe.tools ?? []) {
        const log = logFile();
        const r = await runLogged(tool.argv[0], tool.argv.slice(1), { cwd: dir, env, log, timeoutSec: TOOL_TIMEOUT_SEC });
        const o = outcome(r, log);
        environment.push(item("tool", tool.name, o.ok, o.detail, label(alias)));
      }
    }

    // (c2) the opt-in host mounts: each source present (the deployment below refuses a missing one)
    const hostMounts = trees.flatMap((t) => (approved[t.alias].host_mounts ?? []).map((m) => ({ ...m, alias: t.alias })));
    for (const m of hostMounts) {
      const present = fs.existsSync(m.real);
      environment.push(item("host_mount", `${m.service}:${m.target}`, present, present ? `${m.kind} mounted read-only from ${m.real}` : `missing: ${m.real}`, label(m.alias)));
    }
    // (d) one deployment of the approved recipe on the base commit; a workspace's is PD-7's union, started once
    if (trees.length === aliases.length) {
      let model;
      let listed;
      let environmentSha256;
      if (workspace) {
        const merged = mergedCompose(new Map(trees.map((t) => [t.alias, { dir: t.rel, recipe: approved[t.alias].recipe, sha256: approved[t.alias].sha256 }])));
        for (const problem of merged.problems) environment.push(item("deployment", "compose", false, problem));
        model = merged.compose;
        environmentSha256 = merged.sha256;
        listed = trees.flatMap((t) => approved[t.alias].recipe.services.map((name) => ({ name, alias: t.alias })));
        if (merged.problems.length) model = null;
      } else {
        model = approved[aliases[0]].recipe.compose;
        environmentSha256 = approved[aliases[0]].sha256;
        listed = approved[aliases[0]].recipe.services.map((name) => ({ name, alias: undefined }));
      }
      if (model) {
        try {
          const memory = memoryProbe?.();
          if (memory) {
            const { warning, ...row } = memory;
            environment.push(row);
            if (warning) warnings.push(warning);
          }
        } catch { /* informational only */ }
        // an ordinary tracked deployment: the tracker's own store, so a failed stop can be retried with stop_deployment
        store = deploymentStore(deploymentStateDir);
        const target = { key: "preflight", repos: trees.map((t) => ({ dir: t.dir, rel: t.rel, exclude: t.secrets.map((f) => path.resolve(t.dir, f)), clean_setup_output: t.clean_setup_output })) };
        let rows = null;
        try {
          const baseToBase = Object.fromEntries(aliases.map((alias) => [alias, []]));
          const started = await store.start(runId, target, { changed_files: baseToBase, approved: { compose: model, services: listed.map((l) => l.name), environment_sha256: environmentSha256,
            setup: Object.fromEntries(trees.map((t) => [t.rel, { setup_cmds: approved[t.alias].recipe.setup_cmds ?? [], secret_files: t.secrets }])), path_env: pathEnv,
            host_mounts: trees.flatMap((t) => approved[t.alias].host_mounts ?? []) } });
          deploymentId = started.deployment_id;
          environment.push(startedItem(trial, aliases, base));
          rows = (await store.status(runId, deploymentId)).services ?? [];
        } catch (err) {
          // a start that fails has already tried to stop its own deployment (the store does); a failed readiness wait
          // carries each service's own state, so a healthy sibling stays ok
          const unhealthyAfterUp = Array.isArray(err.services) && UNHEALTHY_AFTER_UP.test(err.message);
          environment.push(unhealthyAfterUp ? startedItem(trial, aliases, base) : item("deployment", "start", false, tail(err.message)));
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
          timings.setup_and_deployment_ms = Math.round(performance.now() - startedAt);
          const prerequisitesStarted = performance.now();
          environment.push(...await checkPrerequisites(store, runId, deploymentId, runtimeChecks, claimCeiling));
          timings.prerequisites_ms = Math.round(performance.now() - prerequisitesStarted);
          const verificationStarted = performance.now();
          const executed = new Map();
          for (const obligation of verification) {
            const row = await verificationItem(obligation, async (definition) => {
              const key = JSON.stringify([definition.service, synthesizeCheckArgv(definition) ?? definition.argv, definition.timeout_sec ?? 120]);
              if (!executed.has(key)) executed.set(key, await store.probe(runId, deploymentId, definition, claimCeiling));
              return executed.get(key);
            });
            environment.push(row);
          }
          timings.verification_ms = Math.round(performance.now() - verificationStarted);
        }
      } else {
        for (const { name, alias } of listed) environment.push(item("service", name, false, "no deployment model", label(alias)));
      }
    }
  } catch (err) {
    environment.push(item("preflight", "internal", false, tail(err.message)));
  } finally {
    const cleanupStarted = performance.now();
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
    timings.cleanup_ms = Math.round(performance.now() - cleanupStarted);
  }
  // where each repo's host mounts resolved for this run (--approve records an approval of exactly these)
  const mounting = aliases.filter((alias) => approved[alias].host_mounts);
  const host_mounts = Object.fromEntries(mounting.map((alias) => [alias, approved[alias].host_mounts]));
  return { ok: environment.every((e) => e.ok), environment, base, recipes, ...(mounting.length ? { host_mounts } : {}), timings: { ...timings, total_ms: Math.round(performance.now() - startedAt) }, ...(warnings.length ? { warnings } : {}), ...(deploymentId ? { deployment: { run_id: runId, deployment_id: deploymentId } } : {}) };
}
