// Container evidence: what a deployment runs on (a lane, the merged head, a base), its receipts, and what they prove.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { stateDirFor } from "../environment.mjs";
import { refuse } from "../../machine/guards.mjs";
import { SERVER_ROOT, headsSnapshot, taskLanded } from "./base.mjs";

export function installRuntime(C) {
  const { H } = C;
  // A worker command (lane-iter, wave-merge) rebuilt from its stored arguments. The run's path_env is added here rather
  // than stored with every assignment; an older tracker stored the whole command string, which is returned as is.
  function launchCommand(s, spec) {
    if (!spec) return null;
    if (typeof spec === "string") return spec;
    const timeout = s.check_timeout_sec;
    const args = [...spec.args, "--path-env", s.path_env,
      ...(timeout && ["lane-iter.mjs", "wave-merge.mjs"].includes(spec.bin) ? ["--check-timeout-sec", String(timeout)] : [])];
    return `node ${H.shq(path.join(SERVER_ROOT, "bin", spec.bin))} ${args.map(H.shq).join(" ")} > ${H.shq(spec.out)} 2> ${H.shq(spec.err)}`;
  }
  const { ToolError } = H;
  // every tool reads the run through here: state written before the hand-over model is normalised once (normalise)
  const loadImpl = (id) => C.normalise(H.loadRun(id, { kind: "implement" }));
  // ---------- repos of a run ----------
  // A run changes one repo (layout 1-2: s.repo, s.base_sha, s.integration_branch, s.remote_refs, s.setup_cmds) or,
  // created with a workspace (layout 3), several: s.repos = {alias: {path, rel, base_sha, integration_branch,
  // remote_refs, setup_cmds}}, each task and lane bound to one alias (task.repo, lane.repo) and each wave routed
  // from one head per repo (wave.bases). Everything below reads repos through these accessors, so a single-repo run
  // is a one-repo view of its scalar fields (alias SOLO) and its stored state is never rewritten.
  const SOLO = null;
  const multi = (s) => s.layout >= 3;
  const repoIds = (s) => (multi(s) ? Object.keys(s.repos) : [SOLO]);
  const repoOf = (s, id = SOLO) => {
    if (!multi(s)) return { path: s.repo, base_sha: s.base_sha, integration_branch: s.integration_branch, remote_refs: s.remote_refs ?? {}, setup_cmds: s.setup_cmds ?? [] };
    const r = s.repos[id];
    if (!r) refuse("run.unknown_repo", `unknown repo "${id}" in run ${s.run_id} (repos: ${Object.keys(s.repos).join(", ")})`);
    return r;
  };
  const repoPath = (s, id = SOLO) => repoOf(s, id).path;
  const taskRepo = (s, t) => (multi(s) ? (t?.repo ?? null) : SOLO);
  const laneRepo = (s, l) => (multi(s) ? (l?.repo ?? null) : SOLO);
  // the repo a wave was routed from, at its head then (wave.bases for a workspace run)
  const waveBase = (s, wave, id = SOLO) => (multi(s) ? (wave?.bases?.[id] ?? null) : (wave?.base_sha ?? null));
  // label of a repo in text: "" for a single-repo run, "api: " for a workspace run
  const repoTag = (s, id) => (multi(s) && id ? `${id}: ` : "");
  // Where the run keeps its files. Single repo: <repo>/.spec-ralph/ (tracker.json, report.md, worktrees/ and the
  // operator's qa/), with the run's lane, wave and gate output in <repo>/.spec-ralph/<run8>/ from layout 2 on (od).
  // Workspace: everything in <workspace>/.spec-ralph/runs/<run8>/ (s.state_root), so concurrent runs over
  // different repos of one workspace never share a file.
  const sr = (s, ...p) => (multi(s) ? path.join(s.state_root, ...p) : path.join(s.repo, ".spec-ralph", ...p));
  // Lane, wave and gate output. A run created with layout 2 keeps it under .spec-ralph/<run8>/, so runs on one
  // repo never share these files (an aborted run's lanes/L-1 used to mix with the next run's). tracker.json,
  // report.md, worktrees/ and the operator's qa/ stay at .spec-ralph/. A run without layout (1.9.0 and older)
  // keeps the shared layout it was created with. A workspace run's state root is already its own.
  const od = (s, ...p) => (multi(s) ? sr(s, ...p) : s.layout >= 2 ? sr(s, s.run8, ...p) : sr(s, ...p));
  // The _merge worktree of a repo. A workspace run lays them out like the workspace (worktrees/_merge/<rel>), so a
  // gate lane started at worktrees/_merge sees every repo's merged head side by side, at the same relative paths.
  const mergeRoot = (s) => sr(s, "worktrees", "_merge");
  const mergeWt = (s, id = SOLO) => (multi(s) ? path.join(mergeRoot(s), repoOf(s, id).rel) : mergeRoot(s));
  // Per-call memo of values that cannot change while one read-only call (impl_status, nextHints) runs: the completion
  // blockers, the receipt set of a target, the environment receipt of a check row, the processes of a lane. It lives
  // only for the synchronous call that opened it, never across MCP calls, and keys on the run object itself.
  C.callScope = null;
  const withCallScope = (fn) => {
    if (C.callScope) return fn();
    C.callScope = { runs: new Map(), procs: new Map() };
    try { return fn(); } finally { C.callScope = null; }
  };
  const scopeFor = (s) => {
    if (!C.callScope) return null;
    let memo = C.callScope.runs.get(s);
    if (!memo) C.callScope.runs.set(s, (memo = { blockers: null, receipts: new Map(), env: new Map(), allReceipts: null, contractStatuses: null, assumptionStatuses: null }));
    return memo;
  };
  const implRuntimeTarget = (s, laneId, expected) => {
    const lane = laneId ? C.laneOf(s, laneId) : null;
    const wave = lane ? s.waves.find((w) => w.n === lane.wave) : C.needWave(s);
    if (lane && expected === undefined && ["running", "interrupted"].includes(lane.status)) {
      const result = C.readJson(path.join(lane.out_dir, "result.json"), "lane result");
      if (result.iter !== lane.current_iter || !result.head_sha) refuse("runtime.lane_without_result", "lane has no result for its current iteration");
      expected = result.head_sha;
    }
    const repos = repoIds(s).map((id) => {
      const rel = multi(s) ? repoOf(s, id).rel : ".";
      const own = lane && laneRepo(s, lane) === id;
      const dir = own ? lane.worktree : lane && !fs.existsSync(mergeWt(s, id)) ? repoPath(s, id) : mergeWt(s, id);
      const head = own ? expected ?? lane.last_head_sha : lane ? waveBase(s, wave, id) : multi(s) ? expected?.[id] ?? wave.merge?.heads?.[id] : expected ?? wave.merge?.head_sha;
      // PD-10: a snapshot of a new-rules run leaves the recipe's secret files out by name, whatever the worktree's ignore rules say
      return { alias: aliasOf(s, id), rel, dir, head, exclude: C.secretFilesOf(s, id).map((f) => path.resolve(dir, f)) };
    });
    return {
      key: lane ? `lane:${lane.id}:${lane.attempt_id ?? lane.current_iter}` : `merge:${wave.n}:${wave.merge_assigned?.attempt_id ?? "-"}`,
      repos,
      ...(repos.every((r) => r.head) ? { heads: Object.fromEntries(repos.map((r) => [r.rel, r.head])) } : {}),
    };
  };

  const allowedTaskBases = (s, task, id = SOLO) => {
    const waves = task ? C.uniq(s.lanes.filter((l) => l.task_id === task.id).map((l) => l.wave)) : [];
    return C.uniq([
      multi(s) ? repoOf(s, id).base_sha : s.base_sha,
      ...waves.map((n) => waveBase(s, s.waves.find((w) => w.n === n), id)),
    ].filter(Boolean));
  };
  const cleanGitEnv = () => {
    const env = { ...process.env };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[name];
    return env;
  };
  const removeEphemeralWorktrees = (items) => {
    if (!Array.isArray(items) || !items.length) return;
    const env = cleanGitEnv();
    const parents = new Set();
    for (const { repo, dir, root } of items) {
      if (repo && dir) C.git(repo, ["worktree", "remove", "--force", "--force", dir], { allowFail: true, env });
      if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      if (root) {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
        parents.add(path.dirname(root));
      }
      if (repo) C.git(repo, ["worktree", "prune"], { allowFail: true, env });
    }
    for (const parent of parents) {
      try { if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent); } catch {}
    }
  };
  const cleanupRunBaseWorktrees = (s) => {
    const baseRoot = od(s, "base-worktrees");
    if (!fs.existsSync(baseRoot)) return;
    const kept = new Set(
      (s.runtime ? H.runtimeStore.list(s.run_id) : [])
        .filter((item) => item.status !== "stopped")
        .flatMap((item) => {
          try {
            const file = path.join(stateDirFor(process.env), "orbstack", s.run_id, item.deployment_id, "worktrees.json");
            return JSON.parse(fs.readFileSync(file, "utf8")).flatMap((w) => [w.root, w.dir].filter(Boolean));
          } catch { return []; }
        }),
    );
    const env = cleanGitEnv();
    let entries = [];
    try { entries = fs.readdirSync(baseRoot).map((name) => path.join(baseRoot, name)); } catch {}
    for (const entry of entries) {
      if ([...kept].some((k) => k === entry || k.startsWith(entry + path.sep))) continue;
      for (const id of repoIds(s)) {
        const wtDir = multi(s) ? path.join(entry, repoOf(s, id).rel) : entry;
        C.git(repoPath(s, id), ["worktree", "remove", "--force", "--force", wtDir], { allowFail: true, env });
      }
      try { fs.rmSync(entry, { recursive: true, force: true }); } catch {}
    }
    for (const id of repoIds(s)) C.git(repoPath(s, id), ["worktree", "prune"], { allowFail: true, env });
    try { if (fs.readdirSync(baseRoot).length === 0) fs.rmdirSync(baseRoot); } catch {}
  };
  const implBaseRuntimeTarget = (s0, baseSha, taskId) => {
    const s = C.normalise(s0);
    H.requireString(baseSha, "base_sha");
    if (taskId !== undefined) H.requireString(taskId, "task_id");
    const task = taskId !== undefined ? C.taskOf(s, taskId) : null;
    const keyOf = (headsById) => (multi(s) ? headsSnapshot(headsById) : headsById[SOLO]);
    const candidates = new Map();
    const addCandidate = (headsById) => {
      if (!repoIds(s).every((id) => Boolean(headsById[id]))) return;
      const k = keyOf(headsById);
      if (k && !candidates.has(k)) candidates.set(k, headsById);
    };
    addCandidate(Object.fromEntries(repoIds(s).map((id) => [id, multi(s) ? repoOf(s, id).base_sha : s.base_sha])));
    if (task) {
      for (const n of C.uniq(s.lanes.filter((l) => l.task_id === task.id).map((l) => l.wave))) {
        const w = s.waves.find((x) => x.n === n);
        if (w) addCandidate(Object.fromEntries(repoIds(s).map((id) => [id, waveBase(s, w, id)])));
      }
    }
    const chosen = candidates.get(baseSha);
    if (!chosen) {
      const accepted = [...candidates.keys()];
      if (!task) {
        refuse("start_deployment.base_not_the_runs",
          `base_sha ${baseSha} is not the run's base (${accepted[0] ?? "none"}); pass base_sha ${JSON.stringify(accepted[0] ?? "")} for the run's base, or pass task_id alongside base_sha to deploy the base of a wave that task's lane ran in`,
          accepted[0] ? [{ tool: "start_deployment", args: { run_id: s.run_id, base_sha: accepted[0] } }] : undefined,
        );
      }
      refuse("start_deployment.base_not_the_tasks",
        `base_sha ${baseSha} is not an original base of ${task.id} (accepted: ${accepted.join(" or ")}); pass one of ${task.id}'s accepted base_sha values with task_id ${JSON.stringify(task.id)}`,
        accepted.map((b) => ({ tool: "start_deployment", args: { run_id: s.run_id, task_id: task.id, base_sha: b } })),
      );
    }
    const token = `${String(baseSha).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 16)}-${crypto.randomBytes(6).toString("hex")}`;
    const checkoutRoot = od(s, "base-worktrees", `base-${token}`);
    const ephemeral_worktrees = [];
    const repos = repoIds(s).map((id) => {
      const rel = multi(s) ? repoOf(s, id).rel : ".";
      const dir = multi(s) ? path.join(checkoutRoot, rel) : checkoutRoot;
      const head = chosen[id];
      ephemeral_worktrees.push({ repo: repoPath(s, id), dir, root: checkoutRoot });
      return { alias: aliasOf(s, id), rel, dir, head, exclude: C.secretFilesOf(s, id).map((f) => path.resolve(dir, f)) };
    });
    const materialize = async () => {
      const { copySecretFiles } = await import("../../bin/lane-iter.mjs");
      const env = cleanGitEnv();
      const created = [];
      try {
        for (const id of repoIds(s)) {
          const repo = repoPath(s, id);
          const rel = multi(s) ? repoOf(s, id).rel : ".";
          const dir = multi(s) ? path.join(checkoutRoot, rel) : checkoutRoot;
          fs.mkdirSync(path.dirname(dir), { recursive: true });
          C.git(repo, ["worktree", "prune"], { allowFail: true, env });
          C.git(repo, ["worktree", "add", "--detach", dir, chosen[id]], { env });
          created.push({ repo, dir, root: checkoutRoot });
          const secrets = C.secretFilesOf(s, id);
          if (secrets.length) copySecretFiles(repo, dir, secrets);
        }
      } catch (err) {
        removeEphemeralWorktrees(created.length ? created : ephemeral_worktrees);
        throw err;
      }
    };
    return {
      key: `base:${baseSha}`,
      repos,
      heads: Object.fromEntries(repos.map((r) => [r.rel, r.head])),
      ephemeral_worktrees,
      materialize,
    };
  };

  // A reproduction the operator retired or replaced no longer needs a receipt: its row stays in the iteration's result (the
  // runner's file and digest are what they were), the claim it carried is not asked for. When retiring leaves a task with
  // no claim at all, it has none: T-n is the fallback for a task with nothing to prove, not for one whose proof was retired.
  const reproRetired = (task, row) => row.repro && ["retired", "superseded"].includes((task.repros ?? []).find((x) => x.id === row.repro)?.status);
  const laneRuntimeClaims = (s, task, checks = []) => {
    const kept = checks.filter((row) => !reproRetired(task, row));
    const ids = Orb.runtimeClaims(s.acs, [...task.local_checks, ...kept.filter((row) => !s.repro_container?.on || !row.repro)]);
    // the repair of a container check that failed on the merged head proves that claim again on its own head
    if (task.container_claim && !ids.includes(task.container_claim)) ids.push(task.container_claim);
    return ids.length || kept.length < checks.length ? ids : [task.id];
  };
  // The claims of a lane's latest recorded iteration (D3): those of the row's own result checks, plus the receipts the row
  // holds. Not the task-level fallback alone: a row whose checks carry claims never needed a receipt for the task id.
  const recordedRowClaims = (s, lane, task) => {
    const row = lane.history.findLast((h) => h.head_sha === lane.last_head_sha);
    let checks = [];
    try { checks = row?.result_path ? JSON.parse(fs.readFileSync(row.result_path, "utf8")).checks ?? [] : []; } catch { checks = []; }
    if (!Array.isArray(checks)) checks = [];
    return [...new Set([...laneRuntimeClaims(s, task, checks), ...Object.keys(row?.runtime_evidence ?? {})])];
  };
  const uncheckedPlanSteps = (s) => s.tasks.filter((t) => t.source === "plan" && !s.acs.some((a) => a.steps.includes(Number(t.plan_step))));

  // ---------- the environment a deployment starts from (PD-3, PD-7, P-4, P-8) ----------
  // The approved environment of a new-rules build's repos, read now.
  const aliasOf = (s, id) => (multi(s) ? id : "repo");
  const buildEnvironmentNow = (s) => Orb.approvedEnvironment(stateDirFor(process.env),
    repoIds(s).map((id) => ({ alias: aliasOf(s, id), repo: repoPath(s, id), rel: multi(s) ? repoOf(s, id).rel : "." })), { workspace: multi(s) });
  const REAPPROVED = "the recipe was approved again with content other than the content this build was created under; start a new build under the new recipe";
  // What a new-rules build may start from, or why it may not: { hash, environment } or { problem, kind: "unapproved" | "reapproved" }.
  // The hash is the one approved now, and it must be the one stored at the build's creation.
  const unapprovedProblem = (now) => {
    const where = now.repo && now.alias !== "repo" ? ` in repo ${now.alias}` : "";
    if (now.reason === "no-file" && now.repo) return C.missingRecipeText(`the environment recipe is missing${where}`, now.detail, now.repo);
    return `the environment recipe is not approved${where} (${now.detail})${now.repo ? `. The operator approves it with: ${C.approveCommand(now.repo)}` : ""}`;
  };
  const requiredEnvironment = (s) => {
    const now = buildEnvironmentNow(s);
    if (!now.approved) return { kind: "unapproved", problem: unapprovedProblem(now) };
    if (now.environment_sha256 !== Orb.environmentHash(s.environment, multi(s))) return { kind: "reapproved", problem: REAPPROVED };
    return { hash: now.environment_sha256, environment: now };
  };

  // What the receipts of a target say, whatever claims are asked about: the fingerprint of the target (a read of every
  // tracked file), the receipts that match it and the newest qualifying one per claim.
  const receiptBase = (s, target) => {
    const memo = scopeFor(s);
    const key = memo ? JSON.stringify(target) : null;
    const hit = key !== null ? memo.receipts.get(key) : undefined;
    if (hit?.error) refuse("runtime.receipt_base_unreadable", hit.error);
    if (hit) return hit;
    let source;
    try { source = Orb.fingerprint(target); }
    catch (err) {
      if (key !== null) memo.receipts.set(key, { error: `OrbStack evidence: ${err.message}` });
      refuse("runtime.receipt_base_failed", `OrbStack evidence: ${err.message}`);
    }
    const all = H.runtimeStore.receipts(s.run_id, target, source);
    // a new-rules build counts only a receipt from a deployment started from the recipe that is approved now and was
    // approved when the build was created
    let qualifying = all;
    let environmentProblem = null;
    if (s.rules === 2) {
      const required = requiredEnvironment(s);
      if (required.problem) { qualifying = []; environmentProblem = required.problem; }
      else qualifying = all.filter((item) => item.environment_sha256 === required.hash);
    }
    qualifying = qualifying.filter((item) => Orb.manualReceiptMatches(s.runtime?.manual_checks?.[item.claim] ?? s.finding_check_replacements?.[item.claim]?.definition, item));
    const latest = new Map();
    for (const item of qualifying.sort((a, b) => a.finished_at.localeCompare(b.finished_at))) latest.set(item.claim, item);
    const base = { source, all, qualifying, environmentProblem, latest };
    if (key !== null) memo.receipts.set(key, base);
    return base;
  };
  const runtimeReceiptSet = (s, target, claims) => {
    const { source, all, qualifying, environmentProblem, latest } = receiptBase(s, target);
    const missing = claims.filter((claim) => latest.get(claim)?.outcome !== "verified");
    const foreign = s.rules === 2 ? missing.filter((claim) => all.some((item) => item.claim === claim) && !qualifying.some((item) => item.claim === claim)) : [];
    return { source, missing, foreign, environmentProblem, latest, evidence: Object.fromEntries(claims.filter((claim) => !missing.includes(claim)).map((claim) => [claim, latest.get(claim).evidence_id])) };
  };

  // PD-5: a claim with a reason stored at creation needs no receipt, wherever a new-rules run requires receipts
  const needsReceipt = (s, claims) => claims.filter((claim) => !Object.hasOwn(s.proof_reasons ?? {}, claim));

  const finalManualClaims = (s) => Object.entries(s.runtime?.manual_checks ?? {})
    .filter(([, procedure]) => procedure?.phase === "final").map(([claim]) => claim);
  const withoutFinalManual = (s, claims) => {
    const final = new Set(finalManualClaims(s));
    return claims.filter((claim) => !final.has(claim));
  };

  const requireRuntimeClaims = (s, target, claims) => {
    claims = needsReceipt(s, target.key.startsWith("lane:") ? withoutFinalManual(s, claims) : claims);
    if (!s.runtime || !claims.length) return {};
    return receiptEvidence(s, target, runtimeReceiptSet(s, target, claims));
  };
  // The evidence of a receipt set whose claims are all proven, or the refusal naming what is not
  const receiptEvidence = (s, target, current) => {
    if (current.missing.length) {
      const rest = current.missing.filter((claim) => !current.foreign.includes(claim));
      const parts = [];
      if (current.foreign.length) parts.push(`The receipt for ${current.foreign.join(", ")} on ${target.key} comes from a deployment that was not started from the approved recipe${current.environmentProblem ? ` (${current.environmentProblem})` : ""}. Start a deployment from the approved recipe and run_claim_check again.`);
      // a claim whose newest receipt here did not verify ran and failed (an automatic check or a replay): say so
      const failed = rest.filter((claim) => current.latest.get(claim));
      const none = rest.filter((claim) => !current.latest.get(claim));
      for (const claim of failed) {
        const r = current.latest.get(claim);
        parts.push(`OrbStack evidence required for ${claim} on ${target.key}: its newest receipt ${r.evidence_id} is ${r.outcome}${r.reason ? ` (${r.reason})` : ""}${r.replayed_from ? `, a replay of ${r.replayed_from}` : ""}: the check ran here and did not verify.`);
      }
      if (none.length) parts.push(`OrbStack evidence required for ${none.join(", ")} on ${target.key}. Start the deployment for this run/target once (next_action[0]), run_claim_check for each pending claim with its deployment_id, then retry recording. Once a recorded iteration or merge cites a verified receipt for a claim with no automatic check, later iterations and merges replay it.`);
      const lane = /^lane:([^:]+):/.exec(target.key)?.[1];
      refuse("runtime.receipts_missing", parts.join(" "), [
        { tool: "start_deployment", args: { run_id: s.run_id, ...(lane ? { lane_id: lane } : {}) }, target: target.key },
        ...current.missing.map((claim) => ({
          tool: "run_claim_check", args: { run_id: s.run_id, claim, verdict: "verified" }, target: target.key, needs: "deployment_id from start_deployment",
        })),
      ]);
    }
    return current.evidence;
  };

  // What a lane's container checks say about an iteration whose host checks all passed (PD-3). For each claim the newest
  // receipt for this target from a deployment of the approved recipe decides: `verified` proves it and nothing else does;
  // `blocked` (the check ran and failed: a non-zero exit, the expected line absent, a runner that ran no test, a timeout) is
  // a container failure; no such receipt, a receipt of another recipe, or any other outcome is refused as before. A refusal
  // wins over a failure, so a claim that still needs a manual check never turns into a failed iteration.
  // -> { evidence } when every claim is proven, or { failures: [{ claim, service, argv, exit_code, reason, image, evidence_id }],
  //    evidence? } where evidence holds the receipts of the claims that were proven beside the failures
  const laneRuntimeVerdict = (s, target, claims) => {
    claims = needsReceipt(s, withoutFinalManual(s, claims));
    if (!s.runtime || !claims.length) return { evidence: {} };
    const current = runtimeReceiptSet(s, target, claims);
    const blocked = current.missing.filter((claim) => current.latest.get(claim)?.outcome === "blocked");
    // the claims are already filtered and the set is theirs: reuse it rather than fingerprint the target again
    if (!blocked.length || blocked.length !== current.missing.length) return { evidence: receiptEvidence(s, target, current) };
    return { ...(Object.keys(current.evidence).length ? { evidence: current.evidence } : {}), failures: blocked.map((claim) => {
      const receipt = current.latest.get(claim);
      const image = Object.values(receipt.images ?? {}).find((item) => item?.service === receipt.service)?.image ?? null;
      return { claim, service: receipt.service ?? null, argv: Array.isArray(receipt.argv) ? receipt.argv : [], exit_code: Number.isInteger(receipt.exit_code) ? receipt.exit_code : null, reason: receipt.reason ?? "check failed", image, evidence_id: receipt.evidence_id ?? null };
    }) };
  };

  // How the container judges a Verification claim: an obligation active at creation by delta against the container
  // baseline the run copied at creation (only one captured on the claim's own base commit), a deferred one absolutely.
  // A bypassed build captured no baseline, so a recognized failure of an active obligation is refused as unbaselined.
  // Any other claim is judged as before.
  const verificationStrategy = (s, claim) => {
    const obligation = (s.verification_obligations ?? []).find((o) => o.claim === claim);
    if (!obligation) return {};
    if (obligation.state !== "active") return { strategy: "absolute" };
    const base = containerBaseCommit(s, obligation.cmd);
    const baseline = (s.verification_baseline_container ?? []).find((record) => record?.claim === claim && record.base_commit === base);
    if (baseline) return { strategy: "baseline-delta", baseline };
    return { strategy: "baseline-delta", ...(s.preflight_verification?.policy === "bypassed" ? { preflight_bypassed: true } : {}) };
  };
  const containerBaseCommit = (s, cmd) => {
    const alias = /^SR_REPO=(\S+) /.exec(cmd)?.[1];
    if (multi(s)) return alias ? repoOf(s, alias)?.base_sha ?? null : null;
    return s.base_sha ?? null;
  };
  // A claim with no automatic check and no manual procedure (a finding check F-NNN from record_wave_gate, a bare command
  // check-<hash> the build was not given a check for) gets its receipt from run_claim_check by hand. Once a recorded lane
  // iteration or wave merge has cited a verified receipt for it, a later target replays that receipt's definition in the
  // deployment its automatic checks use: the new target gets its own fresh receipt (bound to its own source,
  // replayed_from the cited one), so nothing is credited across revisions, and the orchestrator does not start a
  // deployment per lane iteration and merge for it. Only a receipt the tracker accepted as the claim's proof is replayed
  // (never a stray one: a replacement baseline that shows the defect, a reproduction's), and only one that would qualify
  // now (a new-rules build: the approved recipe). -> Map claim -> definition
  const citedProof = (s) => {
    const cited = new Set();
    const add = (evidence) => { for (const [claim, id] of Object.entries(evidence ?? {})) cited.add(`${claim} ${id}`); };
    for (const lane of s.lanes) for (const row of lane.history ?? []) add(row.runtime_evidence);
    for (const wave of s.waves) add(wave.merge?.runtime_evidence);
    return cited;
  };
  const replayDefinitions = (s, claims, ceiling) => {
    const out = new Map();
    const open = claims.filter((claim) => !Object.hasOwn(s.runtime.checks ?? {}, claim) && !Object.hasOwn(s.runtime.manual_checks ?? {}, claim));
    if (!open.length) return out;
    let hash = null;
    if (s.rules === 2) {
      const required = requiredEnvironment(s);
      if (required.problem) return out;
      hash = required.hash;
    }
    const cited = citedProof(s);
    if (!cited.size) return out;
    const verified = H.runtimeStore.receipts(s.run_id)
      .filter((item) => item.outcome === "verified" && !item.repro && open.includes(item.claim) && cited.has(`${item.claim} ${item.evidence_id}`) && (hash === null || item.environment_sha256 === hash))
      .sort((a, b) => a.finished_at.localeCompare(b.finished_at));
    const latest = new Map();
    for (const item of verified) latest.set(item.claim, item);
    for (const [claim, item] of latest) {
      const def = { service: item.service, argv: item.argv, expected: item.expected, observation: item.observation,
        ...(item.level ? { level: item.level } : {}), ...(item.artifact_path ? { artifact_path: item.artifact_path } : {}),
        timeout_sec: ceiling, replayed_from: item.evidence_id };
      if (!Orb.claimCheckProblem({ ...def, claim, verdict: "verified" }, ceiling)) out.set(claim, def);
    }
    return out;
  };
  const autoRuntimeClaims = async (s, target, claims, onProgress = null) => {
    claims = needsReceipt(s, claims);
    if (!s.runtime || !claims.length) return;
    const { missing } = runtimeReceiptSet(s, target, claims);
    const ceiling = Orb.claimCheckCeiling(s);
    const replays = replayDefinitions(s, missing, ceiling);
    const configured = missing.filter((claim) => Object.hasOwn(s.runtime.checks ?? {}, claim) || replays.has(claim));
    if (!configured.length) return;
    const definitionOf = (claim) => replays.get(claim) ?? s.runtime.checks[claim];
    let deployment;
    try {
      // Prewarming executes commands, so validate the entire batch before starting it.
      for (const claim of configured) {
        const problem = Orb.claimCheckProblem({ ...definitionOf(claim), claim, verdict: "verified" }, ceiling);
        if (problem) throw new Error(`runtime.checks[${claim}]: ${problem}`);
      }
      deployment = await startDeployment(s, target, {});
      const proofBatch = new Map();
      // Group claims by service so independent containers (e.g. ms-backend and legacy-php) run concurrently
      // while claims within one service stay serialized (preserving Encore's shared local test-DB isolation).
      const byService = new Map();
      for (const claim of configured) {
        const def = { ...definitionOf(claim), claim, verdict: "verified", lifecycle: true, ...verificationStrategy(s, claim), deployment_id: deployment.deployment_id };
        const svc = def.service || "__default__";
        if (!byService.has(svc)) byService.set(svc, []);
        byService.get(svc).push(def);
      }
      const phpConcurrency = Math.max(1, Number.parseInt(process.env.REVIEW_TRACKER_PHP_CONCURRENCY ?? "2", 10) || 2);
      const progress = {
        total_claims: configured.length,
        completed_claims: 0,
        services: Object.fromEntries([...byService.entries()].map(([svc, defs]) => [svc, { total: defs.length, completed: 0 }])),
      };
      onProgress?.({ ...progress, services: structuredClone(progress.services) });
      await Promise.all([...byService.entries()].map(async ([service, defs]) => {
        if (typeof H.runtimeStore.prewarmFileBatch === "function") {
          await H.runtimeStore.prewarmFileBatch(s.run_id, {
            deployment_id: deployment.deployment_id,
            service,
            checks: defs,
            timeout_sec: Math.max(...defs.map((d) => d.timeout_sec ?? 120)),
            ceiling,
            php_concurrency: phpConcurrency,
          }, proofBatch);
        }
        for (const def of defs) {
          await H.runtimeStore.check(s.run_id, def, ceiling, proofBatch);
          progress.completed_claims++;
          progress.services[service].completed++;
          onProgress?.({ ...progress, services: structuredClone(progress.services) });
        }
      }));
    } catch (err) { refuse("runtime.auto_verification_blocked", `OrbStack verification blocked: ${err.message}`); }
    finally { if (deployment) await H.runtimeStore.stop(s.run_id, deployment.deployment_id).catch((err) => { refuse("runtime.auto_stop_failed", err.message); }); }
  };

  // Each Verification obligation's disposition, derived from the stored obligations, task landed-ness, the current wave's
  // merge and the receipts on the current integration revision; never stored, so a reload or a repeated call gives the
  // same answer (D14, D15). blocked: no producer, or a named path still missing after its producer landed. deferred: a
  // task it waits on has not landed. waived: an operator reason, and its host row exited 0 (a pre-existing failure is no pass here). verified: its host row passed
  // (pre-existing failures only counts) and a verified receipt exists for this revision. pending: anything else.
  // -> the obligations with disposition, and reason / evidence_id where they apply
  function verificationDispositions(s) {
    const obligations = s.verification_obligations ?? [];
    if (!obligations.length) return [];
    const merge = C.curWave(s)?.merge;
    let receipts;
    const receiptSet = () => (receipts ??= (() => {
      try { return runtimeReceiptSet(s, implRuntimeTarget(s), obligations.map((o) => o.claim)); }
      catch (err) { return { error: err.message }; }
    })());
    return obligations.map((o) => {
      const at = (disposition, extra = {}) => ({ ...o, disposition, ...extra });
      if (o.state === "blocked") return at("blocked", { reason: o.reason ?? "blocked at creation" });
      if (o.state === "deferred") {
        const open = o.waiting_on.filter((id) => !taskLanded(s, id));
        if (open.length) return at("deferred", { reason: `waiting on ${open.join(", ")}` });
      }
      const row = !merge ? null : o.state === "active"
        ? (merge.verification ?? []).find((c) => c.cmd === o.cmd)
        : (merge.activated_verification ?? []).find((c) => c.claim === o.claim);
      if (!row) return at("pending", { reason: merge ? "not run by the latest merge" : "no merge recorded in the current wave" });
      if (row.blocked) return at("blocked", { reason: row.blocked });
      if (!row.preexisting && !C.checkOk(row)) return at("pending", { reason: `the host check failed (exit ${row.exit})` });
      if (Object.hasOwn(s.proof_reasons ?? {}, o.claim)) {
        if (!C.checkOk(row)) return at("pending", { reason: `a waiver covers only the container proof; the host check failed (exit ${row.exit})` });
        return at("waived", { reason: s.proof_reasons[o.claim] });
      }
      if (!s.runtime) return at("verified");
      const set = receiptSet();
      const receipt = set.latest?.get(o.claim);
      if (set.error || receipt?.outcome !== "verified") return at("pending", { reason: set.error ?? "no verified receipt on the current integration revision" });
      return at("verified", { evidence_id: receipt.evidence_id });
    });
  }

  // The one path that starts a deployment, for `start_deployment` and the build's own automatic checks: it looks up the
  // approved recipe of the run's repo (a workspace: PD-7's union) and starts from it and from nothing else. A new-rules
  // build with no usable approved recipe cannot start one. A review run uses the approved recipe when its repo has one and
  // otherwise starts as it always did. params: the call's own compose_file / recipe, when it carried any.
  const startDeployment = async (s, target, params = {}) => {
    const callSource = { compose_file: params.compose_file, recipe: params.recipe };
    const given = callSource.compose_file !== undefined || callSource.recipe !== undefined ||
      (s.runtime && (s.runtime.compose_file !== undefined || s.runtime.recipe !== undefined));
    // only the two source fields reach the store: any other field of the run's runtime (`approved` among them) is not a source
    const legacy = (changed_files) => {
      const from = callSource.compose_file === undefined && callSource.recipe === undefined ? (s.runtime ?? {}) : callSource;
      return H.runtimeStore.start(s.run_id, target, { compose_file: from.compose_file, recipe: from.recipe, changed_files });
    };
    // a wave-gate review run starts its deployments under its new-rules parent build's rules (its recipe location and pinned hash)
    const parent = s.gate_for ? H.loadRun(s.gate_for, { kind: "implement" }) : null;
    const owner = parent?.rules === 2 ? parent : s;
    const build = owner.mode === "implement";
    const strict = build && owner.rules === 2;
    let decision;
    try {
      // a build reads its recipes where the build was created (never a lane's worktree); a review reads its target's repos
      const environment = build ? buildEnvironmentNow(owner) : Orb.targetEnvironment(stateDirFor(process.env), target);
      decision = Orb.deploymentSource(environment, { given, strict, expectedHash: strict ? Orb.environmentHash(owner.environment, multi(owner)) : null, unapprovedMessage: unapprovedProblem, reapprovedMessage: REAPPROVED });
    } catch (err) { refuse("start_deployment.source_refused", err.message); }
    if (typeof target.materialize === "function") await target.materialize();
    try {
      const changed_files = build ? await deploymentChangedFiles(owner, target) : {};
      if (decision.source === "discover") return await legacy(changed_files);
      const environment = decision.environment;
      return await H.runtimeStore.start(s.run_id, target, { changed_files, overlay: params.overlay, approved: { compose: environment.compose, services: environment.services, environment_sha256: environment.environment_sha256, service_repos: environment.service_repos, setup: environment.setup, host_mounts: environment.host_mounts, path_env: owner.path_env ?? s.path_env } });
    } catch (err) {
      removeEphemeralWorktrees(target.ephemeral_worktrees);
      throw err;
    }
  };
  // Each repo's paths changed from the build's base to the target's head, by the repo's alias in the target.
  const deploymentChangedFiles = async (s, target) => {
    const { changedPathList } = await import("../../bin/lane-iter.mjs");
    const byAlias = {};
    for (const r of target.repos) {
      const base = multi(s) ? s.repos?.[r.alias]?.base_sha : s.base_sha;
      if (!base) continue;
      try { byAlias[r.alias] = changedPathList(r.dir, base, r.head ?? "HEAD"); }
      catch (err) { refuse("start_deployment.changed_files_unreadable", `the changed-file list of ${r.alias} could not be read: ${err.message}`); }
    }
    return byAlias;
  };

  Object.assign(C, {
    launchCommand, ToolError, loadImpl, SOLO, multi, repoIds, repoOf, repoPath, taskRepo, laneRepo, waveBase,
    repoTag, sr, od, mergeRoot, mergeWt, withCallScope, scopeFor, implRuntimeTarget, allowedTaskBases,
    cleanupRunBaseWorktrees, implBaseRuntimeTarget, laneRuntimeClaims, recordedRowClaims, uncheckedPlanSteps,
    aliasOf, requiredEnvironment, runtimeReceiptSet, needsReceipt, finalManualClaims, withoutFinalManual,
    requireRuntimeClaims, laneRuntimeVerdict, replayDefinitions, autoRuntimeClaims, verificationDispositions,
    startDeployment,
  });
}
