// Merging a wave; tools: assign_wave_merge, retry_wave_verification, record_wave_merge.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { create, fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  LANE_TERMINAL, OPEN_TASK, canonicalRepoPath, checkRepo, deliversAcs, failureSignatureList,
  groupVerificationFailures, headsSnapshot, infrastructureFailure, liveAcs, observationOf, readRec, recAlive,
  splitMergeChecks, splitVerificationObligations, taskNum, unlanded, withRepo,
} from "./base.mjs";

export function installMerge(C) {
  const { tools, H } = C;
  // ---------- wave merge ----------

  // lanes the recorded assignment merges that are done no more (their task was resolved, or they were reset)
  C.assignedNotDone = (s, wave) => (wave.merge_assigned?.lanes ?? []).map((id) => s.lanes.find((l) => l.id === id)).filter((l) => l && l.status !== "done");
  const reassign = (s) => [{ tool: "assign_wave_merge", args: { run_id: s.run_id } }];

  tools.assign_wave_merge = {
    description:
      "Build the wave-merge command: every done, unmerged, non-superseded lane branch is merged --no-ff into the integration branch in the _merge worktree (a branch with an unresolved conflict task, or whose done repair is itself held back, is held back; a repair lane is merged before the branch it repairs, which then lands as already contained; a branch that failed to merge earlier is retried, which is all a merge-only wave does), then Verification, every merge check and the acceptance checks that must hold now run on the merged head: those a done task holds (its own and the ones handed to it when resolve_task closed a task in its favour) and those the run holds (a task resolved on_base). An open task's checks wait for its lane; a waived task's are gone (impl_status.waived_checks). Manifest rows are {task_id: the task the check came from, held_by?: the task holding it now, or run, ac, cmd}. The merge check of an AC is deferred (deferred_merge_checks: {ac, cmd, waiting_on}) while a task delivering it is still open (a task closed in favour of another hands its ACs to that task), or is done but its branch is held back. The merge records the change number it was assigned at: something changed later (impl_status.unverified) is not covered by it. Refuses while any wave lane is not terminal (done/returned/superseded). A verified reproduction (task.repros) that passed on a lane that merges now, or merged in an earlier wave, is added to the merge checks as {ac: null, cmd, repro: '<task>/<id>', lane}: a merge check of this wave and a regression check of every later one; a lane that did not merge adds none (record_wave_merge ignores the row of a lane that conflicted or failed to merge).",
    schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      C.noAbort(s);
      C.noPause(s);
      if (C.syncContractDrift(s)) H.saveRun(s);
      C.requireNoOpenContractChanges(s);
      const wave = C.needWave(s);
      if (wave.merge) refuse("assign_wave_merge.already_merged", `wave ${wave.n} merge is already recorded`);
      const busy = s.lanes.filter((l) => wave.lanes.includes(l.id) && !LANE_TERMINAL.has(l.status));
      if (busy.length) refuse("assign_wave_merge.lanes_active", `wave ${wave.n} lanes still active: ${busy.map((l) => `${l.id}(${l.status})`).join(", ")}`);
      // a picked task resolved before it got a lane (resolve_task) needs none
      const unassigned = wave.task_ids.filter((id) => !s.lanes.some((l) => l.task_id === id && l.wave === wave.n) && C.taskOf(s, id).status !== "skipped" && C.taskOf(s, id).status !== "done");
      if (unassigned.length) refuse("assign_wave_merge.picks_without_lane", `picked tasks without a lane: ${unassigned.join(", ")} — assign_lane_iteration them first`);
      const needsRerun = wave.task_ids.filter((id) => {
        const t = C.taskOf(s, id);
        const l = s.lanes.filter((x) => x.task_id === id && x.wave === wave.n).pop();
        return l?.status === "returned" && (l.retired_by === "reset_lane (stale_facts)" || l.retired_by === "reset_lane (ancestry)") && t.status === "returned";
      });
      if (needsRerun.length) refuse("assign_wave_merge.reset_needs_rerun", `task(s) reset for stale/invalid merge-base facts still need a rerun: ${needsRerun.join(", ")} — assign_lane_iteration (or resolve_task) first`);
      const held = C.heldBranches(s);
      const staleMerge = C.mergeable(s)
        .map((l) => ({ l, issue: C.divergentLaneIssue(s, l, { checkAttest: !l.accepted && Boolean(l.attest) }) }))
        .filter(({ issue }) => Boolean(issue));
      if (staleMerge.length) {
        refuse("assign_wave_merge.stale_evidence", `cannot merge lane(s) with unverified or pre-upgrade divergent diff evidence: ${staleMerge.map(({ issue }) => issue.reason).join("; ")}`);
      }
      const moved = C.mergeable(s).filter((l) => l.accepted).map((l) => ({ l, tip: C.git(C.repoPath(s, C.laneRepo(s, l) ?? undefined), ["rev-parse", "--verify", "-q", `refs/heads/${l.branch}^{commit}`], { allowFail: true }) })).filter(({ l, tip }) => tip !== l.accepted_head);
      if (moved.length) refuse("assign_wave_merge.accepted_moved", `accepted lane(s) moved since the operator accepted them: ${moved.map(({ l, tip }) => `${l.id} branch ${l.branch} is at ${tip ?? "(missing)"}, accepted_head ${l.accepted_head}`).join("; ")} — reset the branch to its accepted_head, then assign_wave_merge again`);
      const drifted = H.git ? [] : C.mergeable(s)
        .filter((l) => !l.accepted && l.last_head_sha && C.HEX_SHA_RE.test(l.last_head_sha))
        .map((l) => ({ l, tip: C.git(C.repoPath(s, C.laneRepo(s, l) ?? undefined), ["rev-parse", "--verify", "-q", `refs/heads/${l.branch}^{commit}`], { allowFail: true }) }))
        .filter(({ l, tip }) => tip && tip !== l.last_head_sha);
      if (drifted.length) {
        refuse("assign_wave_merge.branch_moved", `lane branch(es) moved since their recorded head: ${drifted.map(({ l, tip }) => `${l.id} branch ${l.branch} is at ${tip}, recorded head ${l.last_head_sha}`).join("; ")} — reset the branch to its recorded head or reset_lane before merging`);
      }
      const lanes = C.mergeOrder(s, C.mergeable(s)).map((l) => ({ id: l.id, task_id: l.task_id, branch: l.branch, ...(l.accepted ? { sha: l.accepted_head } : {}), ...(C.multi(s) ? { repo: C.laneRepo(s, l) } : {}) }));
      const dir = wave.verification_attempts?.length ? C.od(s, "waves", `w${wave.n}`, `verification-${wave.verification_attempts.length + 1}`) : C.od(s, "waves", `w${wave.n}`);
      // the worker of an earlier assignment writes the same worktree and the same result file
      const worker = readRec(path.join(dir, "merge.pid"));
      if (recAlive(worker)) refuse("assign_wave_merge.worker_running", `wave ${wave.n}'s merge worker of the earlier assignment is still running (pid ${worker.pid}): record_wave_merge when it exits, or stop it (kill ${worker.pid}) and assign_wave_merge again`, [{ tool: "record_wave_merge", args: { run_id: s.run_id }, needs: `the merge worker (pid ${worker.pid}) to exit` }]);
      fs.mkdirSync(dir, { recursive: true });
      // An AC's merge check runs only once the steps that deliver it have landed. Before that it is
      // expected to fail, and a failing merge check becomes a "Fix failing check" task an executor
      // could satisfy out of order, the cheapest way. Regression checks from gate findings always run.
      const { run: mergeRun, deferred } = splitMergeChecks(s, held);
      const obligations = splitVerificationObligations(s, lanes);
      // the plan's merge checks, then the reproductions that passed on a lane that merges now or merged before
      const landingApproved = lanes.flatMap((l) => C.approvedEditsAt(C.taskOf(s, l.task_id), C.waveBase(s, wave, C.taskRepo(s, C.taskOf(s, l.task_id)))));
      const mergeRows = (() => { const rows = mergeRun.map((c) => ({ ...C.withOracle(s, C.withProperty(s, c), landingApproved) })); return [...rows, ...C.reproMergeRows(s, new Set(lanes.map((l) => l.id)), rows)]; })();
      const since = C.changedSince(s);
      const assumptionChecks = C.assumptionCheckRows(s);
      const manifest = {
        setup: C.repoIds(s).flatMap((id) => (C.repoOf(s, id).setup_cmds ?? []).map((cmd) => ({ cmd: withRepo(C.multi(s) ? id : null, cmd) }))),
        wave: wave.n,
        // the repo-wide Verification commands are baselined once, before the first wave lands anything
        ...(!s.verification_baseline && s.verification.length ? { baseline: true } : {}),
        // what already failed on the run's base, so the merge attributes only failures that are new (wave-merge)
        ...(C.multi(s) && s.verification_baseline
          ? { attribution_baseline: Object.fromEntries(s.verification_baseline.checks.filter((b) => b.exit !== 0).map((b) => [b.cmd, s.review_contract_version === 0 ? C.knownSigs(s, b) : { ...C.withEnv(s, b), sigs: C.knownSigs(s, b) }])) }
          : {}),
        lanes,
        ...(since ? { changed_since: since } : {}),
        ...(assumptionChecks.length ? { assumption_checks: assumptionChecks } : {}),
        ...(s.reference_oracles?.length ? { reference_files: s.reference_oracles.map((o) => ({ ac: o.ac, files: o.files })) } : {}),
        ...(obligations.deferred.length ? { deferred_verification: obligations.deferred } : {}),
        // a workspace run: every repo of the run (so the merged workspace is complete), each with its own lanes
        ...(C.multi(s)
          ? { repos: C.repoIds(s).map((id) => ({ alias: id, repo: C.repoPath(s, id), worktree: C.mergeWt(s, id), branch: C.repoOf(s, id).integration_branch, changed_from: C.repoOf(s, id).base_sha, lanes: lanes.filter((l) => l.repo === id), ...(C.secretFilesOf(s, id).length ? { secret_files: C.secretFilesOf(s, id) } : {}) })) }
          : { changed_from: s.base_sha, ...(C.secretFilesOf(s).length ? { secret_files: C.secretFilesOf(s) } : {}) }),
        checks: {
          verification: s.verification,
          ...(obligations.activated.length ? { activated_verification: obligations.activated } : {}),
          merge: mergeRows,
          // the acceptance checks that must hold on the merged head: those a done task holds (its own and the ones
          // handed to it when a task was closed in its favour) and those the run holds (a task resolved on_base).
          // An open task's checks wait for its lane; a waived check is gone. task_id names the task the check came
          // from (held_by: who holds it now, when that is another task or the run); the order is that of those tasks.
          local: [
            ...s.tasks.filter((t) => t.status === "done").flatMap((t) => C.withBaseline(s, t.local_checks ?? []).map((c) => ({ task_id: c.from ?? t.id, ...(c.from ? { held_by: t.id } : {}), c: C.withOracle(s, c, landingApproved) }))),
            ...C.withBaseline(s, s.run_checks ?? []).map((c) => ({ task_id: c.from ?? null, held_by: C.RUN, c: C.withOracle(s, c, landingApproved) })),
          ]
            .sort((a, b) => taskNum({ id: a.task_id }) - taskNum({ id: b.task_id }))
            .map(({ c, ...row }) => ({ ...row, ...c, ac: c.ac, cmd: c.cmd, ...(c.delta_of !== undefined ? { delta_of: c.delta_of } : {}), ...(c.baseline_sigs ? { baseline_sigs: c.baseline_sigs } : {}) })),
        },
      };
      const manifestFile = path.join(dir, "merge-manifest.json");
      fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
      const mwt = C.multi(s) ? C.mergeRoot(s) : C.mergeWt(s);
      const args = C.multi(s)
        ? ["--manifest", manifestFile, "--workspace-root", mwt, "--out-dir", dir]
        : ["--repo", C.repoPath(s), "--worktree", mwt, "--branch", C.repoOf(s).integration_branch, "--manifest", manifestFile, "--out-dir", dir];
      const launch_spec = { bin: "wave-merge.mjs", args, out: path.join(dir, "wave-merge.out"), err: path.join(dir, "wave-merge.err") };
      const command = C.launchCommand(s, launch_spec);
      // seq: the changes (stamp) this manifest was built with; one made later is not covered by this merge
      // repro_rows: every reproduction a merge row of this manifest names, kept in run state (the worker writes only its
      // result): record_wave_merge requires a result for each, whatever the result or an edited manifest says
      const merge_assigned = { attempt_id: crypto.randomUUID(), manifest_file: manifestFile, out_dir: dir, result_path: path.join(dir, "result.json"), lanes: lanes.map((l) => l.id), deferred_merge_checks: deferred, deferred_verification: obligations.deferred, repro_rows: C.reproRowsOf(s, mergeRows), seq: s.seq ?? 0, assigned_at: H.nowIso(), launch_spec };
      fire("wave_merge", wave, "assigned", { s, worker_alive: Boolean(recAlive(worker)), off_head: [...staleMerge, ...moved, ...drifted], write() { wave.merge_assigned = merge_assigned; } });
      try {
        fs.rmSync(wave.merge_assigned.result_path);
      } catch {}
      H.pushEvent(s, `wave ${wave.n} merge assigned: ${lanes.map((l) => l.id).join(", ") || "(no lanes)"}`);
      H.saveRun(s);
      const merging = new Set(lanes.map((l) => l.id));
      const accepted = s.lanes.filter((l) => l.accepted && merging.has(l.id));
      const landing = accepted.length ? `; it lands ${C.laneList(accepted)}, ${C.acceptedLanding(accepted)}` : "";
      return { wave: wave.n, lanes: lanes.map((l) => l.id), merge_worktree: mwt, manifest_file: manifestFile, result_path: wave.merge_assigned.result_path, deferred_merge_checks: deferred, deferred_verification: obligations.deferred, activated_verification: obligations.activated.map((o) => o.claim), command, note: `launch as a background Bash task; on completion call record_wave_merge${landing}` };
    },
  };

  // The failing checks' identity: kind, command, exit and recognised failure lines (volatile parts normalised by the
  // signature reader). null when any failing row timed out, has no log, or yields no recognised or a capped signature list.
  function verificationFailureSignature(failing) {
    if (!failing.length || !failureSignatureList) return null;
    const rows = [];
    for (const c of failing) {
      if (c.timed_out || !c.log) return null;
      let list;
      try { list = failureSignatureList(c.log); } catch { return null; }
      if (!list?.recognized || list.capped || !list.sigs.length) return null;
      // an infrastructure failure (a test database that died, a service that went away) repeats its lines when it happens
      // again, but a rerun can still pass: no shortcut, the retries stay (the same rule as rerun_lane_checks' classifier)
      if (list.sigs.some((x) => C.SERVICE_CONNECTION.test(x))) return null;
      try { if (infrastructureFailure && infrastructureFailure(fs.readFileSync(c.log, "utf8"))) return null; } catch { return null; }
      rows.push({ kind: c.kind, cmd: c.cmd, ac: c.ac ?? null, exit: c.exit, sigs: [...list.sigs].sort() });
    }
    rows.sort((a, b) => `${a.kind}\0${a.cmd}\0${a.ac}`.localeCompare(`${b.kind}\0${b.cmd}\0${b.ac}`));
    return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  }

  // Two retries for failures. Verifying a passed merge again, because its head or environment moved, spends none of them:
  // with none left the run could only be aborted.
  const failedAttempts = (wave) => (wave.verification_attempts ?? []).filter((a) => a.merge?.all_checks_passed !== true).length;
  C.retriesSpent = (wave) => wave.merge?.all_checks_passed !== true && failedAttempts(wave) >= 2;
  const retryDue = (s, wave) => {
    if (wave.verification_retry || !wave.merge.all_checks_passed) return "the merge failed a check";
    const stale = C.staleReceipts(s, wave);
    if (stale.length) return stale[0];
    if (!s.runtime || !Object.keys(wave.merge.runtime_evidence ?? {}).length) return null;
    try { C.requireRuntimeClaims(s, C.implRuntimeTarget(s), Object.keys(wave.merge.runtime_evidence)); return null; } catch (err) { return err.message; }
  };

  tools.retry_wave_verification = {
    description: "Retry all required checks on the same integration revision, preserving every attempt and consuming a verification budget (two retries per wave), without an implementation wave or fabricated repair task. A retry that reruns the same head and fails with the same failure lines (same checks, exits and recognised failure lines) is deterministic: record_wave_merge then opens the repair task at once instead of asking for the second retry. Failures that show service-connection or infrastructure errors (a test database that died) never count as deterministic: both retries stay.",
    schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
    run(params) {
      const s = C.loadImpl(params.run_id); H.requireOpen(s); C.noAbort(s); C.noPause(s);
      const wave = C.needWave(s);
      if (!wave.merge) refuse("retry_wave_verification.not_merged", "record the current merge first");
      const due = retryDue(s, wave);
      if (!due) refuse("retry_wave_verification.not_due", `wave ${wave.n}'s merge passed its checks and its receipts are current: there is nothing to verify again`, [{ tool: "impl_status", args: { run_id: s.run_id } }]);
      if (C.retriesSpent(wave)) refuse("retry_wave_verification.budget", "verification retry budget exhausted");
      if (wave.merge.deterministic_failure) refuse("retry_wave_verification.deterministic", "the last retry failed with the same failure lines on the same head, so a rerun cannot change it: route the verification repair task instead");
      let gate = null;
      if (s.gate_run_id && wave.gate_cycle) {
        gate = H.loadRun(s.gate_run_id);
        if (Object.values(gate.lanes).some((l) => l.status === "assigned" || l.aux_tasks?.length)) refuse("retry_wave_verification.reviews_in_flight", "gate reviews are in flight; finish recording them before verification retry", [{ tool: "next_action", args: { run_id: s.gate_run_id } }]);
        if (gate.cycle_cap < s.wave_cap * 3) { gate.cycle_cap = s.wave_cap * 3; H.saveRun(gate); }
      }
      (wave.verification_attempts ??= []).push({ merge: wave.merge, assignment: wave.merge_assigned, gate: wave.gate ?? null, gate_cycle: wave.gate_cycle ?? null, gate_scope: wave.gate_scope ?? null, at: H.nowIso() });
      wave.retry_gate_cycle_floor = Math.max(wave.retry_gate_cycle_floor ?? 0, wave.gate_cycle ?? 0);
      const facts = { due, gate, attempt: wave.verification_attempts.at(-1) };
      fire("wave_merge", wave, "retried", { s, ...facts, write() { delete wave.merge; delete wave.merge_assigned; } });
      fire("wave_gate", wave, "dropped", { ...facts, write() { delete wave.gate; delete wave.gate_cycle; delete wave.gate_scope; delete wave.gate_snapshot; } });
      wave.verification_retry = false;
      H.pushEvent(s, `wave ${wave.n} verification retry ${wave.verification_attempts.length}`); H.saveRun(s);
      return tools.assign_wave_merge.run({ run_id: s.run_id });
    },
  };

  // In-flight record_wave_merge jobs keyed by "<run_id>:wave-<n>:<attempt_id>". Keeps long container proof
  // runs from hitting the 1800s MCP idle timeout: record_wave_merge waits up to wait_sec (default 900s, or 0
  // with async: true), returns { status: "running", pending: true, job_id, progress } if still working, and
  // delivers the completed result idempotently on the next poll without starting a duplicate deployment.
  const mergeRecordJobs = new Map();
  const activeMergeJob = (runId) => {
    for (const job of mergeRecordJobs.values()) {
      if (job.run_id === runId && job.status === "running") {
        return {
          job_id: job.job_id,
          wave: job.wave,
          status: job.status,
          started_at: job.started_at,
          elapsed_sec: Math.round((Date.now() - job.started_ms) / 1000),
          ...(job.progress ? { progress: job.progress } : {}),
        };
      }
    }
    return null;
  };
  const waitForMergeJob = async (job, waitSec) => {
    if (job.status !== "running" || waitSec <= 0) return;
    let timer;
    try {
      await Promise.race([
        job.promise.catch(() => {}),
        new Promise((resolve) => {
          timer = setTimeout(resolve, Math.min(waitSec * 1000, 2 ** 31 - 1));
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  function resultChangedPaths(result, manifest) {
    if (result.changed_paths === undefined) {
      if (manifest.changed_since !== undefined) refuse("merge.result_without_paths", "result.json lacks changed_paths");
      return null;
    }
    if (!Array.isArray(result.changed_paths) || !result.changed_paths.every((p) => typeof p === "string"))
      refuse("merge.result_paths_malformed", "malformed result.json (changed_paths must be an array of paths)");
    return result.changed_paths;
  }

  function resultAssumptionRows(result) {
    if (result.assumption_checks === undefined) return null;
    if (!Array.isArray(result.assumption_checks) || !result.assumption_checks.every((row) => row && typeof row.assumption === "string" && typeof row.cmd === "string"))
      refuse("merge.result_assumptions_malformed", "malformed result.json (assumption_checks rows need a string assumption and cmd)");
    return result.assumption_checks;
  }

  function mergeRuntimeProof(s, wave, result) {
    if (!s.runtime || result.errors?.length || result.conflicts?.length) return { claims: [], passing: false };
    const manifest = C.readJson(wave.merge_assigned.manifest_file, "merge manifest");
    const rows = Object.values(manifest.checks).flat().filter((row) => !s.repro_container?.on || !row.repro || row.ac);
    const deferred = new Set(wave.merge_assigned.deferred_merge_checks?.map((check) => check.ac));
    const completed = liveAcs(s).filter((ac) => !deferred.has(ac.ac) && !C.openTasks(s).some((task) => deliversAcs(task).includes(ac.ac)));
    const claims = C.withoutFinalManual(s, [
      ...Orb.runtimeClaims(liveAcs(s), [...rows, ...completed]),
      ...(s.manual_verification ?? []),
      ...C.uncheckedPlanSteps(s).filter((task) => task.status === "done" || task.status === "skipped").map((task) => task.id),
    ]);
    // A failure already present on the base still allows the runtime checks.
    const baseline = s.verification_baseline ?? (Array.isArray(result.baseline)
      ? { checks: result.baseline.map((row) => ({ ...row, sigs: row.sigs ?? [] })) } : null);
    const verified = (result.verification ?? []).every((row) => {
      if (C.checkOk(row)) return true;
      const delta = row.exit !== 0 ? C.verificationDelta(s, baseline, row) : null;
      return delta && !delta.refused && delta.new_sigs.length === 0;
    });
    const passing = verified && [...(result.merge_checks ?? []), ...(result.local_checks ?? []), ...(result.activated_verification ?? [])].every(C.checkOk);
    return { claims, passing };
  }

  // A claim whose container check failed on the merged head, as a failing merge row: with the host check that stands for the
  // claim (of the result, or of the AC), so its repair lane runs both; host is false when the claim has none.
  function containerMergeRows(s, result, failures) {
    const acs = liveAcs(s);
    const rows = [...(result.merge_checks ?? []), ...(result.local_checks ?? []), ...(result.verification ?? []).map((c) => ({ cmd: c.cmd })), ...(result.activated_verification ?? []).map((c) => ({ cmd: c.cmd })), ...acs.map((a) => ({ ac: a.ac, cmd: a.check?.cmd }))]
      .filter((row) => row.cmd && !row.repro);
    return failures.map((f) => {
      const row = rows.find((x) => x.ac === f.claim) ?? rows.find((x) => Orb.runtimeClaims(acs, [{ ac: x.ac, cmd: x.cmd }]).includes(f.claim));
      return {
        kind: "container", claim: f.claim, ac: row?.ac ?? (acs.some((a) => a.ac === f.claim) ? f.claim : null),
        cmd: row?.cmd ?? JSON.stringify(f.argv), host: Boolean(row), exit: f.exit_code, acceptance_valid: false, execution_status: "failed",
        acceptance_reason: `its container check (${f.service ?? "service"}: ${JSON.stringify(f.argv)}) failed on the merged head: ${f.reason}`, evidence_id: f.evidence_id,
      };
    });
  }

  function freezeLandedReferences(s, wave, r) {
    const landedLanes = [...(r.merged ?? []), ...(r.already ?? [])].map((m) => s.lanes.find((l) => l.id === m.lane || l.branch === m.branch)).filter(Boolean);
    const landed = new Set(landedLanes.map((l) => l.task_id));
    const landedTasks = s.tasks.filter((t) => landed.has(t.id));
    const laneLandedPaths = (lane) => {
      if (!lane.last_head_sha) return new Set();
      const lr = C.laneRepo(s, lane);
      const repo = C.repoPath(s, lr);
      const laneWave = (s.waves ?? []).find((w) => w.n === lane.wave) ?? wave;
      const from = C.effectiveDiffBase(repo, C.waveBase(s, laneWave, lr), lane.last_head_sha);
      const out = C.git(repo, ["diff", "--name-only", "--no-renames", "-z", from, lane.last_head_sha, "--"], { allowFail: true });
      return new Set((out ?? "").split("\0").filter(Boolean).map(canonicalRepoPath));
    };
    const isReferenceStep = (t, oracle) => t.source === "plan" && Number(t.plan_step) === oracle.step;
    const landedApprovedEdit = (t, frozenPaths) => {
      const base = C.waveBase(s, wave, C.taskRepo(s, t));
      const approved = (t.protected_edits ?? [])
        .filter((edit) => edit.base_sha === base && frozenPaths.has(canonicalRepoPath(edit.path)))
        .map((edit) => canonicalRepoPath(edit.path));
      if (!approved.length) return false;
      return landedLanes.filter((l) => l.task_id === t.id).some((lane) => {
        const changed = laneLandedPaths(lane);
        return approved.some((file) => changed.has(file));
      });
    };
    const notes = [];
    for (const oracle of s.reference_oracles ?? []) {
      const freeze = s.reference_freeze?.[oracle.ac];
      const frozenPaths = new Set((freeze?.files ?? []).map((f) => canonicalRepoPath(f.path)));
      const lands = freeze
        ? landedTasks.some((t) => landedApprovedEdit(t, frozenPaths))
        : landedTasks.some((t) => isReferenceStep(t, oracle));
      if (!lands) continue;
      const digests = r.reference_digests?.[oracle.ac];
      if (!digests?.digest) {
        notes.push(`reference oracle ${oracle.ac}: reference file missing at ${r.head_sha}`);
        continue;
      }
      (s.reference_freeze ??= {})[oracle.ac] = { files: digests.files, digest: digests.digest, wave: wave.n, head_sha: r.head_sha };
      H.pushEvent(s, `reference oracle ${oracle.ac} frozen at ${String(r.head_sha).slice(0, 12)} (wave ${wave.n})`);
    }
    for (const n of notes) H.pushEvent(s, n);
    return notes;
  }

  tools.record_wave_merge = {
    description:
      "Record the wave merge from wave-merge's result.json. The tracker runs configured runtime checks automatically. For a manual claim due at this merge, run_claim_check on the merged target before recording. Each conflict becomes a merge-conflict task (conflict_branch, deduped by branch; none when a done repair for that branch exists that did not land in this merge); each failing Verification/merge/local check becomes a verification task (deduped by command), except an AC check whose delivering task's branch did not land in this merge: that one joins deferred_merge_checks ({ac, cmd, waiting_on}) and is not counted as failing, unless the row runs a reproduction the merge must answer for (wave.merge_assigned.repro_rows): that one always counts as failing. In a run that judges reproductions in the container, a reproduction-only merge row is not run on the host (container_only): its merge receipt from the approved service alone decides it. Refuses an assignment that has no repro_rows snapshot (made by a tracker from before it was kept): run assign_wave_merge again. A Verification command that also failed on the run's base (baselined at the first merge, which then warns) is judged by failure-signature delta: no new failure line -> pre-existing (no task; the report shows the wave's checks as pass*); new lines -> the task lists only those (new_sigs on the check row). A lane whose content landed through a conflict lane becomes 'superseded'. Records remote observations and attributable, recoverable publication holds; unresolved holds require resolve_remote_hold before continuing. If runtime verification runs longer than wait_sec (default 900s, or 0 with async: true), returns {status:'running', pending:true, job_id, progress} so the caller can poll record_wave_merge without hitting MCP timeouts.",
    schema: {
      type: "object",
      required: ["run_id"],
      properties: {
        run_id: { type: "string" },
        async: { type: "boolean", description: "Return immediately with {status:'running', pending:true, job_id} if runtime verification is needed; poll by calling record_wave_merge again" },
        wait_sec: { type: "number", description: "Seconds to wait before returning a pending job status (default 900; 0 returns immediately)" },
      },
    },
    async run(params) {
      const pre = C.loadImpl(params.run_id);
      H.requireOpen(pre);
      const initialWave = C.needWave(pre);
      if (!initialWave.merge_assigned) refuse("record_wave_merge.not_assigned", "assign_wave_merge first");
      const jobKey = `${params.run_id}:wave-${initialWave.n}:${initialWave.merge_assigned.attempt_id ?? "0"}`;
      const existing = mergeRecordJobs.get(jobKey);
      const defaultWait = Number(process.env.REVIEW_TRACKER_RECORD_MERGE_WAIT_SEC ?? 900);
      const waitSec = params.async === true
        ? 0
        : (typeof params.wait_sec === "number" && Number.isFinite(params.wait_sec) && params.wait_sec >= 0 ? params.wait_sec : (Number.isFinite(defaultWait) && defaultWait >= 0 ? defaultWait : 900));

      const settleJob = async (job) => {
        await waitForMergeJob(job, waitSec);
        if (job.status === "done") {
          mergeRecordJobs.delete(jobKey);
          return job.result;
        }
        if (job.status === "error") {
          mergeRecordJobs.delete(jobKey);
          throw job.error;
        }
        return {
          status: "running",
          pending: true,
          job_id: job.job_id,
          run_id: params.run_id,
          wave: job.wave,
          started_at: job.started_at,
          elapsed_sec: Math.round((Date.now() - job.started_ms) / 1000),
          ...(job.progress ? { progress: job.progress } : {}),
          next: "call record_wave_merge again to poll until completion",
        };
      };

      if (existing) return settleJob(existing);
      if (initialWave.merge) refuse("record_wave_merge.already_recorded", `wave ${initialWave.n} merge is already recorded`);
      C.assignedReproRows(initialWave);
      const r = C.readJson(initialWave.merge_assigned.result_path, "wave-merge result");
      if (r.wave !== initialWave.n) refuse("record_wave_merge.stale_result", `stale result.json (wave ${r.wave}, expected ${initialWave.n})`);
      if (r.error) refuse("record_wave_merge.worker_failed", `wave-merge failed: ${r.error}`);
      if (C.multi(pre)) {
        const missing = C.repoIds(pre).filter((id) => !r.repos?.[id]?.head_sha);
        if (missing.length) refuse("record_wave_merge.head_missing", `wave-merge result has no head for repo(s) ${missing.join(", ")}`);
      }
      const changedPaths = resultChangedPaths(r, C.readJson(initialWave.merge_assigned.manifest_file, "merge manifest"));
      const assumptionRows = resultAssumptionRows(r);
      const mergeAssignmentProblem = (state, waveObj) => {
        const seen = new Set();
        const candidates = [];
        for (const id of waveObj.merge_assigned?.lanes ?? []) {
          const l = state.lanes.find((x) => x.id === id);
          if (l && !seen.has(l.id)) { seen.add(l.id); candidates.push({ l }); }
        }
        for (const m of r.merged ?? []) {
          const l = state.lanes.find((x) => x.branch === m.branch);
          if (l && !seen.has(l.id)) { seen.add(l.id); candidates.push({ l }); }
        }
        for (const a of r.already ?? []) {
          const l = state.lanes.find((x) => x.branch === a.branch);
          if (l && !l.merged && !state.tasks.some((t) => t.conflict_branch === a.branch) && !seen.has(l.id)) {
            seen.add(l.id);
            candidates.push({ l });
          }
        }
        for (const { l } of candidates) {
          if (l.status !== "done") return `wave merge assignment includes lane ${l.id} which is ${l.status}, not done — re-assign the wave merge`;
          const issue = C.divergentLaneIssue(state, l, { checkAttest: !l.accepted && Boolean(l.attest) });
          if (issue) return `cannot record wave merge with unverified or pre-upgrade divergent diff evidence: ${issue.reason}`;
        }
        return null;
      };
      // a branch a repair lane carried in retires its own lane: that lane may not be at work or waiting for an answer
      const refuseLiveRepaired = (state) => {
        for (const a of r.already ?? []) {
          const l = state.lanes.find((x) => x.branch === a.branch);
          if (!l || l.merged || !state.tasks.some((t) => t.conflict_branch === a.branch) || !["running", "checking", "attesting", "held"].includes(l.status)) continue;
          refuse("record_wave_merge.repaired_lane_live", `the merge found branch ${a.branch} already contained, but its lane ${l.id} is ${l.status}: ${l.status === "held" ? "answer_plan_hold" : "reset_lane"} it first, then record_wave_merge`,
            [l.status === "held" ? { tool: "answer_plan_hold", args: { run_id: state.run_id, lane_id: l.id } } : { tool: "reset_lane", args: { run_id: state.run_id, lane_id: l.id } }, { tool: "record_wave_merge", args: { run_id: state.run_id } }]);
        }
      };
      refuseLiveRepaired(pre);
      const preMergeProblem = mergeAssignmentProblem(pre, initialWave);
      if (preMergeProblem) refuse("record_wave_merge.assignment_broken", preMergeProblem, reassign(pre));

      const executeRecord = async (onProgress) => {
      const hostRows = [...(r.verification ?? []), ...(r.activated_verification ?? []), ...(Array.isArray(r.baseline) ? r.baseline : [])];
      const anyFailing = hostRows.some((c) => c.exit !== 0) || [...(r.verification ?? []), ...(r.activated_verification ?? []), ...(r.merge_checks ?? []), ...(r.local_checks ?? [])].some((c) => !C.checkOk(c));
      const hostSecrets = anyFailing ? await Orb.hostSecretModel(C.repoIds(pre).map((id) => C.repoPath(pre, id))) : null;
      const secretModel = observationOf && hostRows.some((c) => c.exit !== 0) ? hostSecrets : null;
      const shownDelta = (c, d) => d && secretModel ? { ...d, new_sigs: C.hostDisplayNew(c, d.new_sigs, secretModel) } : d;
      const shownRow = (c) => !secretModel || c.exit === 0 ? c : {
        ...c,
        ...(Array.isArray(c.sigs) && c.sigs.length ? { sigs: C.hostDisplayNew(c, c.sigs, secretModel) } : {}),
        ...(Array.isArray(c.failure_evidence?.sigs) && c.failure_evidence.sigs.length ? { failure_evidence: { ...c.failure_evidence, sigs: C.hostDisplayNew(c, c.failure_evidence.sigs, secretModel) } } : {}),
      };
      const heads = C.multi(pre) ? Object.fromEntries(C.repoIds(pre).map((id) => [id, r.repos[id].head_sha])) : null;
      const bases = C.multi(pre) ? Object.fromEntries(C.repoIds(pre).map((id) => [id, r.repos[id].base_sha])) : null;
      const expected = heads ?? r.head_sha;
      const { claims, passing: hostChecksPass } = mergeRuntimeProof(pre, initialWave, r);
      if (hostChecksPass && claims.length) await C.autoRuntimeClaims(pre, C.implRuntimeTarget(pre, null, expected), claims, onProgress);
      let reproProof = null;
      if (pre.repro_container?.on && (r.merge_checks ?? []).some((row) => C.namedRepros(row).length)) {
        const target = C.implRuntimeTarget(pre, null, expected);
        const attempt = { wave: initialWave.n, attempt_id: initialWave.merge_assigned.attempt_id };
        const runs = new Map();
        const branches = new Set([...(r.merged ?? []), ...(r.already ?? [])].map((entry) => entry.branch));
        const ids = new Set(r.merge_checks.flatMap(C.namedRepros).filter(({ lane }) => {
          const row = pre.lanes.find((entry) => entry.id === lane);
          return row && (branches.has(row.branch) || row.merged || row.status === "superseded");
        }).map((entry) => entry.id));
        for (const task of pre.tasks) {
          const reps = C.verifiedRepros(task).filter((rep) => ids.has(`${task.id}/${rep.id}`));
          for (const run of await C.runRepros(pre, task, target, reps, "merge", attempt, initialWave.merge_assigned.out_dir))
            runs.set(`${task.id}/${run.id}`, run);
        }
        reproProof = { target, attempt, runs };
      }
      const s = C.loadImpl(params.run_id);
      const wave = C.needWave(s);
      if (wave.n !== initialWave.n || wave.merge || wave.merge_assigned?.attempt_id !== initialWave.merge_assigned.attempt_id)
        refuse("record_wave_merge.merge_changed", "merge changed while recording; retry record_wave_merge");
      H.requireOpen(s);
      refuseLiveRepaired(s);
      const postMergeProblem = mergeAssignmentProblem(s, wave);
      if (postMergeProblem) refuse("record_wave_merge.assignment_broken_after_checks", postMergeProblem, reassign(s));
      const laneByBranch = (b) => s.lanes.find((l) => l.branch === b);
      for (const m of r.merged ?? []) {
        const l = laneByBranch(m.branch);
        if (l) {
          fire("lane_landing", l, "landed", { wave, r, write() { l.merged = true; } });
          l.merge_sha = m.sha;
        }
      }
      for (const a of r.already ?? []) {
        const l = laneByBranch(a.branch);
        if (!l || l.merged || l.status === "superseded") continue;
        if (s.tasks.some((t) => t.conflict_branch === a.branch)) {
          fire("lane", l, "landed_by_repair", { s, wave, r });
          l.superseded_by = "conflict lane";
        } else fire("lane_landing", l, "landed", { wave, r, write() { l.merged = true; } }); // already contained (e.g. an empty branch)
      }
      const referenceNotes = freezeLandedReferences(s, wave, r);
      // reproduction merge checks (assign_wave_merge): drop the rows of a lane that did not land, note how the others ended
      r.merge_checks = C.reproMergeResults(s, wave, r.merge_checks, reproProof, new Set(C.requiredReproRows(s, wave, r).map((x) => x.lane)));
      // a required reproduction answers only with a row that counts (one of a lane that did not land was dropped above)
      r.merge_checks.push(...C.missingReproChecks(s, wave, r, new Set(r.merge_checks.flatMap(C.namedRepros).map((x) => x.id))));
      const newTasks = [];
      const conflicts = [];
      for (const c of r.conflicts ?? []) {
        const l = laneByBranch(c.branch);
        const orig = l ? C.taskOf(s, l.task_id) : null;
        conflicts.push({ lane: c.lane, branch: c.branch, files: c.files ?? [], task_id: orig?.id ?? null, ...(c.repo ? { repo: c.repo } : {}) });
        if (s.tasks.some((t) => t.conflict_branch === c.branch && t.status !== "done")) continue;
        // a done repair for this branch that did not land in this merge (it conflicted or failed first) still
        // carries it: its own repair or retry lands both, so a second repair task would redo the same work
        if (s.tasks.some((t) => t.source === "merge-conflict" && t.conflict_branch === c.branch && t.status === "done" && unlanded(s, t))) continue;
        const conflictIntro = `Merging branch ${c.branch} (${orig?.id ?? "?"}) into the integration branch conflicted in: ${(c.files ?? []).join(", ") || "(unknown files)"}.\n\nOriginal task:\n`;
        const t = C.addTask(s, {
          title: `Resolve merge conflict from ${orig?.id ?? c.lane}: ${orig?.title ?? c.branch}`,
          plan_step: orig?.plan_step ?? null,
          step_text: `${conflictIntro}${orig?.step_text ?? ""}`,
          ac_refs: orig?.ac_refs ?? [],
          local_checks: orig?.local_checks ?? [],
          attest_only: orig?.attest_only ?? true,
          source: "merge-conflict",
          conflict_branch: c.branch,
          // its lane resolves the conflict in the repo the branch belongs to
          ...(C.multi(s) ? { repo: (l && C.laneRepo(s, l)) ?? c.repo ?? null } : {}),
        }, { from: orig, own: conflictIntro });
        C.note(t, wave.n, `merge conflict in wave ${wave.n}`);
        newTasks.push(t.id);
      }
      const mergeWarnings = [];
      if (Array.isArray(r.baseline) && !s.verification_baseline) {
        // a workspace run's baseline ran on every repo's base at once: the composite, and each repo's own sha
        // bound to the revision the baseline ran on (the run's base), which a retried first merge reports apart from
        // its integration head; a result from before baseline_sha existed ran it on base_sha
        const baselineBases = C.multi(s) ? Object.fromEntries(Object.entries(bases).map(([id, sha]) => [id, r.repos[id].baseline_sha ?? sha])) : null;
        s.verification_baseline = { sha: C.multi(s) ? headsSnapshot(baselineBases) : (r.baseline_sha ?? r.base_sha), ...(C.multi(s) ? { repos: baselineBases } : {}), checks: r.baseline.map((b) => { const row = typeof b.digest === "string" ? shownRow(b) : b; return C.internEnv(s, { ...row, sigs: row.sigs ?? [] }); }) };
        // the Verification commands first run here (create_impl_run runs nothing), so this is where a red base shows
        for (const b of s.verification_baseline.checks.filter((x) => x.exit !== 0)) {
          const w = `Verification \`${b.cmd}\` fails on the run's base (exit ${b.exit}): judged by delta from ${b.sigs.length} baseline failure line(s); only new failure lines make a fix task`;
          mergeWarnings.push(w);
          (s.warnings ??= []).push(w);
        }
      }
      // A failing Verification command is judged by signature delta against the baseline: failure lines that were
      // already failing there are the repo's pre-existing state, not this run's doing. No new line: pre-existing (a
      // warning, not a fix task). Some new lines: a fix task that names only those, so a suite red on base (119
      // signature lines in one run) no longer spawns an unfixable "make the whole suite pass" task. AC merge checks
      // and local checks never use the baseline (an AC is expected to fail before its step lands).
      const preexisting = [];
      const delta = (c) => shownDelta(c, C.verificationDelta(s, s.verification_baseline, c));
      const deltas = new Map();
      const checkRows = [
        ...(r.verification ?? []).flatMap((c) => {
          const d = c.exit !== 0 ? delta(c) : null;
          if (d && !d.refused && !d.new_sigs.length) {
            preexisting.push({ cmd: c.cmd, exit: c.exit, baseline_count: d.baseline_count });
            return [];
          }
          if (d) deltas.set(c.cmd, d);
          return [{ ...c, ac: null, kind: "verification", ...(d ? { new_sigs: d.new_sigs, baseline_count: d.baseline_count, ...(d.refused ? { delta_refused: d.refused } : {}), ...(d.dependency_changes ? { dependency_changes: d.dependency_changes } : {}) } : {}) }];
        }),
        ...(r.merge_checks ?? []).map((c) => ({ ...c, kind: "merge" })),
        ...(r.local_checks ?? []).map((c) => ({ ...c, kind: "local" })),
        ...(r.activated_verification ?? []).map((c) => ({ ...c, ac: null, kind: "verification" })),
      ];
      // An AC check that failed because a done task delivering it did not land in this merge (its branch conflicted,
      // failed to merge, or is held back) is deferred like one split off at assign time, not turned into a "Fix
      // failing check" task: the code it checks is not on the merged head yet. Verification and regression
      // checks never wait.
      const lateDeferred = [];
      // a row that runs a reproduction this merge must answer for is that reproduction's evidence: it fails the merge even
      // when the plan AC it is tagged onto waits on an unlanded task, or the merge would be credited without it
      const requiredRepros = new Set(C.requiredReproRows(s, wave, r).map((x) => `${x.task}/${x.id}`));
      // A workspace run whose merge left a branch out of some repo (a conflict or an error) is not the whole change: a
      // Verification command that newly fails may fail only for that. It waits for the repair, like an AC check whose
      // step has not landed, instead of becoming a fix task for something a lane is already doing.
      const partial = C.multi(s) ? C.uniq([...(r.conflicts ?? []), ...(r.errors ?? [])].map((x) => x.repo ?? C.laneRepo(s, laneByBranch(x.branch))).filter(Boolean)) : [];
      const notLanded = (c) => {
        if (c.kind === "verification" && partial.length) {
          const repairs = s.tasks.filter((t) => OPEN_TASK.has(t.status) && t.source === "merge-conflict" && partial.includes(C.taskRepo(s, t))).map((t) => t.id);
          const failed = (r.errors ?? []).map((e) => laneByBranch(e.branch)?.task_id).filter(Boolean);
          const waiting = C.uniq([...repairs, ...failed]);
          if (waiting.length) return waiting;
        }
        if (c.kind === "verification" || !c.ac || s.merge_checks.some((m) => m.regression_for && m.cmd === c.cmd)) return [];
        if (c.kind === "merge" && C.namedRepros(c).some((x) => requiredRepros.has(x.id))) return [];
        // who answers for the check: for an AC's merge check the done tasks that deliver the AC; for a local check
        // the task that holds it while that task is done; if that task was closed since the merge was assigned (or
        // the row names the closed task the check came from), the tasks that hold the check now, fix tasks aside
        const row = c.kind === "local" ? s.tasks.find((t) => t.id === (c.held_by ?? c.task_id)) : null;
        const ts =
          c.kind !== "local"
            ? s.tasks.filter((t) => t.status === "done" && deliversAcs(t).includes(c.ac))
            : row?.status === "done"
              ? [row]
              : row && C.isClosed(row)
                ? s.tasks.filter((t) => !C.isClosed(t) && t.source !== "verification" && (t.local_checks ?? []).some((x) => x.cmd === c.cmd))
                : [];
        return C.uniq(ts.flatMap((t) => unlanded(s, t)?.task_id ?? []));
      };
      const failing = checkRows.filter((c) => {
        // a local check generated from a baselined Verification command was judged by the runner (delta_ok)
        if (C.checkOk(c)) return false;
        const waiting = notLanded(c);
        if (!waiting.length) return true;
        if (!lateDeferred.some((d) => d.cmd === c.cmd && d.ac === c.ac)) lateDeferred.push({ ac: c.ac, cmd: c.cmd, waiting_on: waiting });
        return false;
      });
      // The claims of a merge whose host checks passed are judged as a lane's are: a container check that ran on the merged
      // head and failed is a failing merge check; a claim that is merely unproven refuses the record.
      const containerVerdict = failing.length === 0 && claims.length ? C.laneRuntimeVerdict(s, C.implRuntimeTarget(s, null, expected), claims) : { evidence: {} };
      const containerRows = containerMergeRows(s, r, containerVerdict.failures ?? []);
      failing.push(...containerRows);
      // A deterministic failure needs no second retry: when a retry reran the same head and every failing check failed
      // again with the same exit and the same recognised failure lines, a further rerun cannot change the outcome, so
      // the repair task opens now. A timeout or a log with no recognised failure line has no signature: it retries as before.
      const failureSignature = verificationFailureSignature(failing);
      const priorMerge = wave.verification_attempts?.at(-1)?.merge;
      const mergedHead = C.multi(s) ? headsSnapshot(heads) : r.head_sha;
      const deterministic = Boolean(failureSignature && priorMerge?.failure_signature === failureSignature && priorMerge.head_sha === mergedHead);
      if (deterministic) H.pushEvent(s, `wave ${wave.n} verification failed again on ${String(mergedHead).slice(0, 12)} with the same failure lines: repair task now, no further retry`);
      wave.verification_retry = s.review_contract_version !== 0 && r.check_contract_version === 1 && failing.length > 0 && !conflicts.length && !(r.errors ?? []).length && failedAttempts(wave) < 2 && !deterministic;
      const unownedFailures = failing.filter(({ kind, cmd }) => kind !== "container" && !s.tasks.some((t) =>
        t.source === "verification" && OPEN_TASK.has(t.status) && t.local_checks.some((check) => check.cmd === cmd)));
      for (const group of wave.verification_retry ? [] : groupVerificationFailures(unownedFailures, deltas, wave.merge_assigned.out_dir)) {
        const repairs = group.map(([cmd, rows]) => {
          const acs = [...new Set(rows.map((x) => x.ac).filter(Boolean))];
          const judged = deltas.get(cmd);
          const d = judged?.refused ? null : judged;
          const refusedDelta = judged?.refused;
          const text0 = d
            ? `The check \`${cmd}\` exits ${rows[0].exit}${rows[0].timed_out ? " (timed out)" : ""} on the merged integration branch (wave ${wave.n}). It already failed on the run's base, so only the failures that are new since then are this run's: fix these ${d.new_sigs.length} new failure line(s) and leave the ${d.baseline_count} baseline failure line(s) alone (they are ignored; the full log is ${rows[0].log ?? "not kept"}).\n\nNew failure lines:\n${C.sigList(d.new_sigs)}`
            : `The check \`${cmd}\` exits ${rows[0].exit}${rows[0].timed_out ? " (timed out)" : ""} on the merged integration branch (wave ${wave.n}).${rows[0].acceptance_reason ? ` It is not accepted: ${rows[0].acceptance_reason}.` : ""}${refusedDelta ? ` It also failed on the run's base, but its failures cannot be compared with the base's (${refusedDelta}).` : ""} Make it pass without breaking the other checks.\n\nLast output:\n${C.redactedLogTail(rows[0].log, hostSecrets)}`;
          const attr = rows.find((x) => x.attribution)?.attribution ?? null;
          const text = attr ? `${text0}\n\n${C.attributionLine(attr)}` : text0;
          return { acs, attr, text, check: { ac: acs[0] ?? null, cmd, ...(judged && s.verification.some((v) => v.cmd === cmd) ? { delta_of: s.verification.findIndex((v) => v.cmd === cmd) } : {}) } };
        });
        const acs = [...new Set(repairs.flatMap((repair) => repair.acs))];
        const { check, attr } = repairs[0];
        const t = C.addTask(s, {
          title: `Fix ${repairs.length === 1 ? "failing check" : `${repairs.length} checks with the same failure`}${acs.length ? ` (${acs.join(", ")})` : ""}: ${check.cmd.slice(0, 80)}`,
          plan_step: null,
          step_text: repairs.map((repair) => repair.text).join("\n\n"),
          ac_refs: acs,
          local_checks: repairs.map((repair) => repair.check),
          source: "verification",
          ...(C.multi(s) ? { repo: checkRepo(check.cmd) } : {}),
          ...(attr ? { attribution: attr } : {}),
        });
        C.note(t, wave.n, `check failed on the merged head in wave ${wave.n}`);
        newTasks.push(t.id);
      }
      for (const c of wave.verification_retry ? [] : containerRows) {
        if (s.tasks.some((t) => t.source === "verification" && OPEN_TASK.has(t.status) && t.container_claim === c.claim)) continue;
        const t = C.addTask(s, {
          title: `Fix failing container check (${c.claim}): ${c.cmd.slice(0, 80)}`,
          plan_step: null,
          step_text: `The merged integration branch (wave ${wave.n}) does not satisfy ${c.claim}: ${c.acceptance_reason}. The host checks passed there. Fix the code so the container check passes on the merged code; it runs again on this task's own head.`,
          ac_refs: c.ac ? [c.ac] : [],
          local_checks: c.host ? [{ ac: c.ac, cmd: c.cmd }] : [],
          attest_only: !c.host,
          container_claim: c.claim,
          source: "verification",
          ...(C.multi(s) ? { repo: c.host ? checkRepo(c.cmd) : null } : {}),
        });
        C.note(t, wave.n, `container check of ${c.claim} failed on the merged head in wave ${wave.n}`);
        newTasks.push(t.id);
      }
      C.observeRemoteRefs(s);
      const allPassed = failing.length === 0;
      const runtimeEvidence = containerVerdict.evidence ?? {};
      const merge = {
        ...(s.runtime ? { runtime_evidence: runtimeEvidence } : {}),
        check_contract_version: r.check_contract_version ?? 0,
        result_path: wave.merge_assigned.result_path,
        base_sha: C.multi(s) ? headsSnapshot(bases) : r.base_sha,
        head_sha: C.multi(s) ? headsSnapshot(heads) : r.head_sha,
        ...(C.multi(s) ? { bases, heads } : {}),
        ...(failureSignature ? { failure_signature: failureSignature } : {}),
        ...(deterministic ? { deterministic_failure: true } : {}),
        merged: (r.merged ?? []).map((m) => m.lane),
        already: (r.already ?? []).map((m) => m.lane),
        conflicts,
        errors: r.errors ?? [],
        verification: (r.verification ?? []).map((c) => C.internEnv(s, {
          ...shownRow(c),
          cmd: c.cmd,
          exit: c.exit,
          ...(preexisting.some((p) => p.cmd === c.cmd) ? { preexisting: true } : {}),
          ...(deltas.has(c.cmd) ? { new_sigs: deltas.get(c.cmd).new_sigs, baseline_count: deltas.get(c.cmd).baseline_count, ...(deltas.get(c.cmd).refused ? { delta_refused: deltas.get(c.cmd).refused } : {}) } : {}),
          // a workspace run: the repo the command ran in and, for a new failure, whose change brought it
          ...(C.multi(s) ? { repo: c.repo ?? checkRepo(c.cmd) } : {}),
          ...(c.attribution ? { attribution: { changed: c.attribution.changed, introduced_by: c.attribution.introduced_by, method: c.attribution.method, ...(c.attribution.reason ? { reason: c.attribution.reason } : {}) } } : {}),
        })),
        preexisting,
        merge_checks: (r.merge_checks ?? []).map((c) => C.internEnv(s, { ...c, ac: c.ac, cmd: c.cmd, exit: c.exit })),
        local_checks: (r.local_checks ?? []).map((c) => C.internEnv(s, { ...c, task_id: c.task_id, ac: c.ac, cmd: c.cmd, exit: c.exit, ...(c.delta_ok ? { delta_ok: true } : {}) })),
        activated_verification: (r.activated_verification ?? []).map((c) => C.internEnv(s, { ...shownRow(c), claim: c.claim, cmd: c.cmd, exit: c.exit, strategy: "absolute" })),
        ...(changedPaths ? { changed_paths: changedPaths } : {}),
        ...(assumptionRows ? { assumption_checks: assumptionRows.map((c) => C.internEnv(s, { ...c, assumption: c.assumption, cmd: c.cmd, exit: c.exit })) } : {}),
        deferred_verification: wave.merge_assigned.deferred_verification ?? [],
        ...(referenceNotes.length ? { notes: referenceNotes } : {}),
        ...(containerRows.length ? { container_failures: containerVerdict.failures } : {}),
        ...(s.proposal_gate ? { failed_approved_checks: failing.flatMap(({ kind, claim, host, ac, cmd }) => {
          if (kind === "container") return [{ claim, ac, cmd, ...(host ? {} : { container_only: true }) }];
          const verificationIndex = s.verification.findIndex((check) => check.cmd === cmd);
          const checks = [];
          if (verificationIndex !== -1)
            checks.push({ claim: Orb.commandClaim(cmd), ac: null, cmd, ...(deltas.has(cmd) ? { delta_of: verificationIndex } : {}) });
          if (s.acs.some((criterion) => criterion.ac === ac && criterion.check?.cmd === cmd))
            checks.push({ claim: ac, ac, cmd });
          return checks;
        }).filter((check, index, checks) => checks.findIndex((entry) =>
          entry.claim === check.claim && entry.cmd === check.cmd) === index) } : {}),
        all_checks_passed: allPassed,
        deferred_merge_checks: [...(wave.merge_assigned.deferred_merge_checks ?? []), ...lateDeferred],
        seq: wave.merge_assigned.seq ?? 0, // the changes this merge ran with (unverified())
        new_tasks: newTasks,
        ...C.finishedField(wave.merge_assigned.result_path),
        recorded_at: H.nowIso(),
      };
      fire("wave_merge", wave, "recorded", { s, r, assignment: initialWave.merge_assigned, write() { wave.merge = merge; } });
      if (C.multi(s)) s.integration_heads = heads;
      else s.integration_head = r.head_sha;
      H.pushEvent(s, `wave ${wave.n} merge recorded: ${wave.merge.merged.length} merged, ${conflicts.length} conflicts, ${failing.length} failing checks${C.openRemoteHolds(s).length ? "; remote evidence held" : ""}`);
      // a deferred check's files may be missing only because its delivering branch did not land: its repair must run
      const deferredAcs = new Set((wave.merge.deferred_merge_checks ?? []).map((d) => d.ac));
      C.pauseOnBinding(s, [...wave.merge.merge_checks, ...wave.merge.local_checks].filter((c) => !deferredAcs.has(c.ac)), `wave ${wave.n} merge`);
      H.saveRun(s);
      C.syncWorkspace(s);
      return {
        wave: wave.n,
        head_sha: wave.merge.head_sha,
        ...(C.multi(s) ? { heads } : {}),
        merged: wave.merge.merged,
        conflicts,
        errors: wave.merge.errors,
        failing: failing.map((c) => ({ kind: c.kind, ac: c.ac ?? null, cmd: c.cmd, exit: c.exit, ...(c.acceptance_reason ? { reason: c.acceptance_reason, execution_status: c.execution_status } : {}) })),
        preexisting,
        all_checks_passed: allPassed,
        ...(s.runtime ? { runtime_evidence: runtimeEvidence } : {}),
        deferred_merge_checks: wave.merge.deferred_merge_checks,
        new_tasks: newTasks,
        ...(mergeWarnings.length ? { warnings: mergeWarnings } : {}),
        ...(referenceNotes.length ? { notes: referenceNotes } : {}),
        remote_holds: C.openRemoteHolds(s),
        abort: Boolean(s.abort_reason),
        capture: s.capture_status ?? null,
        remote_incidents: s.remote_incidents ?? [],
        abort_reason: s.abort_reason ?? null,
        note: C.openRemoteHolds(s).length ? "resolve_remote_hold, then continue this build" : wave.verification_retry ? "retry_wave_verification next" : "open_wave_gate next",
      };
      };

      const job = {
        job_id: `merge-${initialWave.n}-${crypto.randomBytes(6).toString("hex")}`,
        run_id: params.run_id,
        wave: initialWave.n,
        started_at: H.nowIso(),
        started_ms: Date.now(),
        status: create("merge_job", "started"),
        progress: null,
        result: null,
        error: null,
        promise: null,
      };
      job.promise = executeRecord((progress) => { job.progress = progress; }).then(
        (res) => { fire("merge_job", job, "finished"); job.result = res; },
        (err) => { fire("merge_job", job, "failed"); job.error = err; },
      );
      mergeRecordJobs.set(jobKey, job);
      return settleJob(job);
    },
  };

  Object.assign(C, {
    activeMergeJob, mergeRuntimeProof,
  });
}
