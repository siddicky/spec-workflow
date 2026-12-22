#!/usr/bin/env node
// check-environment <repo>... — judge a drafted environment recipe (<repo>/.spec-ralph/environment.json) before it is approved.
// Written for /spec-environment, the skill that authors recipes; JSON on standard output.
//
//   check-environment.mjs <repo>... [--workspace <root>]
//       Static check. Runs no recipe command and starts no container. It reports the file's problems (the same rules the
//       approval uses), whether HEAD is the tip of base_branch, any ${...} left in the Compose model, a Compose model the
//       deployment would refuse (`docker compose config` on a snapshot of HEAD plus the deploy-time rules), a workspace's
//       name clashes, and a warning for each listed service that neither builds from the snapshot nor binds it.
//   check-environment.mjs <repo>... [--workspace <root>] --trial --expect <sha8> [--path-env <PATH>]
//       The static check, then (when it found no problem) the preflight on the unapproved recipe: setup commands and tools
//       run on the host in a temporary worktree of HEAD, one deployment starts and stops. --expect names the hash the static
//       check printed (one 8-character prefix for one repo; alias:prefix for each repo of a workspace, repeated or comma
//       separated). A trial records no approval and no preflight pass: a build is still refused until the recipe is approved
//       and preflight_impl_run passes.
//   ... --trial --expect ... --approve
//       After a trial in which every item passed, records the approval of exactly the hash the trial loaded, for every repo
//       of the request or none. This is the only way through this script to an approval: no trial pass, no approval. A recipe
//       with `host_mounts` also needs --allow-host-mounts, the operator's explicit opt-in to what those paths expose.
//
// With a linked git worktree as <repo> the recipe of its main checkout is used (recipeRoot).
// Exit: 0 nothing wrong (and, with --approve, approved), 1 a problem or a failed trial, 2 usage error.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  approvedRecipe, loadRecipe, mergedCompose, recipePath, recipeRoot, recipeTracked, recordApproval, excludeRecipeDir, stateDirFor, readImportRecord, hostMountWarnings,
} from "../server/environment.mjs";
import { resolveComposeModel, snapshot, mountHostMounts } from "../server/orbstack.mjs";
import { runEnvironmentPreflight } from "../server/env-preflight.mjs";
import * as WS from "../server/workspace.mjs";

const git = (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const tail = (text) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 400);

function parseArgs(argv) {
  const out = { repos: [], workspace: null, trial: false, approve: false, allowHostMounts: false, expect: [], pathEnv: null, problems: [] };
  const value = (i, flag) => {
    if (i + 1 >= argv.length) { out.problems.push(`${flag} needs a value`); return null; }
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--trial") out.trial = true;
    else if (a === "--approve") out.approve = true;
    else if (a === "--allow-host-mounts") out.allowHostMounts = true;
    else if (a === "--workspace") { const v = value(i, a); i++; if (v !== null) out.workspace = v; }
    else if (a === "--path-env") { const v = value(i, a); i++; if (v !== null) out.pathEnv = v; }
    else if (a === "--expect") { const v = value(i, a); i++; if (v !== null) out.expect.push(...v.split(",").map((s) => s.trim()).filter(Boolean)); }
    else if (a.startsWith("--")) out.problems.push(`unknown argument ${a}`);
    else out.repos.push(a);
  }
  if (out.approve && !out.trial) out.problems.push("--approve needs --trial: an approval follows a passing trial only");
  if (out.trial && !out.expect.length) out.problems.push("--trial needs --expect <sha8> (the hash the static check printed)");
  if (!out.workspace && !out.repos.length) out.problems.push("missing the repo path");
  if (!out.workspace && out.repos.length > 1) out.problems.push("several repos need --workspace <root>");
  return out;
}

// -> { repos: {alias: path}, workspaceRoot|null } or { problem }
function targetOf(args) {
  if (!args.workspace) return { repos: { repo: real(args.repos[0]) }, workspaceRoot: null };
  const root = real(args.workspace);
  let all;
  try {
    if (WS.findWorkspace(root) !== root) return { problem: `${root} is not a workspace root (no marker file)` };
    all = WS.workspaceRepos(root);
  } catch (e) {
    return { problem: e.message };
  }
  const repos = {};
  if (!args.repos.length) Object.assign(repos, all);
  else {
    for (const given of args.repos) {
      const hit = Object.entries(all).find(([alias, dir]) => alias === given || real(dir) === real(given));
      if (!hit) return { problem: `${given} is not a repo of the workspace ${root}` };
      repos[hit[0]] = hit[1];
    }
  }
  if (!Object.keys(repos).length) return { problem: `the workspace ${root} has no repo` };
  return { repos, workspaceRoot: root };
}

const hasVar = (model) => /\$\{/.test(JSON.stringify(model));
const bindsSnapshot = (service) => (service?.volumes ?? []).some((v) => v && typeof v === "object" ? v.type === "bind" : /^(\.|\/)/.test(String(v).split(":")[0]));

// the temporary detached worktrees of HEAD, a snapshot of them in `dest`, then `fn`; all removed on every path
async function inSnapshot(repos, workspaceRoot, secretsOf, fn) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spec-ralph-check-")));
  const trees = [];
  try {
    const entries = [];
    for (const alias of Object.keys(repos).sort()) {
      const rel = workspaceRoot ? path.relative(workspaceRoot, repos[alias]) || "." : ".";
      const dir = workspaceRoot ? path.join(tmp, "ws", rel) : path.join(tmp, "wt");
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      const added = git(repos[alias], ["worktree", "add", "--detach", dir, "HEAD"]);
      if (added.status !== 0) throw new Error(`could not make the temporary worktree of ${alias}: ${tail(added.stderr)}`);
      trees.push({ alias, repo: repos[alias], dir });
      entries.push({ alias, dir, rel, exclude: secretsOf(alias).map((f) => path.resolve(dir, f)) });
    }
    const dest = path.join(tmp, "snapshot");
    fs.mkdirSync(dest);
    snapshot(entries.map(({ dir, rel, exclude }) => ({ dir, rel, exclude })), dest);
    return await fn({ dest, entries, tmp });
  } finally {
    for (const t of trees) git(t.repo, ["worktree", "remove", "--force", t.dir]);
    for (const alias of Object.keys(repos)) git(repos[alias], ["worktree", "prune"]);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The static check. -> { ok, repos: {alias: {...}}, workspace_sha256? }
export async function staticCheck({ repos, workspaceRoot, stateDir, forApproval = false }) {
  const aliases = Object.keys(repos).sort();
  const report = {};
  const loadedBy = {};
  for (const alias of aliases) {
    const repo = repos[alias];
    const loaded = loadRecipe(repo);
    loadedBy[alias] = loaded;
    const state = approvedRecipe(stateDir, repo);
    const entry = {
      path: repo,
      recipe_path: recipePath(repo),
      ...(recipeRoot(repo) !== real(repo) ? { note: `${repo} is a linked worktree; the recipe of its main checkout ${recipeRoot(repo)} is used` } : {}),
      exists: loaded.exists,
      sha256: loaded.sha256,
      sha8: loaded.sha256 ? loaded.sha256.slice(0, 8) : null,
      approved: state.approved === true,
      problems: [...loaded.problems],
      warnings: hostMountWarnings(loaded.host_mounts),
      ...(loaded.host_mounts ? { host_mounts: loaded.host_mounts.map(({ kind, service, target, source, real: resolved }) => ({ kind, service, target, source, real: resolved })) } : {}),
    };
    if (loaded.exists && !loaded.problems.length && state.reason === "host-mount-moved") entry.warnings.push(state.detail);
    const imported = readImportRecord(stateDir, repo);
    if (imported) {
      entry.import = {
        source: imported.source,
        source_sha256: imported.source_sha256,
        source_approval: imported.source_approval ?? null,
        imported_at: imported.imported_at,
        current: loaded.sha256 === imported.imported_sha256,
      };
    }
    report[alias] = entry;
    if (!loaded.exists || loaded.problems.length) continue;
    const root = loaded.root;
    if (recipeTracked(repo)) {
      const msg = "git tracks the recipe file: a commit could change what was approved; untrack it (git rm --cached) and keep it ignored";
      (forApproval ? entry.problems : entry.warnings).push(msg);
    }
    const branch = loaded.recipe.base_branch;
    // HEAD and the working tree are the checkout's own (a linked worktree has its own); the branch ref is shared with the
    // main checkout. The trial snapshots this checkout's HEAD, and a build checks this checkout's HEAD against the tip.
    const tip = git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
    const head = git(repo, ["rev-parse", "--verify", "HEAD"]);
    if (tip.status !== 0) entry.problems.push(`the recipe's base_branch ${branch} is not a branch of the repo`);
    else if (head.status !== 0 || tip.stdout.trim() !== head.stdout.trim()) entry.problems.push(`the checked-out commit is not the tip of ${branch}; check out ${branch} at its tip (the trial and a build run on HEAD)`);
    if (git(repo, ["status", "--porcelain", "--untracked-files=no"]).stdout.trim()) entry.warnings.push("uncommitted changes to tracked files: the trial and a build run on HEAD and will not see them");
    if (hasVar(loaded.recipe.compose)) entry.problems.push("the Compose model still holds a ${...} variable: deployments resolve no host environment (the model is checked with --no-env-resolution, but up is not), so write a literal test value");
  }
  const blocked = aliases.some((a) => !loadedBy[a].exists || report[a].problems.length);
  let workspaceSha = null;
  if (!blocked) {
    const secretsOf = (alias) => loadedBy[alias].secret_files ?? [];
    try {
      await inSnapshot(repos, workspaceRoot, secretsOf, async ({ dest, entries, tmp }) => {
        let model;
        let listed;
        let owner;
        if (workspaceRoot) {
          const merged = mergedCompose(new Map(entries.map((e) => [e.alias, { dir: e.rel, recipe: loadedBy[e.alias].recipe, sha256: loadedBy[e.alias].sha256 }])));
          workspaceSha = merged.sha256;
          if (merged.problems.length) {
            for (const p of merged.problems) for (const alias of aliases) report[alias].problems.push(`workspace merge: ${p}`);
            return;
          }
          model = merged.compose;
          listed = merged.services;
          owner = Object.fromEntries(entries.flatMap((e) => loadedBy[e.alias].recipe.services.map((s) => [s, e.alias])));
        } else {
          model = loadedBy[aliases[0]].recipe.compose;
          listed = loadedBy[aliases[0]].recipe.services;
          owner = Object.fromEntries(listed.map((s) => [s, aliases[0]]));
        }
        const input = path.join(tmp, "recipe.json");
        fs.writeFileSync(input, JSON.stringify(model));
        let resolved;
        try {
          resolved = await resolveComposeModel({ root: dest, file: input, projectDir: dest, project: "specwf-check", listed });
        } catch (e) {
          for (const alias of aliases) report[alias].problems.push(`a deployment would refuse this recipe: ${tail(e.message)}`);
          return;
        }
        try {
          mountHostMounts(resolved.model, aliases.flatMap((alias) => loadedBy[alias].host_mounts ?? []));
        } catch (e) {
          for (const alias of aliases) report[alias].problems.push(`a deployment would refuse this recipe: ${tail(e.message)}`);
        }
        for (const name of listed) {
          const service = resolved.model.services?.[name];
          if (!service?.build && !bindsSnapshot(service)) {
            report[owner[name]].warnings.push(`service ${name} neither builds from the snapshot nor binds it: fine for a third-party image, but a service that runs this repo's code must build from or bind the snapshot, never a host-built image tag`);
          }
        }
      });
    } catch (e) {
      for (const alias of aliases) report[alias].problems.push(`the static check could not run: ${tail(e.message)}`);
    }
  }
  const ok = aliases.every((a) => report[a].exists && report[a].problems.length === 0);
  return { ok, repos: report, ...(workspaceSha ? { workspace_sha256: workspaceSha } : {}) };
}

// --expect: "<sha8>" for one repo, "<alias>:<sha8>" for each repo of a workspace. -> problems
function expectProblems(args, repos, report) {
  const problems = [];
  const aliases = Object.keys(repos);
  const given = new Map();
  for (const e of args.expect) {
    const m = /^(?:([^:]+):)?([0-9a-f]{8,64})$/.exec(e);
    if (!m) { problems.push(`--expect ${JSON.stringify(e)} is not a hash prefix (at least 8 hex digits) or alias:prefix`); continue; }
    given.set(m[1] ?? (aliases.length === 1 ? aliases[0] : ""), m[2]);
  }
  for (const alias of aliases) {
    const want = given.get(alias);
    const sha = report[alias].sha256;
    if (!want) problems.push(`--expect has no hash for ${alias}`);
    else if (!sha || !sha.startsWith(want)) problems.push(`the recipe of ${alias} is ${report[alias].sha8}, not ${want}: it changed since the static check; run the static check again`);
  }
  return problems;
}

export async function checkEnvironment({ argv, stdout, stderr, env }) {
  const err = (s) => stderr.write(`${s}\n`);
  const args = parseArgs(argv);
  if (args.problems.length) {
    for (const p of args.problems) err(`check-environment: ${p}`);
    err("usage: check-environment.mjs <repo>... [--workspace <root>] [--trial --expect <sha8> [--approve [--allow-host-mounts]] [--path-env <PATH>]]");
    return 2;
  }
  const target = targetOf(args);
  if (target.problem) {
    err(`check-environment: ${target.problem}`);
    return 2;
  }
  const { repos, workspaceRoot } = target;
  const stateDir = stateDirFor(env);
  const out = (value, code) => { stdout.write(`${JSON.stringify(value, null, 2)}\n`); return code; };

  const checked = await staticCheck({ repos, workspaceRoot, stateDir, forApproval: args.approve });
  const result = { mode: args.trial ? (args.approve ? "trial+approve" : "trial") : "static", ok: checked.ok, repos: checked.repos, ...(checked.workspace_sha256 ? { workspace_sha256: checked.workspace_sha256 } : {}) };
  if (!args.trial) return out(result, checked.ok ? 0 : 1);
  if (!checked.ok) return out({ ...result, trial: "not run: the static check found problems" }, 1);
  const mismatch = expectProblems(args, repos, checked.repos);
  if (mismatch.length) return out({ ...result, ok: false, trial: "not run", problems: mismatch }, 1);
  const mounting = Object.keys(repos).sort().filter((alias) => checked.repos[alias].host_mounts);
  if (args.approve && mounting.length && !args.allowHostMounts) {
    return out({ ...result, ok: false, trial: "not run", problems: [`the recipe of ${mounting.join(", ")} has host_mounts; approving it needs --allow-host-mounts, passed only after the operator agreed to the warnings above`] }, 1);
  }

  const preflight = await runEnvironmentPreflight({
    repos, pathEnv: args.pathEnv ?? env.PATH ?? process.env.PATH, stateDir, workspaceRoot, mode: "trial",
  });
  result.environment = preflight.environment;
  result.ok = preflight.ok;
  if (!preflight.ok) return out(result, 1);
  if (!args.approve) return out(result, 0);

  // every repo or none: each hash must still be the one the trial loaded before any record is written
  const moved = Object.keys(repos).filter((alias) => loadRecipe(repos[alias]).sha256 !== preflight.recipes[alias]);
  if (moved.length) return out({ ...result, ok: false, approved: [], problems: [`the recipe of ${moved.join(", ")} changed while the trial ran; nothing was approved`] }, 1);
  const approved = [];
  try {
    for (const alias of Object.keys(repos).sort()) {
      recordApproval(stateDir, repos[alias], preflight.recipes[alias], preflight.host_mounts?.[alias] ?? []);
      excludeRecipeDir(recipeRoot(repos[alias]));
      approved.push(alias);
    }
  } catch (e) {
    return out({ ...result, ok: false, approved, problems: [`${e.message}`] }, 1);
  }
  return out({ ...result, approved, approved_hashes: Object.fromEntries(approved.map((a) => [a, preflight.recipes[a]])) }, 0);
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exitCode = await checkEnvironment({ argv: process.argv.slice(2), stdout: process.stdout, stderr: process.stderr, env: process.env });
}
