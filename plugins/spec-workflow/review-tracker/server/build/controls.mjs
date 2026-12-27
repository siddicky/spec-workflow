// Changing a running build; tools: rerun_lane_checks, set_wave_cap, set_run_executor, reset_lane.
import fs from "node:fs";
import { advisorModelFor, resolveStageRoleDefaults } from "../model-config.mjs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { effortError } from "../prompts.mjs";
import * as ROUTER from "../router.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  ATTESTERS, EXECUTORS, LANE_ACTIVE, buildEffortFor, failureSignatureList, heldRefusal, infrastructureFailure,
  killRecs, readRec,
} from "./base.mjs";

export function installControls(C) {
  const { tools, H } = C;
  // ---------- switching a run's executor ----------

  // what create_impl_run fixed for the run's executor and attester, as set_run_executor records it (old -> new)
  const executorSettingsOf = (s) => ({
    executor: s.executor,
    executor_model: s.executor_model ?? null,
    executor_effort: s.executor_effort ?? null,
    executor_advisor_model: s.executor_advisor_model ?? null,
    ...(s.executor_high ? { executor_high: s.executor_high } : {}),
    attester: s.attester,
    attester_model: s.attester_model ?? null,
    attester_effort: s.attester_effort ?? null,
  });

  // record_lane_iteration with a rerun pending: the rerun's check rows replace the spoiled iteration's (the executor's
  // commit facts, setup, baselines and reproduction rows stay); the spoiled result is kept beside it. Saves the run.
  function foldChecksRerun(s, lane) {
    const rr = lane.checks_rerun;
    const rerunPath = path.join(rr.dir, "result.json");
    if (!fs.existsSync(rerunPath)) refuse("rerun.result_missing", `lane ${lane.id}: checks rerun ${rr.n} has no result yet (${rerunPath}): run its command (impl_status or rerun_lane_checks gave it), then record`);
    const re = C.readJson(rerunPath, `checks rerun ${rr.n} result`);
    if (re.error) refuse("rerun.failed", `lane ${lane.id}: checks rerun ${rr.n} failed in the runner: ${re.error}. Fix the cause and call rerun_lane_checks again, or record the spoiled iteration`);
    const resultPath = path.join(lane.out_dir, "result.json");
    const r = C.readJson(resultPath, `iteration ${lane.current_iter} result`);
    if (re.checks_only !== true || re.head_sha !== rr.head_sha || r.head_sha !== rr.head_sha || r.iter !== rr.iter || !Array.isArray(re.checks))
      refuse("rerun.result_mismatch", `lane ${lane.id}: checks rerun ${rr.n} does not match iteration ${rr.iter} on ${rr.head_sha}`);
    const spoiledPath = path.join(lane.out_dir, `result.spoiled-${rr.n}.json`);
    fs.copyFileSync(resultPath, spoiledPath);
    const reproRows = r.checks.filter((row) => row.repro);
    const checks = [...re.checks, ...reproRows];
    const record = { n: rr.n, reason: rr.reason, by: rr.by, at: rr.at, head_sha: rr.head_sha, spoiled: rr.spoiled, unclassified: rr.unclassified, spoiled_result: spoiledPath, rerun_result: rerunPath, ...(rr.superseded ? { superseded: rr.superseded } : {}) };
    const beforeRerun = C.firstCaptures([...C.foundCounterexamples(r.checks, r.counterexamples_before_rerun), ...(rr.counterexamples_found ?? [])]);
    const folded = {
      ...r, checks, all_passed: re.all_passed === true && reproRows.every((row) => C.checkOk(row) || row.blocked) && !C.counterexampleDrops(r).length, checks_rerun: record,
      ...(beforeRerun.length ? { counterexamples_before_rerun: beforeRerun } : {}),
    };
    H.atomicWrite(resultPath, JSON.stringify(folded, null, 2));
    delete lane.checks_rerun;
    (lane.checks_reruns ??= []).push(record);
    H.pushEvent(s, `lane ${lane.id} iteration ${rr.iter}: checks rerun ${rr.n} folded in (${re.all_passed ? "all checks passed" : "checks still failing"})`);
    H.saveRun(s);
  }

  // rerun_lane_checks' classifier: a failing check spoiled by infrastructure (a test database that died mid-run) prints
  // service-connection errors and nothing that reads as a code failure. The general infrastructureFailure test is left
  // as it is: widening it would excuse real failures everywhere a check is judged.
  const SERVICE_CONNECTION = /getaddrinfo\b[^\n]*failed|Name does not resolve|SQLSTATE\[HY000\] \[200[0-6]\]|server has gone away|Lost connection to (?:MySQL )?server|Connection refused|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|could not connect to server|connection to server at .* failed|Can't connect to (?:local )?MySQL server|the database system is (?:starting up|shutting down)|terminating connection due to administrator command|OOMKilled|Killed\s*$/im;
  const CODE_FAILURE = /Failed asserting|AssertionError|\bexpected\b.*\b(?:to (?:be|equal|have)|but (?:got|received))|There w(?:as|ere) \d+ failures?|\bFAILURES!|\b\w*(?:Exception|Error)\b:/i;
  function infraSpoiledRow(row) {
    if (row.execution_status === "infrastructure_failure") return { infra: true, why: row.acceptance_reason ?? "infrastructure failure" };
    if (row.timed_out) return { infra: false, why: "timed out (a timeout can be the code's own)" };
    if (!row.log) return { infra: false, why: "no log kept" };
    let text;
    try { text = fs.readFileSync(row.log, "utf8").replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""); } catch { return { infra: false, why: `log ${row.log} cannot be read` }; }
    if (infrastructureFailure && infrastructureFailure(text)) return { infra: true, why: "infrastructure failure in the output" };
    let sigs = [];
    try { sigs = failureSignatureList ? failureSignatureList(row.log).sigs : []; } catch {}
    const connection = sigs.filter((x) => SERVICE_CONNECTION.test(x));
    const code = sigs.filter((x) => CODE_FAILURE.test(x) && !SERVICE_CONNECTION.test(x));
    if (!connection.length) return { infra: false, why: "no service-connection error in its failure lines" };
    if (code.length) return { infra: false, why: `code failure line(s) besides the connection errors: ${code.slice(0, 3).join(" | ").slice(0, 300)}` };
    return { infra: true, why: `service-connection errors only (${connection[0].slice(0, 160)})` };
  }

  tools.rerun_lane_checks = {
    description:
      "Run a lane's plan checks again on the unchanged head its finished, not yet recorded iteration left, when those checks were spoiled by infrastructure (an OOM-killed test database, a service that went away mid-run), not by the code. Needs a reason. Refused: a lane whose iteration is not finished and unrecorded (status running with its result.json), a conflict lane, an iteration that made no new commit (that rule stays: rerunning checks cannot make an executor's empty iteration pass), a worktree whose HEAD moved from the result's head, an iteration with no failing check, a failing reproduction row, and a failing check whose log shows a code failure (a failure line that is not a service-connection error, or none at all) unless accept_unclassified: true, and a pending rerun that has not finished. A finished rerun that was spoiled again (the database died twice) can be replaced by calling this again: the new call judges that rerun's rows, and the record lists the superseded reruns, which is kept in the record and the lane history so reviewers see it. Returns the command: lane-iter --checks-only runs setup and the checks in the lane's worktree, with no executor, baseline or reproductions, into <out_dir>/rerun-<n>/. Then record_lane_iteration records the iteration with the rerun's check rows in place of the spoiled ones (the executor's commit facts and everything else kept; the spoiled result is kept as result.spoiled-<n>.json, and the history row carries checks_rerun {reason, by, spoiled, unclassified}). Each call is in the event log.",
    schema: {
      type: "object",
      required: ["run_id", "lane_id", "reason"],
      properties: {
        run_id: { type: "string" },
        lane_id: { type: "string" },
        reason: { type: "string", maxLength: 2000, description: "what spoiled the checks (kept in the event log and the lane history)" },
        by: { type: "string", maxLength: 200, description: "who asked for it (default: operator)" },
        accept_unclassified: { type: "boolean", description: "rerun even though a failing check's log is not recognised as infrastructure-only; recorded with the reason" },
      },
    },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s); C.noAbort(s); C.noPause(s);
      H.requireString(params.reason, "reason", { max: 2000 });
      if (params.by !== undefined) H.requireString(params.by, "by", { max: 200 });
      if (params.accept_unclassified !== undefined && typeof params.accept_unclassified !== "boolean") refuse("rerun_lane_checks.accept_not_boolean", "accept_unclassified must be a boolean");
      const lane = C.laneOf(s, params.lane_id);
      if (lane.conflict_branch) refuse("rerun_lane_checks.merge_lane", `lane ${lane.id} resolves a merge conflict: its checks are not rerun this way`);
      // a moved head makes the result unusable too: say which it is
      if (lane.status === "running" && C.resultExists(lane)) {
        let pre = null;
        try { pre = C.readJson(path.join(lane.out_dir, "result.json"), "result"); } catch {}
        const now = C.git(lane.worktree, ["rev-parse", "HEAD"], { allowFail: true });
        if (pre?.head_sha && now !== pre.head_sha) refuse("rerun_lane_checks.head_moved_before", `lane ${lane.id}: the worktree head ${now ?? "(unreadable)"} is not the iteration's head ${pre.head_sha}: the head moved`);
      }
      if (!C.laneFinishedUnrecorded(s, lane)) refuse("rerun_lane_checks.nothing_finished", `lane ${lane.id} is ${lane.status}${lane.status === "running" ? " with no usable result.json" : ""}: only a finished, unrecorded iteration's checks can be rerun (record_lane_iteration records a finished one)`);
      // a pending rerun that finished and was spoiled again (the database died twice) is replaced by a new one, judged on
      // the pending rerun's own rows; one still running (no result yet) is not
      const prior = lane.checks_rerun?.pending ? lane.checks_rerun : null;
      const priorPath = prior ? path.join(prior.dir, "result.json") : null;
      if (prior && !fs.existsSync(priorPath)) refuse("rerun_lane_checks.pending", `lane ${lane.id} already has rerun ${prior.n} pending with no result yet: run its command, then record_lane_iteration (or call this again once it has finished)`);
      const original = C.readJson(path.join(lane.out_dir, "result.json"), `iteration ${lane.current_iter} result`);
      let r = original;
      let supersededCounterexamples = [];
      if (prior) {
        const re = C.readJson(priorPath, `checks rerun ${prior.n} result`);
        if (re.error || !Array.isArray(re.checks)) refuse("rerun_lane_checks.previous_failed", `lane ${lane.id}: checks rerun ${prior.n} failed in the runner${re.error ? `: ${re.error}` : ""}; fix the cause and run its command again`);
        r = { ...original, checks: [...re.checks, ...original.checks.filter((row) => row.repro)] };
        supersededCounterexamples = C.foundCounterexamples(re.checks, prior.counterexamples_found);
      }
      const noCommit = C.executorRunFailure(r, lane);
      if (noCommit) refuse("rerun_lane_checks.no_commit", `lane ${lane.id}: ${noCommit.reason}; rerunning the checks cannot change that (record it, or reset_lane)`);
      const head = C.git(lane.worktree, ["rev-parse", "HEAD"], { allowFail: true });
      if (!head || head !== r.head_sha) refuse("rerun_lane_checks.head_moved", `lane ${lane.id}: the worktree head ${head ?? "(unreadable)"} is not the iteration's head ${r.head_sha}: the head moved`);
      const failing = (r.checks ?? []).filter((row) => !C.checkOk(row));
      if (!failing.length) refuse("rerun_lane_checks.nothing_failed", `lane ${lane.id}: no check failed in iteration ${r.iter}; record it`);
      const repros = failing.filter((row) => row.repro);
      if (repros.length) refuse("rerun_lane_checks.repro_failed", `lane ${lane.id}: failing reproduction row(s) ${repros.map((row) => row.repro).join(", ")} are not rerun by this tool`);
      const judged = failing.map((row) => ({ ac: row.ac ?? null, cmd: row.cmd, log: row.log ?? null, ...infraSpoiledRow(row) }));
      const unclassified = judged.filter((j) => !j.infra);
      if (unclassified.length && params.accept_unclassified !== true)
        refuse("rerun_lane_checks.unclassified", `lane ${lane.id}: ${unclassified.map((j) => `\`${String(j.cmd).slice(0, 80)}\`: ${j.why}`).join("; ")}. Not rerun: the failure may be the code's. Pass accept_unclassified: true to rerun anyway (recorded with the reason)`);
      const n = Math.max((lane.checks_reruns ?? []).length, prior?.n ?? 0) + 1;
      const superseded = prior ? [...(prior.superseded ?? []), { n: prior.n, dir: prior.dir, reason: prior.reason, at: prior.at }] : [];
      const dir = path.join(lane.out_dir, `rerun-${n}`);
      fs.mkdirSync(dir, { recursive: true });
      const drop = new Set(["--baseline", "--repros-file", "--place-file", "--out-dir"]);
      const base = lane.launch_spec?.args ?? [];
      if (!base.length) refuse("rerun_lane_checks.no_launch_args", `lane ${lane.id} has no recorded launch arguments to rerun from`);
      const args = [];
      for (let i = 0; i < base.length; i++) { if (drop.has(base[i])) { i++; continue; } args.push(base[i]); }
      args.push("--out-dir", dir, "--checks-only", "1", "--expect-head", head);
      const spec = { bin: "lane-iter.mjs", args, out: path.join(dir, "lane-iter.out"), err: path.join(dir, "lane-iter.err") };
      const entry = { n, pending: true, iter: r.iter, head_sha: head, dir, reason: params.reason, by: params.by ?? "operator", at: H.nowIso(),
        spoiled: judged.map(({ ac, cmd, log, why }) => ({ ac, cmd, log, why })), unclassified: unclassified.map(({ cmd, why }) => ({ cmd, why })), launch_spec: spec,
        ...(superseded.length ? { superseded } : {}),
        ...(supersededCounterexamples.length ? { counterexamples_found: supersededCounterexamples } : {}) };
      lane.checks_rerun = entry;
      H.pushEvent(s, `lane ${lane.id} checks rerun ${n} on ${head.slice(0, 12)} (iteration ${r.iter}) by ${entry.by}: ${params.reason}${unclassified.length ? ` [accepted unclassified: ${unclassified.map((j) => j.cmd).join(", ").slice(0, 200)}]` : ""}`);
      H.saveRun(s);
      return { lane_id: lane.id, rerun: n, head_sha: head, command: C.launchCommand(s, spec), out_dir: dir, spoiled: entry.spoiled, unclassified: entry.unclassified,
        note: "run the command (it runs setup and the checks only), then record_lane_iteration" };
    },
  };

  tools.set_wave_cap = {
    description:
      "Change an open run's wave_cap, the number of waves it may route before close_impl_run outcome=wave_cap (create_impl_run's resume does not change it). Raising it lets a run that reached its cap route again; lowering it is refused below the current wave. A reason is required. The gate run's cycle cap is raised with it when it would fall short (3 per wave, as at creation). Each change is kept in wave_cap_changes [{at, by, reason, from, to}] and the event log. Works on a paused run. The same value again changes nothing (changed: false).",
    schema: {
      type: "object",
      required: ["run_id", "wave_cap", "reason"],
      properties: {
        run_id: { type: "string" },
        wave_cap: { type: "integer", minimum: 1, maximum: 50, description: "the new cap: at least the current wave, at most 50" },
        reason: { type: "string", maxLength: 2000, description: "why (kept in wave_cap_changes and the event log)" },
        by: { type: "string", maxLength: 200, description: "who asked for it (default: operator)" },
      },
    },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      H.requireString(params.reason, "reason", { max: 2000 });
      if (params.by !== undefined) H.requireString(params.by, "by", { max: 200 });
      const to = params.wave_cap;
      if (!Number.isInteger(to) || to < 1 || to > 50) refuse("set_wave_cap.invalid", "wave_cap must be an integer from 1 through 50");
      if (to < s.wave) refuse("set_wave_cap.below_current", `wave_cap ${to} is below the current wave ${s.wave}: a cap can be lowered to ${s.wave} at most`);
      const from = s.wave_cap;
      if (to === from) return { run_id: s.run_id, wave_cap: from, wave: s.wave, changed: false };
      const change = { at: H.nowIso(), by: params.by ?? "operator", reason: params.reason, from, to };
      (s.wave_cap_changes ??= []).push(change);
      s.wave_cap = to;
      if (s.gate_run_id) {
        const gate = H.loadRun(s.gate_run_id);
        const need = s.review_contract_version === 0 ? to : to * 3;
        if (gate.cycle_cap < need) { gate.cycle_cap = need; H.saveRun(gate); }
      }
      H.pushEvent(s, `wave_cap ${from} -> ${to} by ${change.by}: ${params.reason}`);
      H.saveRun(s);
      return { run_id: s.run_id, wave_cap: to, wave: s.wave, changed: true, change };
    },
  };

  tools.set_run_executor = {
    description:
      "Change an open run's executor (and optionally its attester) for lanes created after this call, when the vendor the run was created with can no longer run (a quota, an outage) or the operator wants another. Works on a paused run (it hands out no work). A lane that already exists keeps its executor and the settings it was created with (lane.executor_pinned: model, effort, advisor, effort ceiling), so its history stays true; to move a task off an old lane, reset_lane it (a 'checking' or 'attesting' lane is retired as 'returned' with its branch kept) or let it reach the cap, and the task's next lane, from assign_lane_iteration or route_wave, continues from that branch on the new executor. repin_lanes: true instead moves every lane with nothing in flight ('interrupted', which reset_lane leaves a running lane in, or 'checking') to the run's executor in place, also with unchanged settings; lane.executor_repins keeps what it ran on before. Omitted settings are derived for the new vendor as create_impl_run derives them (executor_model: the operator's preset for that vendor, else the companion default; executor_effort: the build effort for that vendor; executor_advisor_model: claude's advisor for claude, else none), never carried over from another vendor; on the same executor they are kept. Refused, with nothing written: executor not one of claude|codex|agy, no companion for the executor or the attester, an attester of the same vendor as the new executor (pass attester), an effort the vendor does not take, a model id that is not one, and a saved routing menu with no tier list for the new vendor or one that the new settings break (the run keeps its menu, ceiling and policy; live routing and routing.cap_executor_effort then apply to the new executor). The same settings again change nothing (changed: false). Each change is kept in executor_changes [{at, by, reason, from, to, pinned_lanes, repinned_lanes?}] (impl_status, with the current settings in executor_settings; create_impl_run's summary; report.md) and the event log; impl_status.lanes[].executor and the report's Executors section show each lane's real executor. A resume of the run (create_impl_run) keeps the switched settings. The visual provider and the gate roster do not change.",
    schema: {
      type: "object",
      required: ["run_id", "executor", "reason"],
      properties: {
        run_id: { type: "string" },
        executor: { type: "string", enum: EXECUTORS, description: "the executor for lanes created from now on" },
        executor_model: { type: "string", description: "companion --model for the new executor (default: the operator's preset for that vendor, else the companion's own)" },
        executor_effort: { type: "string", description: "effort for the new executor (default: the build effort for that vendor in server/models.json or the operator's settings)" },
        executor_advisor_model: { type: ["string", "null"], description: "claude executor advisor model; null for none (default: claude's advisor model for claude, else none)" },
        executor_high_model: { type: ["string", "null"], description: "the model high-tier work runs on lanes created from now on (create_impl_run executor_high_model); null for none (default: kept when the executor and its model are unchanged, else none)" },
        executor_high_effort: { type: "string", description: "effort for executor_high_model (default high)" },
        attester: { type: "string", enum: ATTESTERS, description: "default: the run's attester; must be a different vendor from executor" },
        attester_model: { type: "string", description: "default: kept when the attester is unchanged, else the companion's own" },
        attester_effort: { type: "string", description: "default: kept when the attester is unchanged, else the build effort for that vendor" },
        reason: { type: "string", maxLength: 2000, description: "why (kept in executor_changes and the event log)" },
        by: { type: "string", maxLength: 200, description: "who asked for it (default: operator)" },
        repin_lanes: { type: "boolean", description: "also move every existing lane with nothing in flight ('interrupted' or 'checking', not visual) to the run's executor after this call: it drops its executor_pinned and its next iteration (an interrupted one re-dispatched in the same worktree) runs on the new executor; lane.executor_repins keeps what it ran on before. Works when the settings themselves do not change. A 'running' or 'attesting' lane is not moved" },
      },
    },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      H.requireString(params.reason, "reason", { max: 2000 });
      if (params.repin_lanes !== undefined && typeof params.repin_lanes !== "boolean") refuse("set_run_executor.repin_not_boolean", "repin_lanes must be true or false");
      if (params.by !== undefined) H.requireString(params.by, "by", { max: 200 });
      const executor = params.executor;
      if (!EXECUTORS.includes(executor)) refuse("set_run_executor.executor_unknown", `executor must be one of ${EXECUTORS.join("|")}`);
      const sameExecutor = executor === s.executor;
      const roles = resolveStageRoleDefaults();
      const executorModel = C.modelParam(params.executor_model, "executor_model") ?? (sameExecutor
        ? (s.executor_model ?? null)
        : (roles.ralph.executor?.explicit_model && executor === roles.ralph.executor.provider ? roles.ralph.executor.model : null));
      const executorEffort = params.executor_effort !== undefined ? params.executor_effort : (sameExecutor ? (s.executor_effort ?? null) : (buildEffortFor(executor) ?? null));
      if (executorEffort !== null && effortError(executor, executorEffort)) refuse("set_run_executor.executor_effort_invalid", `executor_effort: ${effortError(executor, executorEffort)}`);
      let advisor;
      if (params.executor_advisor_model !== undefined) {
        advisor = params.executor_advisor_model === null ? null : C.modelParam(params.executor_advisor_model, "executor_advisor_model");
        if (advisor !== null && executor !== "claude") refuse("set_run_executor.advisor_not_supported", "executor_advisor_model applies only to a claude executor");
      } else {
        advisor = sameExecutor ? (s.executor_advisor_model ?? null) : (executor === "claude" ? advisorModelFor("claude") : null);
      }
      const attester = params.attester ?? s.attester;
      if (!ATTESTERS.includes(attester)) refuse("set_run_executor.attester_unknown", `attester must be one of ${ATTESTERS.join("|")}`);
      if (H.laneBase(attester) === H.laneBase(executor))
        refuse("set_run_executor.same_vendor", `attester ${attester} is the same vendor as executor ${executor}: a different vendor must attest (pass attester)`);
      const sameAttester = attester === s.attester;
      const attesterModel = C.modelParam(params.attester_model, "attester_model") ?? (sameAttester ? (s.attester_model ?? null) : null);
      const attesterEffort = params.attester_effort !== undefined ? params.attester_effort : (sameAttester ? (s.attester_effort ?? null) : (buildEffortFor(attester) ?? null));
      if (attesterEffort !== null && effortError(attester, attesterEffort)) refuse("set_run_executor.attester_effort_invalid", `attester_effort: ${effortError(attester, attesterEffort)}`);
      if (!H.resolveCompanion(executor) && !process.env.SPEC_RALPH_EXECUTOR_CMD)
        refuse("set_run_executor.no_executor_companion", `no ${executor} companion found (REVIEW_TRACKER_COMPANION_ROOT) and SPEC_RALPH_EXECUTOR_CMD is unset`);
      if (!H.resolveCompanion(H.laneBase(attester))) refuse("set_run_executor.no_attester_companion", `no ${attester} companion found (REVIEW_TRACKER_COMPANION_ROOT)`);
      // the saved menu must still serve the run: a tier list for every vendor it can reach, efforts the bound models take
      if (s.routing?.menu) {
        const bindings = [
          ...(executorModel ? [{ vendor: executor, model: executorModel }] : []),
          ...(attesterModel ? [{ vendor: attester, model: attesterModel }] : []),
          ...(s.visual_provider && s.visual_model ? [{ vendor: s.visual_provider, model: s.visual_model }] : []),
        ];
        const v = ROUTER.isLegacyMenu(s.routing.menu)
          ? ROUTER.validateLegacyMenu(s.routing.menu, { effortError, vendors: [attester], executor, ceiling: s.routing.ceiling ?? null })
          : ROUTER.validateMenu(s.routing.menu, { effortError, vendors: [executor, attester, s.visual_provider].filter(Boolean), ceiling: s.routing.ceiling ?? null, modelBindings: bindings });
        if (!v.ok) refuse("set_run_executor.menu_misfit", `the run's saved routing menu does not fit the new settings: ${v.error}`);
      }
      const executorHigh = C.executorHighOf(params, executor, sameExecutor && executorModel === (s.executor_model ?? null) ? (s.executor_high ?? null) : null);
      const to = { executor, executor_model: executorModel, executor_effort: executorEffort, executor_advisor_model: advisor, ...(executorHigh ? { executor_high: executorHigh } : {}), attester, attester_model: attesterModel, attester_effort: attesterEffort };
      // the effort cap must accept the new executor's settings, so a later assignment cannot be refused for them
      if (s.routing?.cap_executor_effort && executorEffort) {
        const fixed = C.executorFixedSettings({ ...s, ...to }, executor);
        try {
          ROUTER.capExecutorEffort({ ...fixed, vendor: executor }, executorEffort);
        } catch (err) {
          refuse("set_run_executor.effort_invalid", `executor_effort: ${err.message}`);
        }
      }
      const from = executorSettingsOf(s);
      const laneTarget = (l) => (l.reference_oracle ? { executor: s.attester, executor_model: s.attester_model ?? null } : { executor });
      const activeOld = (lanes) => lanes.filter((l) => LANE_ACTIVE.has(l.status) && l.executor !== laneTarget(l).executor && !l.visual)
        .map((l) => ({ lane_id: l.id, task_id: l.task_id, status: l.status, executor: l.executor }));
      // repin_lanes: a lane with nothing in flight ('interrupted': reset_lane stopped it; 'checking': between iterations)
      // that is on another executor, or pinned to older settings, moves to the run's executor; a reference lane moves to
      // the run's attester and its model instead. What it ran on is kept in lane.executor_repins, so its earlier
      // iterations stay attributed to the executor that ran them.
      const REPINNABLE = new Set(["interrupted", "checking"]);
      const repin = (at) => {
        if (params.repin_lanes !== true) return [];
        const moved = [];
        for (const l of s.lanes) {
          if (l.visual || !REPINNABLE.has(l.status)) continue;
          const target = laneTarget(l);
          if (l.reference_oracle) {
            if (l.executor === target.executor && (l.executor_model ?? null) === target.executor_model) continue;
          } else if (l.executor === executor && !l.executor_pinned) continue;
          const was = l.reference_oracle
            ? { executor: l.executor, executor_model: l.executor_model ?? null }
            : l.executor_pinned && l.executor === l.executor_pinned.executor
              ? { executor: l.executor, executor_model: l.executor_pinned.executor_model ?? null, executor_effort: l.executor_pinned.executor_effort ?? null, executor_advisor_model: l.executor_pinned.executor_advisor_model ?? null }
              : { executor: l.executor };
          // kept on the lane, not as a history row: record_lane_iteration reads the previous row (empty_diff) and the
          // attest records amend the last one
          (l.executor_repins ??= []).push({ at, from: was, to: target.executor, after_iterations: l.iterations ?? 0, status: l.status });
          Object.assign(l, target);
          delete l.executor_pinned;
          moved.push({ lane_id: l.id, task_id: l.task_id, status: l.status, from: was });
        }
        return moved;
      };
      const show = (x) => `${x.executor}${x.executor_model ? `:${x.executor_model}` : ""}${x.executor_effort ? `@${x.executor_effort}` : ""}${x.executor_high ? `, high tier ${x.executor_high.model}@${x.executor_high.effort}` : ""} (attester ${x.attester}${x.attester_model ? `:${x.attester_model}` : ""}${x.attester_effort ? `@${x.attester_effort}` : ""})`;
      if (isDeepStrictEqual(from, to)) {
        const at = H.nowIso();
        const repinned = repin(at);
        if (repinned.length) {
          const change = { at, by: params.by?.trim() || "operator", reason: params.reason.trim(), from, to, pinned_lanes: [], repinned_lanes: repinned.map((l) => l.lane_id) };
          (s.executor_changes ??= []).push(change);
          H.pushEvent(s, `lanes moved to the run's executor ${show(to)} by ${change.by}: ${change.repinned_lanes.join(", ")}: ${change.reason}`);
          H.saveRun(s);
        }
        return { run_id: s.run_id, changed: false, settings: to, ...(params.repin_lanes === true ? { repinned_lanes: repinned } : {}), old_executor_lanes: activeOld(s.lanes), executor_changes: s.executor_changes ?? [] };
      }
      const at = H.nowIso();
      const executorMoved = ["executor", "executor_model", "executor_effort", "executor_advisor_model", "executor_high"].some((k) => !isDeepStrictEqual(from[k], to[k]));
      const pinned = [];
      if (executorMoved) {
        for (const l of s.lanes) {
          if (l.visual || l.reference_oracle || l.executor_pinned || l.executor !== from.executor) continue;
          l.executor_pinned = { executor: from.executor, executor_model: from.executor_model, executor_effort: from.executor_effort, executor_advisor_model: from.executor_advisor_model, ...(from.executor_high ? { executor_high: from.executor_high } : {}), at };
          pinned.push(l.id);
        }
      }
      Object.assign(s, to);
      if (!to.executor_high) delete s.executor_high;
      const repinned = repin(at);
      const kept = pinned.filter((id) => !repinned.some((l) => l.lane_id === id));
      const change = { at, by: params.by?.trim() || "operator", reason: params.reason.trim(), from, to, pinned_lanes: kept, ...(repinned.length ? { repinned_lanes: repinned.map((l) => l.lane_id) } : {}) };
      (s.executor_changes ??= []).push(change);
      H.pushEvent(s, `executor changed by ${change.by}: ${show(from)} -> ${show(to)}; ${kept.length} existing lane(s) keep their settings${repinned.length ? `, ${repinned.length} moved to the new executor (${change.repinned_lanes.join(", ")})` : ""}: ${change.reason}`);
      H.saveRun(s);
      const old = activeOld(s.lanes);
      const stopped = old.filter((l) => REPINNABLE.has(l.status));
      return {
        run_id: s.run_id,
        changed: true,
        change,
        ...(params.repin_lanes === true ? { repinned_lanes: repinned } : {}),
        old_executor_lanes: old,
        note: old.length
          ? `new lanes use ${executor}; ${old.map((l) => `${l.lane_id} (${l.task_id}, ${l.status})`).join(", ")} still run on their old executor: ${stopped.length ? `set_run_executor again with repin_lanes: true moves ${stopped.map((l) => l.lane_id).join(", ")} (nothing in flight) to ${executor} in place; or ` : ""}reset_lane a 'checking' or 'attesting' one, then assign_lane_iteration its task for a new lane on ${executor} that continues from the lane's branch`
          : `new lanes use ${executor}`,
        ...(s.pause ? { paused: s.pause, unpause: `unpause_impl_run ${JSON.stringify({ run_id: s.run_id })} when ready` } : {}),
      };
    },
  };

  tools.reset_lane = {
    description:
      "Interrupt a lane: TERM, wait 5s, then KILL the lane-iter group and the executor's detached child group (each only after its recorded start time matches), then mark the lane 'interrupted'. Re-dispatch with assign_lane_iteration reuses the worktree and does not count the interrupted iteration. Refuses when the iteration already finished (record it instead), unless its result only says the runner failed (record_lane_iteration refuses that one: reset, then assign again). A lane with no iteration in flight, between iterations ('checking') or awaiting attestation ('attesting'), has no runner to interrupt: it is retired as 'returned' and its task goes back to routing with the lane's branch kept (resolve_task it, or assign_lane_iteration / route_wave it again: the new lane continues from that branch); an attestation still running for it is ignored. Also accepts an unmerged 'done' lane blocked by stale or invalid divergent merge-base diff evidence (retiring it to 'returned', clearing any pending unrecorded wave merge assignment, and restoring any reproductions retired by a revoked operator acceptance).",
    schema: { type: "object", required: ["run_id", "lane_id"], properties: { run_id: { type: "string" }, lane_id: { type: "string" } } },
    async run(params) {
      const s0 = C.loadImpl(params.run_id);
      H.requireOpen(s0);
      const l0 = C.laneOf(s0, params.lane_id);
      if (l0.status === "held") refuse("reset_lane.lane_held", heldRefusal(l0));
      const doneStaleIssue = l0.status === "done" && !l0.merged
        ? C.divergentLaneIssue(s0, l0, { checkAttest: !l0.accepted && Boolean(l0.attest) })
        : null;
      if (l0.status === "checking" || l0.status === "attesting" || doneStaleIssue) {
        // nothing is running for this lane (an attester, if any, is the skill's own task and its result is no
        // longer accepted): hand the task back to routing, as at the iteration cap, so it can be resolved or re-run
        const task = C.taskOf(s0, l0.task_id);
        const was = l0.status;
        const attestIssue = was === "attesting" ? C.divergentLaneIssue(s0, l0) : null;
        const resetIssue = doneStaleIssue ?? attestIssue;
        fire("lane", l0, doneStaleIssue ? "unlanded" : "reset_idle", { issue: doneStaleIssue });
        l0.retired_by = resetIssue?.kind === "ancestry"
          ? "reset_lane (ancestry)"
          : (resetIssue?.kind === "stale_facts" || resetIssue?.kind === "stale_attest")
            ? "reset_lane (stale_facts)"
            : `reset_lane (${was})`;
        if (doneStaleIssue && l0.accepted) {
          delete l0.accepted;
          delete l0.accepted_head;
        }
        l0.history.push({ ts: H.nowIso(), retired: `reset_lane while ${was}${doneStaleIssue ? ` (${doneStaleIssue.kind})` : ""}` });
        if (!doneStaleIssue || (task.status === "done" && (!task.resolution || task.resolution.kind === "accepted"))) {
          const acceptedAt = task.resolution?.kind === "accepted" && task.resolution.lane === l0.id ? task.resolution.at : null;
          if (acceptedAt) {
            for (const rep of task.repros ?? []) {
              if (rep.status === "retired" && rep.retirement?.decision_ref === "resolve_task accepted" && rep.retirement.at === acceptedAt && rep.retirement.prior_status) {
                fire("repro", rep, "reinstated", { to: rep.retirement.prior_status });
                delete rep.retirement;
              }
            }
            if (Array.isArray(task.repro_notes)) {
              task.repro_notes = task.repro_notes.filter((n) => n.filed_at !== acceptedAt || !n.from_repro);
            }
          }
          fire("task", task, doneStaleIssue ? "unlanded" : "reset", { issue: doneStaleIssue });
          task.last_branch = l0.branch;
          if (task.resolution?.kind === "accepted") delete task.resolution;
        }
        // If resetting an unmerged done lane invalidated a pending unrecorded wave merge assignment, clear it so the
        // wave cannot record a stale manifest that still includes this returned lane.
        const cw = C.curWave(s0);
        if (doneStaleIssue && cw && !cw.merge && cw.merge_assigned) {
          fire("wave_merge", cw, "unassigned", { issue: doneStaleIssue, write() { delete cw.merge_assigned; } });
        }
        C.note(task, s0.wave, `lane ${l0.id} reset while ${was}: returned to routing`);
        H.pushEvent(s0, `lane ${l0.id} reset while ${was}: lane and task ${task.id} returned to routing`);
        H.saveRun(s0);
        return { lane_id: l0.id, status: "returned", task_id: task.id, task_status: task.status, killed: 0, note: `no iteration was in flight: ${task.id} is back in routing with the lane's branch kept — resolve_task it, or assign_lane_iteration / route_wave it again (the new lane continues from ${l0.branch})` };
      }
      if (l0.status !== "running" && l0.status !== "interrupted") refuse("reset_lane.not_resettable", `lane ${l0.id} is ${l0.status}; only a running, interrupted, checking or attesting lane is reset`);
      // a result that only says the runner failed is not a finished iteration: record_lane_iteration refuses it, so
      // resetting must be possible (the lane would otherwise be stuck between the two refusals)
      if (C.resultExists(l0) && !C.resultUnusable(s0, l0)) refuse("reset_lane.result_waiting", `lane ${l0.id} iteration ${l0.current_iter} already finished — record_lane_iteration instead`);
      const killed = await killRecs([readRec(l0.pid_file), readRec(l0.child_pid_file)].filter(Boolean));
      const s = C.loadImpl(params.run_id); // reload: state may have moved during the wait
      const lane = C.laneOf(s, params.lane_id);
      const moved = s.status !== "open" ? `run ${s.run_id} was closed (${s.outcome})`
        : lane.status !== l0.status || lane.current_iter !== l0.current_iter || lane.attempt_id !== l0.attempt_id ? `the lane moved on: it is ${lane.status} now (iteration ${lane.current_iter})` : null;
      if (moved) refuse("reset_lane.lane_moved", `lane ${lane.id} was not reset: while its workers were being stopped, ${moved}. Nothing was changed; follow impl_status, or reset_lane again if it is still wanted`, [{ tool: "impl_status", args: { run_id: s.run_id } }]);
      if (C.resultExists(lane) && !C.resultUnusable(s, lane)) refuse("reset_lane.result_landed", `lane ${lane.id} iteration ${lane.current_iter} finished while its workers were being stopped — record_lane_iteration instead`, [{ tool: "record_lane_iteration", args: { run_id: s.run_id, lane_id: lane.id } }]);
      fire("lane", lane, "reset", { usable: C.resultExists(lane) && !C.resultUnusable(s, lane) });
      for (const f of [lane.pid_file, lane.child_pid_file]) {
        try {
          fs.rmSync(f);
        } catch {}
      }
      H.pushEvent(s, `lane ${lane.id} reset (iteration ${lane.current_iter}, ${killed} process group(s) killed)`);
      H.saveRun(s);
      return { lane_id: lane.id, status: "interrupted", killed, note: "assign_lane_iteration re-dispatches the same iteration in the same worktree" };
    },
  };

  Object.assign(C, {
    executorSettingsOf, foldChecksRerun, SERVICE_CONNECTION,
  });
}
