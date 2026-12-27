// The report and the end of a build; tool: close_impl_run.
import fs from "node:fs";
import * as RE from "../repro-container.mjs";
import path from "node:path";
import * as OR from "../orchestration.mjs";
import * as RT from "../ready-time.mjs";
import { holdPolicyFields, holdPolicyLabel, holdPolicyOf, holdTimeoutOf } from "../hold-policy.mjs";
import * as REX from "../rex.mjs";
import { evidenceByClass, assumptionsExport, propertyTestedFacts } from "../evidence-report.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import { CONTRACT_BLOCKER_PREFIX, OUTCOMES, killRecs, readRec, reproReportLines } from "./base.mjs";

export function installClose(C) {
  const { tools, H } = C;
  // The report's "## Proof" section (new-rules runs): the claims shown not to run locally, then one row per acceptance
  // criterion in plan order with the receipt recorded for it on the last merge and the revision it ran on.
  function proofSection(s) {
    const reasons = Object.entries(s.proof_reasons ?? {});
    const last = s.waves.findLast((w) => w.merge);
    const evidence = { ...last?.merge?.runtime_evidence, ...s.final_manual_evidence };
    const revision = !last ? "-" : C.multi(s) ? C.repoIds(s).map((id) => `${id}@${C.mergedHead(s, last, id) ?? "-"}`).join(", ") : C.mergedHead(s, last) ?? "-";
    const rows = s.acs.map(({ ac }) => {
      if (Object.hasOwn(s.proof_reasons ?? {}, ac)) return `| ${ac} | not shown locally: ${C.mdCell(s.proof_reasons[ac])} | - |`;
      return evidence[ac] ? `| ${ac} | \`${evidence[ac]}\` | ${C.mdCell(revision)} |` : `| ${ac} | no proof recorded | - |`;
    });
    const dispositions = C.verificationDispositions(s);
    const verified = dispositions.some((o) => o.disposition === "waived")
      ? ["", "Verified obligations:", "", ...dispositions.filter((o) => o.disposition === "verified").map((o) => `- ${o.claim}: \`${C.mdCell(o.cmd)}\`${o.evidence_id ? ` (\`${o.evidence_id}\`)` : ""}`)]
      : [];
    if (verified.length === 3) verified.push("none");
    return [
      "## Proof", "",
      "Not shown locally:", "",
      ...(reasons.length ? reasons.map(([claim, why]) => `- ${claim}: ${C.mdCell(why)}`) : ["none"]),
      ...verified,
      "", "| Criterion | Proof | Revision |", "|---|---|---|", ...rows, "",
    ];
  }

  const preflightPolicyLine = (policy) =>
    `Preflight verification: ${policy.policy === "bypassed" ? `bypassed: ${String(policy.reason).replace(/\s*\n\s*/g, " ")}` : "qualified"}`;

  function writeReport(s) {
    const md = [];
    md.push(`# spec-ralph report: ${s.slug}`, "");
    // PD-1: a run created under the legacy test rules says so on the first line after the title; it has no proof section
    if (s.rules_note) md.push(s.rules_note, "");
    if (s.rules === 2) md.push(...proofSection(s));
    md.push(`- run: ${s.run_id}`, `- plan: ${s.plan_path}`, `- outcome: **${s.outcome}**${s.close_reason ? ` (${s.close_reason})` : ""}`);
    if (s.auto !== undefined) md.push(`- auto: ${s.auto ? "true" : "false"}`);
    md.push(`- plan_adherence: ${s.plan_adherence === true ? "true" : "false"}`);
    if (holdPolicyOf(s) !== "ask" || s.hold_policy_note) md.push(`- hold_policy: ${holdPolicyLabel(holdPolicyOf(s), holdTimeoutOf(s))}${s.hold_policy_note?.by ? ` (set by ${C.mdCell(s.hold_policy_note.by)})` : ""}`);
    if (s.visual_provider) md.push(`- visual verification: ${s.visual_provider}${s.visual_model ? ` (${s.visual_model})` : ""}`);
    if (s.rules === 2 && s.preflight_verification) md.push(`- ${preflightPolicyLine(s.preflight_verification)}`);
    if (C.multi(s)) {
      md.push(`- workspace: ${s.workspace}`, `- waves: ${s.wave} of cap ${s.wave_cap}`, "", "| repo | path | integration branch | head | base |", "|---|---|---|---|---|");
      for (const id of C.repoIds(s)) {
        const r = C.repoOf(s, id);
        md.push(`| ${id} | ${r.path} | \`${r.integration_branch}\` | ${s.final_heads?.[id] ?? s.integration_heads?.[id] ?? r.base_sha} | ${r.base_sha} |`);
      }
      md.push("");
    } else md.push(`- repo: ${s.repo}`, `- integration branch: \`${s.integration_branch}\` @ ${s.final_head ?? s.integration_head ?? s.base_sha}`, `- base: ${s.base_sha}`, `- waves: ${s.wave} of cap ${s.wave_cap}`, "");
    md.push("## Waves", "", "| wave | picked | merged | conflicts | checks | gate |", "|---|---|---|---|---|---|");
    const checksCell = (m) => (!m ? "-" : !m.all_checks_passed ? "FAIL" : (m.preexisting ?? []).length ? "pass*" : "pass");
    for (const w of s.waves)
      md.push(`| ${w.n} | ${w.route?.merge_only ? (w.route.verify ? "(verification)" : "(merge-only)") : w.task_ids.join(", ") || "-"} | ${w.merge ? w.merge.merged.join(", ") || "-" : "pending"} | ${w.merge ? w.merge.conflicts.length : "-"} | ${checksCell(w.merge)} | ${w.gate ? (w.gate.no_review ? `${w.gate.status} (no review)` : `c${w.gate.cycle} ${w.gate.status}`) : w.gate_cycle ? `c${w.gate_cycle} open` : "-"} |`);
    if (s.waves.some((w) => checksCell(w.merge) === "pass*")) md.push("", "\\* pass*: the only failures were Verification failure lines already failing on the run's base (see Pre-existing failures).");
    md.push("", "## Lanes", "", "| lane | task | iterations | status | attest | branch |", "|---|---|---|---|---|---|");
    for (const l of s.lanes) md.push(`| ${l.id} | ${l.task_id} | ${l.iterations} | ${l.status} | ${l.attest?.stance ? `${l.attest.stance} (${l.attest.lane})` : "-"} | ${C.repoTag(s, C.laneRepo(s, l))}\`${l.branch}\` |`);
    // a run whose executor was switched (set_run_executor) names each lane's real executor and every change
    if (s.executor_changes?.length) {
      md.push("", "## Executors", "", `- now: ${s.executor}${s.executor_model ? ` (${s.executor_model})` : ""}${s.executor_effort ? ` @${s.executor_effort}` : ""}, attester ${s.attester}`);
      for (const c of s.executor_changes) md.push(`- ${c.at} by ${c.by}: ${c.from.executor}${c.from.executor_model ? ` (${c.from.executor_model})` : ""} -> ${c.to.executor}${c.to.executor_model ? ` (${c.to.executor_model})` : ""}, attester ${c.from.attester} -> ${c.to.attester}; ${c.pinned_lanes.length} lane(s) kept their executor${c.repinned_lanes?.length ? `, ${c.repinned_lanes.join(", ")} moved to it` : ""}. Reason: ${c.reason}`);
      md.push("", "| lane | task | executor | settings |", "|---|---|---|---|");
      for (const l of s.lanes) {
        const p = l.executor_pinned;
        const moved = (l.executor_repins ?? []).map((r) => `; ran ${r.from.executor} for its first ${r.after_iterations} iteration(s), moved ${r.at}`).join("");
        const cfg = (p ? `${p.executor_model ?? "default"}${p.executor_effort ? ` @${p.executor_effort}` : ""} (created before ${p.at})` : (l.visual ? "visual" : "run settings")) + moved;
        md.push(`| ${l.id} | ${l.task_id} | ${l.executor} | ${cfg} |`);
      }
    }
    if (s.runtime) {
      const rows = s.waves.flatMap((w) => Object.entries(w.merge?.runtime_evidence ?? {})
        .map(([claim, id]) => `| ${w.n} | ${claim} | \`${id}\` |`));
      md.push("", "## OrbStack deployment evidence", "",
        ...(rows.length ? ["| wave | claim | evidence |", "|---|---|---|", ...rows] : ["No merged deployment evidence recorded."]));
    }
    md.push("", "## QA receipts", "");
    const qaLines = s.lanes.flatMap((l) => {
      let files = [];
      try {
        files = fs.readdirSync(l.qa_dir ?? "").filter((f) => !f.startsWith("."));
      } catch {}
      return files.length ? [`- ${l.id} (${l.task_id}): ${files.length} file(s) in \`${l.qa_dir}\` — ${files.slice(0, 6).join(", ")}${files.length > 6 ? ", ..." : ""}`] : [];
    });
    md.push(...(qaLines.length ? qaLines : ["none recorded"]));
    md.push("", "## Gate cycles", "");
    for (const w of s.waves)
      if (w.gate) md.push(`- wave ${w.n}${w.gate.no_review ? `: no review (${w.gate.no_review})` : ` / cycle ${w.gate.cycle}`}: ${w.gate.status}${w.gate.unresolved?.length ? ` — unresolved: ${w.gate.unresolved.join("; ")}` : ""}`);
    if (s.routing) md.push(...C.routingReportLines(s));
    const open = s.tasks.filter((t) => t.status !== "done" && t.status !== "skipped");
    md.push("", "## Unresolved items", "");
    if (!open.length) md.push("none");
    for (const t of open) md.push(`- ${t.id} [${t.status}] ${t.title} — ${t.history.length ? t.history[t.history.length - 1].note : "never attempted"}`);
    // where what the task handed over is now, when that is no longer the task it was resolved to
    const chainEnd = (t) => {
      const end = C.resolvedTo(s, t);
      return end && end.task_id !== t.resolution.by_task ? ` (the chain ends ${end.task_id ? `at ${end.task_id} [${end.status}]` : end.state === "dropped" ? "waived" : "on the base: its checks are the run's"})` : "";
    };
    const resolvedRow = (t) => `- ${t.id} ${t.title}: ${t.resolution.kind}${t.resolution.by_task ? ` ${t.resolution.by_task}` : ""}${t.resolution.reason ? ` — ${t.resolution.reason}` : ""}${chainEnd(t)}`;
    const byOperator = s.tasks.filter((t) => t.resolution && !t.resolution.auto && t.resolution.kind !== C.ACCEPTED);
    if (byOperator.length) md.push("", "## Resolved by operator (resolve_task; no lane ran)", "", ...byOperator.map(resolvedRow));
    const accepted = s.tasks.filter((t) => t.resolution?.kind === C.ACCEPTED);
    if (accepted.length) md.push("", "## Accepted by the operator (resolve_task accepted; the lane's recorded head lands as it is)", "",
      ...accepted.map((t) => `- ${t.id} ${t.title}: accepted: ${t.resolution.reason} (head ${String(t.resolution.head_sha).slice(0, 10)})`));
    const selected = s.tasks.filter((t) => t.proposal?.operator_decision);
    if (selected.length) md.push("", "## Work selected by the operator", "", ...selected.map((t) =>
      `- ${t.id} ${t.title} (${t.proposal.operator_decision.decision_ref}) — ${t.proposal.operator_decision.reason}`));
    const autoClosed = s.tasks.filter((t) => t.resolution?.auto && !C.isClosed(t));
    if (autoClosed.length) md.push("", "## Closed by the gate (finding attested FIXED on the merged head; no lane ran)", "", ...autoClosed.map(resolvedRow));
    const withAnother = s.tasks.filter((t) => t.resolution?.auto && C.isClosed(t));
    if (withAnother.length) md.push("", "## Closed with another task (a bundle proposal took it over, or its repair was resolved; no lane ran)", "", ...withAnother.map(resolvedRow));
    if ((s.waived_checks ?? []).length)
      md.push("", "## Waived acceptance checks (dropped with a waived task; they no longer run)", "", ...s.waived_checks.map((c) => `- ${c.ac ?? "check"} \`${c.cmd}\` of ${c.from}${c.by && c.by !== c.from ? `, waived with ${c.by}` : ""}`));
    if ((s.run_checks ?? []).length)
      md.push("", "## Acceptance checks held by the run (their task was resolved on_base; every merge runs them)", "", ...s.run_checks.map((c) => `- ${c.ac ?? "check"} \`${c.cmd}\` of ${c.from}`));
    const passedOnBase = s.lanes.flatMap((l) => (l.base_checks ?? []).filter((c) => c.exit === 0 && !c.git_absent && !c.vacuous).map((c) => `- ${l.id} (${l.task_id}): ${c.ac ?? "check"} \`${c.cmd}\` passed before the change`));
    if (passedOnBase.length) md.push("", "## Checks that passed before the change (they prove nothing by themselves)", "", ...passedOnBase);
    // kind passed_on_base (also an entry from before kinds existed) or vacuous_on_base
    const defectsOf = (kind) => (s.plan_defects ?? []).filter((d) => (d.kind ?? "passed_on_base") === kind);
    if ((s.plan_defects ?? []).length) {
      md.push("", "## Plan defects (residue for /spec-ralplan)");
      if (defectsOf("passed_on_base").length)
        md.push(
          "",
          "passed_on_base: these AC checks passed on the run's base, before any lane changed anything, so they do not test their AC. Strengthen them in the plan:",
          "",
          ...defectsOf("passed_on_base").map((d) => `- ${d.ac}: \`${d.cmd}\` (seen by ${d.lane}, ${d.task_id})`),
        );
      if (defectsOf("vacuous_on_base").length)
        md.push(
          "",
          "vacuous_on_base: the plan's check names test files that its step creates, and the runner silently skipped them on the base (it exited 0 without running them). The harness now fails the check until they exist. Say in the plan which step creates them (its Files: line) and keep the check pointed at them:",
          "",
          ...defectsOf("vacuous_on_base").map((d) => `- ${d.ac ?? "check"}: \`${d.cmd}\` — missing on base: ${(d.missing_tests ?? []).map((f) => `\`${f}\``).join(", ") || "(none listed)"} (seen by ${d.lane}, ${d.task_id})`),
        );
    }
    const notFromRun = (s.remote_incidents ?? []).filter((r) => r.classification === "external_movement" && !r.resolution && Array.isArray(r.changes));
    if (notFromRun.length)
      md.push("", "## Remote ref changes not from this run", "", ...notFromRun.flatMap((r) => (r.changes ?? []).map((c) => `- ${r.repo ? `${r.repo} ` : ""}${r.remote}: \`${c.ref}\` ${c.before ?? "(new)"} -> ${c.after ?? "(deleted)"}`)));
    const testEdits = s.lanes.flatMap((l) => {
      const t = l.facts?.test_files_changed;
      return t && (t.modified.length || t.deleted.length) ? [`- ${l.id} (${l.task_id}): modified ${t.modified.join(", ") || "-"}; deleted ${t.deleted.join(", ") || "-"}`] : [];
    });
    if (testEdits.length) md.push("", "## Existing tests changed by lanes", "", ...testEdits);
    // Every iteration's flags, not just the last: with hard fail on, a weakening caught and undone
    // in iteration 1 would otherwise vanish from the report.
    const FLAG_LABELS = [["likely_weakened", "likely weakened"], ["test_disabled", "likely disabled"], ["unclear", "unclear"]];
    const flagged = s.lanes.flatMap((l) => {
      const its = (l.history ?? []).filter((h) => h.integrity_flags);
      const rows = its.length ? its.map((h) => [h.iter, h.integrity_flags]) : l.facts?.integrity_flags ? [[l.facts.iter, l.facts.integrity_flags]] : [];
      return rows.flatMap(([iter, f]) => FLAG_LABELS.flatMap(([k, label]) => (f[k] ?? []).map((x) => `- ${l.id} iteration ${iter}: ${label} ${x.file} (${x.why})`)));
    });
    if (flagged.length) md.push("", "## Test-integrity flags (TypeSafe or heuristic)", "", ...flagged);
    // every iteration of every lane recorded without the TypeSafe pass (jev:false, or TypeSafe not configured; lanes from
    // before 1.10 kept only the last one, in facts), with whether the heuristic check ran on its test edits instead,
    // and every test-integrity flag an attester left unanswered
    const skipped = s.lanes.flatMap((l) => {
      const its = (l.history ?? []).filter((h) => h.jev_skipped);
      const rows = its.length ? its.map((h) => [h.iter, h.jev_skipped, h.heuristic_review]) : l.facts?.jev_skipped ? [[l.facts.iter, l.facts.jev_skipped, l.facts.heuristic_review]] : [];
      return rows.map(([iter, why, heuristic]) => `- ${l.id} (${l.task_id}) iteration ${iter}: ${why}${heuristic ? " (the heuristic check ran on its test edits instead; its flags, if any, are listed above)" : ""}`);
    });
    const unansweredFlags = s.lanes.flatMap((l) =>
      (l.history ?? []).filter((h) => h.attest && h.unanswered_flags?.length).map((h) => `- ${l.id} (${l.task_id}) attestation ${h.attest} by ${h.by} on ${String(h.snapshot).slice(0, 10)}: flag(s) left unanswered: ${(h.flags ?? []).filter((f) => !f.answer).map((f) => `${f.id} ${f.file}`).join(", ") || h.unanswered_flags.join(", ")}`),
    );
    const context = s.lanes.flatMap((l) => C.executionContext(l).map((line) => `- ${l.id} (${l.task_id}) ${line.slice(2)}`));
    if (context.length) md.push("", "## Executor timeouts and operator guidance", "", ...context);
    if (skipped.length || unansweredFlags.length) md.push("", "## Recorded without the test-integrity pass", "", ...skipped, ...unansweredFlags);
    const pre = s.waves.flatMap((w) => (w.merge?.preexisting ?? []).map((p) => `- wave ${w.n}: \`${p.cmd}\` fails with no failure line beyond the ${p.baseline_count ?? "?"} it had on the base`));
    const traced = s.waves.flatMap((w) => (w.merge?.verification ?? []).filter((c) => c.attribution).map((c) => `| ${w.n} | \`${c.cmd}\` | ${c.repo ?? "-"} | ${c.attribution.introduced_by.join(", ") || "-"} | ${c.attribution.method} |`));
    if (traced.length) md.push("", "## Failing Verification commands by repo", "", "| wave | command | runs in | introduced by | how |", "|---|---|---|---|---|", ...traced);
    if (pre.length) md.push("", "## Pre-existing failures (also failing on the base, not counted)", "", ...pre);
    const reg = s.merge_checks.filter((c) => c.regression_for);
    if (reg.length) md.push("", "## Regression checks added from gate findings", "", ...reg.map((c) => `- ${c.regression_for}: \`${c.cmd}\``));
    md.push(...reproReportLines(s));
    const attestOnly = s.tasks.filter((t) => t.attest_only && t.status === "done");
    if (attestOnly.length) md.push("", "## Done on attestation alone (no local check)", "", ...attestOnly.map((t) => `- ${t.id} ${t.title}`));
    // the tasks that kept failing review, and where the run's wall clock went (ready-time.mjs, orchestration.mjs)
    md.push("", ...OR.reviewStreaksSection(s, C.laneDirOf(s)));
    md.push("", ...OR.timeWaitingSection(RT.readySummary(s, { now: H.nowIso() })));
    const holds = C.planHoldRows(s);
    if (holds.length) md.push("", "## Plan holds", "", "| lane | head | DEVIATES | answer | reason | decision ref |", "|---|---|---|---|---|---|",
      ...holds.map((h) => `| ${h.lane} | ${h.head} | ${C.mdCell(h.deviates)} | ${h.answer} | ${C.mdCell(h.reason)} | ${C.mdCell(h.decision_ref)} |`));
    if (s.plan_hold_known_issues?.length)
      md.push("", "## Plan hold known issues", "", "Answered by the hold policy on a lane's last iteration: write each into the known-issues file beside the spec.", "",
        "| id | task | lane | head | rule | answer | severity | DEVIATES |", "|---|---|---|---|---|---|---|---|",
        ...s.plan_hold_known_issues.map((k) => `| ${k.id} | ${k.task} | ${k.lane} | ${k.head} | ${k.rule} | ${k.answer} | ${k.severity ?? "unrated"}${k.unsafe ? ` (${C.mdCell(k.unsafe.join("; "))})` : ""} | ${C.mdCell(k.deviates)} |`));
    if (s.abort_reason) md.push("", "## Abort reason", "", s.abort_reason);
    if (s.deferred_known_issues?.length) {
      md.push("", "## Deferred known issues", "");
      for (const issue of s.deferred_known_issues) {
        md.push(`- ${issue.known_issue_id} (${issue.finding_id}, ${issue.file}): ${issue.reason}. Trigger: ${issue.trigger}. Consequence: ${issue.consequence}.${issue.signal ? ` Signal: ${issue.signal}.` : ""} Owner: ${issue.owner}. Evidence: ${issue.evidence}`);
      }
    }
    const ledger = C.withCallScope(() => ({
      obligations: s.contract_warning ? [] : C.contractStatuses(s),
      assumptions: C.contractAssumptionStatuses(s),
      revision: C.currentIntegrationHead(s),
    }));
    if (s.contract || s.contract_warning) {
      md.push("", "## Contract obligations", "");
      if (s.contract_warning) {
        md.push(`- warning: ${s.contract_warning}`);
      } else {
        const obs = ledger.obligations;
        if (!obs.length) md.push("none");
        else {
          for (const o of obs) {
            md.push(`- ${o.id}: ${o.status} (evidence class: ${o.evidence_class ?? "none"}, revision: ${o.revision ?? "-"}${propertyTestedFacts(o)})${o.reason ? ` — ${o.reason}` : ""}`);
          }
        }
      }
    }
    md.push("", ...evidenceByClass({
      obligations: ledger.obligations,
      assumptions: ledger.assumptions,
      waivedChecks: s.waived_checks ?? [],
      attestOnlyTasks: attestOnly.map((t) => t.id),
      noTestAcs: (s.acs ?? []).filter((a) => a.no_test).map((a) => ({ ac: a.ac, reason: a.no_test.reason ?? null })),
    }).lines);
    const contractChanges = s.contract_changes ?? [];
    if (contractChanges.length) {
      md.push(
        "",
        "## Contract changes",
        "",
        "| id | target | kind | disposition | status | reason | decision ref |",
        "|---|---|---|---|---|---|---|",
        ...contractChanges.map((c) =>
          `| ${c.id} | ${C.mdCell(C.contractChangeTarget(c))} | ${C.mdCell(c.kind)} | ${c.disposition} | ${c.status} | ${c.reason ? C.mdCell(c.reason) : "-"} | ${c.decision_ref ? C.mdCell(c.decision_ref) : "-"} |`,
        ),
      );
    }
    const file = C.sr(s, "report.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, md.join("\n") + "\n");
    fs.writeFileSync(C.sr(s, "assumptions.json"), JSON.stringify(assumptionsExport({ revision: ledger.revision, assumptions: ledger.assumptions }), null, 2) + "\n");
    return file;
  }

  tools.close_impl_run = {
    description:
      "Close the run and write .spec-ralph/report.md (returns unresolved: open tasks, and resolved: tasks closed by resolve_task or by the gate without a lane). complete: refused unless the latest merge passed every check on the integration head with no conflicts or errors and none deferred, the latest gate is OPEN, no lane is in flight and no task is open (route it, or resolve_task what will not run); and refused, whatever else is open, when something changed after the latest merge was assigned or before any wave ran (a task resolved, a regression check added: impl_status.unverified): the next routed wave verifies it, or route_wave with candidates [] when no task is open. impl_status next[] offers complete exactly when it is accepted. wave_cap: refused unless wave >= wave_cap. aborted: always allowed (kills lanes still running). Every outcome closes the gate run and never pushes anything.",
    schema: {
      type: "object",
      required: ["run_id", "outcome"],
      properties: { run_id: { type: "string" }, outcome: { type: "string", enum: OUTCOMES }, reason: { type: "string" } },
    },
    async run(params) {
      const s0 = C.loadImpl(params.run_id);
      H.requireOpen(s0);
      if (!OUTCOMES.includes(params.outcome)) refuse("close_impl_run.outcome_unknown", `outcome must be one of ${OUTCOMES.join("|")}`);
      if (params.reason !== undefined) H.requireString(params.reason, "reason");
      if (C.syncContractDrift(s0)) H.saveRun(s0);
      const inFlight = s0.lanes.filter((l) => l.status === "running" || l.status === "checking" || l.status === "attesting" || l.status === "held");
      let blockers = null;
      if (params.outcome === "complete") {
        // one list of reasons, shared with impl_status.next: a change newer than the latest recorded merge refuses
        // the close whatever else is open, and so does an open task
        blockers = C.withCallScope(() => C.completeBlockers(s0));
        const contractLine = blockers.find((b) => b.startsWith(CONTRACT_BLOCKER_PREFIX));
        if (contractLine && blockers[0] !== contractLine) blockers[0] = `${blockers[0]}; ${contractLine}`;
        if (blockers.length) refuse("close_impl_run.blocked", `complete refused: ${blockers[0]}`);
      } else if (params.outcome === "wave_cap") {
        if (s0.wave < s0.wave_cap) refuse("close_impl_run.cap_not_reached", `wave_cap refused: wave ${s0.wave} < cap ${s0.wave_cap}`);
        if (inFlight.length) refuse("close_impl_run.lanes_in_flight", `wave_cap refused: lanes still in flight: ${inFlight.map((l) => l.id).join(", ")}`);
      }
      let killed = 0;
      let s = s0;
      if (params.outcome === "aborted") {
        // the run may move while the workers die: stop those of a lane started meanwhile too, and never close a closed run
        const stopped = new Set();
        const running = () => s.lanes.filter((l) => l.status === "running" && !stopped.has(`${l.id} ${l.attempt_id}`));
        do {
          const lanes = running();
          for (const l of lanes) stopped.add(`${l.id} ${l.attempt_id}`);
          killed += await killRecs(lanes.flatMap((l) => [readRec(l.pid_file), readRec(l.child_pid_file)]).filter(Boolean));
          s = C.loadImpl(params.run_id);
          if (s.status !== "open") refuse("close_impl_run.closed_meanwhile", `run ${s.run_id} was closed (${s.outcome}) while its workers were being stopped; that close stands`, [{ tool: "impl_status", args: { run_id: s.run_id } }]);
        } while (running().length);
      } else s = C.loadImpl(params.run_id);
      for (const l of s.lanes) if (l.status === "running" || l.status === "checking" || l.status === "attesting") fire("lane", l, "run_closed");
      if (s.gate_run_id) {
        try {
          await tools.close_run.run({ run_id: s.gate_run_id, force: true, reason: `implementation run ${s.run_id} closed: ${params.outcome}${params.reason ? ` (${params.reason})` : ""}` });
        } catch (err) {
          if (!/is closed/.test(err.message)) H.pushEvent(s, `gate run close failed: ${err.message}`);
        }
      }
      if (params.outcome === "complete" && C.finalManualClaims(s).length) {
        s.final_manual_evidence = C.requireRuntimeClaims(s, C.implRuntimeTarget(s), C.finalManualClaims(s));
      }
      fire("run", s, { complete: "completed", wave_cap: "capped", aborted: "aborted" }[params.outcome], { blockers });
      s.outcome = params.outcome;
      s.close_reason = params.reason ?? s.abort_reason ?? null;
      if (C.multi(s)) s.final_heads = Object.fromEntries(C.repoIds(s).map((id) => [id, C.integrationHeadOrNull(s, id)]));
      else s.final_head = C.integrationHeadOrNull(s);
      s.closed_at = H.nowIso();
      const rexTabs = REX.closeRunTabs(C.od(s, "rex"));
      if (rexTabs.length) H.pushEvent(s, `closed ${rexTabs.length} Rex tab(s) of the run's lane sessions`);
      H.pushEvent(s, `run closed: ${params.outcome}${s.close_reason ? ` (${s.close_reason})` : ""}`);
      const report = writeReport(s);
      H.saveRun(s);
      C.syncWorkspace(s);
      const runtimeCleanup = s.runtime ? (await Promise.all([s.run_id, ...(s.gate_run_id ? [s.gate_run_id] : [])].map((id) => H.runtimeStore.cleanup(id)))).flat() : [];
      C.cleanupRunBaseWorktrees(s);
      return {
        run_id: s.run_id,
        status: "closed",
        outcome: s.outcome,
        open_risks: RE.openRisks(s),
        report,
        integration_branch: C.multi(s) ? null : s.integration_branch,
        head_sha: C.multi(s) ? null : s.final_head,
        ...(C.multi(s) ? { repos: Object.fromEntries(C.repoIds(s).map((id) => [id, { path: C.repoPath(s, id), integration_branch: C.repoOf(s, id).integration_branch, head_sha: s.final_heads[id] }])) } : {}),
        killed,
        unresolved: s.tasks.filter((t) => t.status !== "done" && t.status !== "skipped").map((t) => `${t.id} [${t.status}] ${t.title}`),
        resolved: s.tasks.filter((t) => t.resolution).map((t) => `${t.id} [${t.status}] ${t.resolution.kind}${t.resolution.by_task ? ` ${t.resolution.by_task}` : ""}${t.resolution.auto ? " (auto)" : ""}: ${t.title}`),
        plan_defects: s.plan_defects ?? [],
        plan_holds: C.planHoldRows(s),
        ...holdPolicyFields(holdPolicyOf(s), s.hold_timeout_sec),
        ...(s.plan_hold_known_issues?.length ? { plan_hold_known_issues: s.plan_hold_known_issues } : {}),
        ready_time: RT.readyBrief(s, { now: H.nowIso() }),
        review_streaks: s.tasks.flatMap((t) => {
          const st = OR.reviewStatus(s, t, C.laneDirOf(s));
          return OR.replanAfterOf(s) && st.max_streak >= OR.replanAfterOf(s) ? [{ task: t.id, max_streak: st.max_streak, ended: t.status === "done" ? "FIXED" : `not FIXED (${t.status})` }] : [];
        }),
        ...(runtimeCleanup.length ? { runtime_cleanup: runtimeCleanup } : {}),
        note: "nothing was pushed; the result is the local integration branch",
      };
    },
  };
  return { implRuntimeTarget: C.implRuntimeTarget, implBaseRuntimeTarget: C.implBaseRuntimeTarget, startDeployment: C.startDeployment };
}
