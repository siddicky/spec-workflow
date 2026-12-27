// Approvals and finding decisions; tools: approve_contract_change, replace_finding_check, record_build_known_issue.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as GM from "../gate-model.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import { findingCheckReplacementMatches, findingOwner, knownIssuePresent, withRepo } from "./base.mjs";

export function installApprovals(C) {
  const { tools, H } = C;
  tools.approve_contract_change = {
    description:
      "Record the operator's approval of a held contract change (pending_approval or needs_justification). Refused under auto: true (operator only, never under --auto), for a change that is not held, for a missing or empty reason or decision_ref, or for a closed run. Marks that one change approved with reason, decision_ref and timestamp, applies it to the stored contract snapshot and obligations, and returns the full contract_changes list. Other held changes stay held.",
    schema: {
      type: "object",
      required: ["run_id", "change_id", "reason", "decision_ref"],
      properties: {
        run_id: { type: "string" },
        change_id: { type: "string" },
        reason: { type: "string", description: "the operator's reason or justification" },
        decision_ref: { type: "string", description: "where the operator approved the change" },
        auto: { type: "boolean", description: "refused when true: a contract change is approved by the operator, never under --auto" },
      },
    },
    run(params) {
      if (params.auto === true) refuse("approve_contract_change.auto", "a contract change is approved by the operator, never under --auto");
      H.requireString(params.change_id, "change_id", { max: 100 });
      H.requireString(params.reason, "reason", { max: 2000 });
      H.requireString(params.decision_ref, "decision_ref", { max: 500 });
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      const change = (s.contract_changes ?? []).find((c) => c.id === params.change_id);
      if (!change) refuse("approve_contract_change.unknown", `unknown contract change ${params.change_id}`);
      if (change.status !== "held") refuse("approve_contract_change.not_held", `contract change ${change.id} is ${change.status}, not held`);
      const at = H.nowIso();
      fire("contract_change", change, "approved");
      change.reason = params.reason.trim();
      change.decision_ref = params.decision_ref.trim();
      change.at = at;
      C.applyContractChange(s, change);
      H.pushEvent(s, `contract change ${change.id} (${change.kind} ${C.contractChangeTarget(change)}) approved by the operator (${change.decision_ref})`);
      H.saveRun(s);
      return {
        run_id: s.run_id,
        change_id: change.id,
        change: { ...change },
        contract: s.contract ? { spec_path: s.contract.spec_path, sha256: s.contract.sha256 } : null,
        contract_changes: (s.contract_changes ?? []).map((c) => ({ ...c })),
      };
    },
  };

  function writeHeldClose(s, lane, task, hold) {
    const pending = hold.pending_close;
    if (!pending) return null;
    const historyAt = lane.history.findLastIndex((h) => h.plan_hold && h.snapshot === hold.head);
    const filer = C.convergedNoteFiler(lane, task, H.nowIso());
    const repros = (ids) => (ids ?? []).map((id) => (task.repros ?? []).find((rep) => rep.id === id)).filter(Boolean);
    if (pending.kind === "unconfirmed_partial") return C.closeOnUnconfirmed(s, lane, task, historyAt, repros(pending.current), repros(pending.carried), filer);
    const accepted = [...pending.filed, ...repros(pending.carried).map(filer.fileRepro)];
    lane.attest.accepted_on_notes = accepted;
    if (historyAt >= 0) lane.history[historyAt].accepted_on_notes = accepted;
    return accepted;
  }

  // replace_finding_check's second accepted shape: the new procedure shows the defect on the original base (the run's
  // base, or the base of the wave the task's lane was routed in) and the fix on the current merged head or on the task's
  // own lane head. A broken finding check blocks its own fix from merging (AC-14 F-018), a done task's check may have
  // no receipt on the source it was adopted on (F-030), and an obsolete finding check that fails a recorded wave merge
  // before the wave gate opens can be replaced on the merged head so retry_wave_verification runs the new check.
  function baseReplacementProblem(s, task, baseline, fixed, mergedSource, { currentMergedSource = null, mergedRefusal = null } = {}) {
    if (!baseline || !fixed)
      return `both receipts must exist (in the gate run or this build run); take the baseline receipt via start_deployment with run_id ${s.run_id}, task_id ${task.id} and base_sha, and the fixed receipt on the current merged head or ${task.id}'s lane head`;
    if (baseline.outcome !== "verified") return `${baseline.evidence_id} is ${baseline.outcome}: the baseline receipt must be verified (its expected line shows the defect)`;
    if (fixed.outcome !== "verified") return `${fixed.evidence_id} is ${fixed.outcome}: the fixed receipt must be verified (the new check passes there)`;
    if (baseline.claim !== fixed.claim || baseline.service !== fixed.service || !isDeepStrictEqual(baseline.argv, fixed.argv))
      return "the two receipts must run the same procedure (claim, service and argv)";
    if (baseline.expected === fixed.expected) return "the two receipts must observe different lines (defect vs fixed)";
    if (baseline.environment_sha256 !== fixed.environment_sha256) return "the two receipts ran in different environments";
    const lanes = s.lanes.filter((l) => l.task_id === task.id);
    const bases = (id) => C.allowedTaskBases(s, task, id);
    const heads = baseline.source?.heads ?? {};
    const onBase = C.repoIds(s).every((id) => bases(id).includes(heads[C.multi(s) ? C.repoOf(s, id).rel : "."]));
    if (!onBase)
      return `${baseline.evidence_id} was not taken on the original base (${C.repoIds(s).map((id) => `${C.repoTag(s, id)}${bases(id).map((b) => b.slice(0, 12)).join(" or ")}`).join(", ")}); deploy one with start_deployment (run_id ${s.run_id}, task_id ${task.id}, base_sha) and run_claim_check there`;
    if (mergedSource && isDeepStrictEqual(fixed.source, mergedSource)) return null;
    // the task's latest lane only: an older lane's head is not the fix that would land
    const lane = lanes.at(-1);
    if (lane && String(fixed.target ?? "").startsWith(`lane:${lane.id}:`) && fixed.source?.heads?.[C.multi(s) ? C.repoOf(s, C.laneRepo(s, lane)).rel : "."] === lane.last_head_sha) return null;
    if (!mergedSource && currentMergedSource && isDeepStrictEqual(fixed.source, currentMergedSource) && mergedRefusal) return mergedRefusal;
    return `${fixed.evidence_id} was taken neither on the current merged head nor on the last head of ${task.id}'s latest lane${lane ? ` ${lane.id}` : ""} (take fixed_receipt via start_deployment with run_id ${s.run_id}${lane ? `, or with lane_id ${lane.id}` : ""})`;
  }

  tools.replace_finding_check = {
    description: "Replace an adopted finding check using two receipts for the same procedure. Either: a verified baseline on the original defective (adoption) source and a receipt on the current merged source with a different observation. Or: a verified baseline on the original base (the run's base, or the base of the wave the task's lane ran in — deployable via start_deployment with base_sha and task_id) that shows the defect, and a verified receipt that passes on the current merged head (once the wave gate settles, or after a recorded failed merge whose gate has not opened when this finding's own check failed in that merge — followed by retry_wave_verification) or on the last head of this task's own lane; that shape needs no receipt on the adoption source (a done task's check), and with a lane receipt it is allowed mid-wave while the lane is not running its executor or attesting (a broken check that blocks its own fix). Receipts are looked up in the gate run, then this build run.",
    schema: {
      type: "object",
      required: [...Object.keys(C.decisionFields), "finding_id", "baseline_receipt", "fixed_receipt"],
      properties: { ...C.decisionFields, finding_id: { type: "string" }, baseline_receipt: { type: "string" }, fixed_receipt: { type: "string" } },
    },
    run(params) {
      // mid-wave: allowed while no lane of the task runs its executor or has an attester at work on its head (an
      // 'attesting' lane still waiting for assign_lane_attest is idle); the receipts decide the rest
      const attesterAtWork = (l) => l.status === "attesting" && l.attest && l.attest.snapshot === l.last_head_sha && l.attest.stance == null;
      const laneIdle = (owner, state) => !state.lanes.some((l) => l.task_id === owner.id && (l.status === "running" || attesterAtWork(l)));
      const { s, task, existing } = C.decisionTask(params, (owner, state) => {
        const saved = state.finding_check_replacements?.[params.finding_id];
        return saved?.task_id === owner.id && saved.baseline_receipt === params.baseline_receipt &&
          saved.fixed_receipt === params.fixed_receipt && saved.reason === params.reason && saved.decision_ref === params.decision_ref ? saved : null;
      }, laneIdle);
      if (existing) return existing;
      if (!s.runtime || !s.gate_run_id) refuse("replace_finding_check.no_gate_run", "a runtime gate run is required");
      const gate = H.loadRun(s.gate_run_id, { kind: "review" });
      const view = GM.defectOf(gate, params.finding_id);
      if (!view || view.disposition !== "ADOPTED" || findingOwner(s, view.id)?.id !== task.id) {
        refuse("replace_finding_check.not_the_tasks", "name an adopted finding owned by this task");
      }
      const previous = s.finding_check_replacements?.[view.id];
      const receiptOf = (id) => H.runtimeStore.evidence(gate.run_id, id) ?? H.runtimeStore.evidence(s.run_id, id);
      const original = H.runtimeStore.evidence(gate.run_id, view.root.runtime_disposition);
      const baseline = receiptOf(params.baseline_receipt);
      const fixed = receiptOf(params.fixed_receipt);
      const wave = C.curWave(s);
      if (wave?.merge_assigned && !wave.merge) refuse("replace_finding_check.merge_assigned", "a wave merge is assigned and not recorded: record_wave_merge first (the checks it runs would be the old ones); if this finding's check fails in that merge, replace_finding_check and retry_wave_verification");
      const gateOpened = Boolean(wave?.gate || wave?.gate_cycle != null || wave?.gate_scope != null);
      const settled = Boolean(wave?.merge && wave.gate);
      const deferredKeys = new Set((wave?.merge?.deferred_merge_checks ?? []).map((d) => `${d.ac ?? ""}\0${d.cmd}`));
      const mergeFailed = Boolean(wave?.merge && !gateOpened && wave.merge.all_checks_passed === false);
      const findingFailedInMerge = mergeFailed && [...(wave.merge.merge_checks ?? []), ...(wave.merge.local_checks ?? [])]
        .some((c) => (c.ac === view.id || c.regression_for === view.id) && !C.checkOk(c) && !deferredKeys.has(`${c.ac ?? ""}\0${c.cmd}`));
      const mergedHeadAllowed = settled || findingFailedInMerge;
      const source = wave?.merge ? Orb.fingerprint(C.implRuntimeTarget(s)) : null;
      const mergedRefusal = !wave?.merge ? null
        : mergeFailed
          ? `${view.id}'s check did not fail in wave ${wave.n}'s merge; before the wave gate settles, a receipt on the current merged head can replace only a finding whose own check failed in that merge (settle the merge and wave gate first, or use a receipt on ${task.id}'s latest lane head)`
          : `wave ${wave.n}'s gate has not settled yet: before record_wave_gate, a receipt on the current merged head is accepted only when wave ${wave.n}'s merge failed on ${view.id}'s own check before the gate opened (open_wave_gate and record_wave_gate first)`;
      const adoptionShape = settled && findingCheckReplacementMatches(original, baseline, fixed, source);
      const baseProblem = adoptionShape ? null : baseReplacementProblem(s, task, baseline, fixed, mergedHeadAllowed ? source : null, { currentMergedSource: source, mergedRefusal });
      if ((!adoptionShape && baseProblem) || fixed?.claim !== view.id) {
        refuse("replace_finding_check.not_distinguishing", `replacement must demonstrate distinct observations on the original defective source and the fixed source: either a baseline on the adoption source and a receipt on the settled merged source, or a baseline on the original base (via start_deployment with base_sha and task_id ${task.id}) and a receipt on the current merged head (settled gate, or a recorded failed merge whose gate has not opened where ${view.id}'s check failed — then retry_wave_verification) or this task's lane head (${fixed && fixed.claim !== view.id ? `${fixed.evidence_id} checks ${fixed.claim}, not ${view.id}` : baseProblem})`);
      }
      const env = s.rules === 2 ? C.requiredEnvironment(s) : null;
      if (env && (env.problem || fixed.environment_sha256 !== env.hash)) refuse("replace_finding_check.environment_unapproved", "replacement receipt uses an unapproved environment");
      const { service, argv, expected, observation, level } = fixed;
      const definition = { service, argv, expected, observation, ...(level ? { level } : {}) };
      const problem = Orb.claimCheckProblem({ ...definition, claim: view.id }, Orb.claimCheckCeiling(s));
      if (problem) refuse("replace_finding_check.receipt_problem", problem);
      const shellCommand = argv.map(H.shq).join(" ");
      const cmd = withRepo(C.multi(s) ? C.taskRepo(s, task) : null,
        `out=$(${shellCommand}); status=$?; printf '%s\n' "$out"; test "$status" -eq 0 && printf '%s\n' "$out" | grep -Fx -- ${H.shq(expected)}`);
      const replacement = { ac: view.id, cmd };
      const old = task.local_checks.filter(({ ac }) => ac === view.id);
      task.local_checks = [...task.local_checks.filter(({ ac }) => ac !== view.id), replacement];
      task.regression_checks = [...(task.regression_checks ?? []).filter(({ ac }) => ac !== view.id), replacement];
      if (task.regression_check?.ac === view.id) delete task.regression_check;
      const hadMergeCheck = s.merge_checks.some(({ ac, regression_for }) => ac === view.id || regression_for === view.id);
      if (task.status === "done" || hadMergeCheck) {
        s.merge_checks = [
          ...s.merge_checks.filter(({ ac, regression_for }) => ac !== view.id && regression_for !== view.id),
          { ...replacement, regression_for: view.id },
        ];
      }
      if (findingFailedInMerge) {
        delete wave.merge.deterministic_failure;
        delete wave.merge.failure_signature;
        if ((wave.verification_attempts?.length ?? 0) < 2 && !wave.merge.conflicts?.length && !(wave.merge.errors ?? []).length) {
          wave.verification_retry = s.review_contract_version !== 0 && wave.merge.check_contract_version === 1;
        }
      }
      s.runtime.checks ??= {};
      const oldDefinition = s.runtime.checks[view.id];
      s.runtime.checks[view.id] = definition;
      const entry = { task_id: task.id, finding_id: view.id, baseline_receipt: params.baseline_receipt, fixed_receipt: params.fixed_receipt,
        definition, old, old_definition: oldDefinition ?? null, previous: previous ?? null, reason: params.reason,
        decision_ref: params.decision_ref, at: H.nowIso() };
      (s.finding_check_replacements ??= {})[view.id] = entry;
      C.stamp(s, { kind: "finding_check_replaced", task: task.id, what: `${view.id} finding check replaced` });
      C.note(task, s.wave, `${view.id} finding check replaced: ${params.reason} (${params.decision_ref})`);
      H.saveRun(s);
      return entry;
    },
  };

  const scopeKindOf = (x) => x?.claim?.scope_kind ?? x?.scope_kind;
  const membersOf = (gate, view) => (gate.findings ?? []).filter((m) => view.members?.includes(m.id) || m.id === view.id);
  const downgradedEdgeStakesReport = (gate, view) => Object.values(gate.lanes ?? {})
    .flatMap((lane) => lane.results ?? [])
    .filter((r) => !r.abandoned && !r.dead && r.review_reconciliation && !r.review_reconciliation.error)
    .some(({ review_reconciliation: receipt }) => Object.values(receipt.resolutions ?? {}).some((res) => {
      const f = receipt.findings.find((x) => x.local_id === res.local_id);
      const mapped = (gate.findings ?? []).find((x) => x.id === res.finding_id);
      return ["new", "duplicate"].includes(res.disposition) && GM.liveRoot(gate.findings, res.finding_id)?.id === view.id &&
        typeof res.downgrade_evidence === "string" && res.downgrade_evidence.trim() !== "" &&
        (GM.SEV_RANK[f?.severity] ?? -1) > (GM.SEV_RANK[mapped?.severity] ?? Infinity) &&
        (GM.SEV_RANK[f?.severity] ?? -1) > (GM.SEV_RANK[view.severity] ?? Infinity) &&
        f?.scope_kind === "stakes" && f.realism === "EDGE" && f.gate_defect !== true;
    }));
  const edgeStakesKnownIssue = (gate, view) => ["MINOR", "NOTE"].includes(view.severity) &&
    !view.reports.some((r) => r.gate_defect) && downgradedEdgeStakesReport(gate, view);
  const knownIssueEligible = (s, gate) => (view) => {
    if (view?.disposition !== "ADOPTED" || view.must_fix || view.root.gate_defect || view.root.scope_kind === "requirement") return false;
    if (!membersOf(gate, view).flatMap((m) => [m, ...(m.independent_reports ?? [])]).some((x) => scopeKindOf(x) === "stakes")) return true;
    return s.plan_adherence === true && scopeKindOf(view.root) === "stakes" && edgeStakesKnownIssue(gate, view);
  };

  tools.record_build_known_issue = {
    description: "Link an adopted non-required gate finding to a durable known issue for the completed build.",
    schema: {
      type: "object",
      required: ["run_id", "expected_revision", "finding_id", "known_issue_id", "reason", "trigger", "consequence", "owner", "evidence"],
      properties: {
        run_id: { type: "string" }, expected_revision: { type: "integer" }, repo: { type: "string" },
        finding_id: { type: "string" }, known_issue_id: { type: "string" }, reason: { type: "string" },
        trigger: { type: "string" }, consequence: { type: "string" }, signal: { type: "string" }, owner: { type: "string" }, evidence: { type: "string" },
      },
    },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      if (s.revision !== params.expected_revision) refuse("record_build_known_issue.revision_changed", "tracker revision changed; reload impl_status");
      if (!s.gate_run_id || !/^KI-\d+$/.test(params.known_issue_id)) refuse("record_build_known_issue.ids_missing", "a gate finding and a KI-n id are required");
      const gate = H.loadRun(s.gate_run_id, { kind: "review" });
      const view = GM.defectOf(gate, params.finding_id);
      if (!knownIssueEligible(s, gate)(view)) {
        refuse("record_build_known_issue.finding_required", `only an adopted non-required finding can be linked as a known issue (${params.finding_id}: ${view?.disposition ?? "not adopted"}${view?.must_fix ? ", must-fix" : ""})`);
      }
      const repo = C.multi(s) ? params.repo : C.SOLO;
      if (!C.repoIds(s).includes(repo)) refuse("record_build_known_issue.repo_missing", "name the repo that holds the known issue");
      const file = s.proposal_gate
        ? path.join(path.dirname(s.plan_path), `${s.slug}.known-issues.md`)
        : `.claude/specs/${s.slug}.known-issues.md`;
      if (s.proposal_gate) {
        const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
        if (!knownIssuePresent(text, params.known_issue_id))
          refuse("record_build_known_issue.not_written", `write ${params.known_issue_id} to ${file} before linking it`);
      }
      const entry = { repo, file, finding_id: view.id, known_issue_id: params.known_issue_id,
        ...(s.proposal_gate ? { signal: H.requireString(params.signal ?? "unknown", "signal", { max: 2000 }) } : {}),
        ...Object.fromEntries(["reason", "trigger", "consequence", "owner", "evidence"].map((field) =>
          [field, H.requireString(params[field], field, { max: 2000 })])) };
      const issues = s.deferred_known_issues ??= [];
      const existing = issues.find((old) => old.finding_id === entry.finding_id);
      if (existing) {
        const { at, ...prior } = existing;
        if (isDeepStrictEqual(prior, entry)) return existing;
        refuse("record_build_known_issue.already_linked", "this finding already has a known-issue decision");
      }
      issues.push({ ...entry, at: H.nowIso() });
      H.pushEvent(s, `${entry.finding_id} recorded as known issue ${entry.known_issue_id}`);
      H.saveRun(s);
      return issues.at(-1);
    },
  };

  Object.assign(C, {
    writeHeldClose, knownIssueEligible,
  });
}
