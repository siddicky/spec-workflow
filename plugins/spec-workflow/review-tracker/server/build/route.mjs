// Routing a wave, and what still blocks a complete close; tool: route_wave.
import * as Orb from "../orbstack.mjs";
import { isDeepStrictEqual } from "node:util";
import { create } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  MAX_CANDIDATES, OPEN_TASK, REPAIR_SOURCES, checkRepo, environmentReceipt, findingOwner, headsSnapshot,
  knownIssuePresent, lastDoneLane, liveAcs, perfCounters, selectWave, taskFindings, taskNum, taskPaths,
  unlanded,
} from "./base.mjs";

export function installRoute(C) {
  const { tools, H } = C;
  // ---------- route_wave ----------

  // Repair work first (a conflicting branch or a failing merged check blocks everything after it), then plan
  // order, then later tasks oldest first: task ids are minted in that order.

  // a blocker the main session can route: an unfinished task, or the open repair of an unmerged one
  const routable = (b) => (!b.unmerged ? b.task_id : b.repair_task && b.repair_status !== "done" ? b.repair_task : null);
  const blockerText = (s, bs) => {
    const plain = bs.filter((b) => !b.unmerged);
    const out = bs.filter((b) => b.unmerged).map((b) =>
      `${b.task_id} is done but its branch has not merged: ${
        s.tasks.find((t) => t.id === b.task_id)?.resolution?.kind === C.ACCEPTED && !b.repair_task
          ? `it was accepted by the operator and lands in the next wave merge (${mergeOnlyCall(s)} opens a merge-only wave for it)`
          : !b.repair_task
          ? `no repair task (it failed to merge without a conflict: see the wave merge's errors); every wave merge retries it, and ${mergeOnlyCall(s)} opens a merge-only wave for that`
          : `waits on ${b.repair_task} (${b.repair_status === "done" ? "done, its branch has not merged" : b.repair_status})`
      }`,
    );
    return [...(plain.length ? [`waits on ${plain.map((b) => `${b.task_id} (${b.status}${b.for ? `; ${b.for} was resolved to it` : ""})`).join(", ")}`] : []), ...out].join("; ");
  };

  // Branches the wave merge holds back: a merge-conflict task for the branch is still open (its repair lane
  // carries the branch in), or the done repair's own branch is held back (its repair conflicted in turn): the
  // original would only conflict again.
  const heldBranches = (s) => {
    const held = new Set(s.tasks.filter((t) => t.conflict_branch && t.status !== "done").map((t) => t.conflict_branch));
    for (let grew = true; grew; ) {
      grew = false;
      for (const r of s.tasks) {
        if (r.source !== "merge-conflict" || r.status !== "done" || held.has(r.conflict_branch)) continue;
        const lane = lastDoneLane(s, r);
        if (lane && lane.merged !== true && held.has(lane.branch)) {
          held.add(r.conflict_branch);
          grew = true;
        }
      }
    }
    return held;
  };
  // Merge order: a repair lane goes before the branch it repairs. The repair merged the original in, so once it
  // lands the original is an ancestor of the head and is recorded as already contained (superseded), instead of
  // being merged first, conflicting again and getting a second merge-conflict task.
  function mergeOrder(s, lanes) {
    const repairs = (l) => lanes.filter((x) => s.tasks.some((t) => t.id === x.task_id && t.source === "merge-conflict" && t.conflict_branch === l.branch));
    const rank = (l, seen = new Set()) => (seen.has(l.id) ? 0 : Math.max(0, ...repairs(l).map((x) => 1 + rank(x, new Set([...seen, l.id])))));
    return lanes.map((l, i) => ({ l, i, r: rank(l) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.l);
  }
  // Done lane branches the next wave merge takes: not merged and not held back. Once a merge is recorded, what is
  // left here failed to merge without a conflict (wave-merge errors[], e.g. a missing branch); every later wave
  // merge retries it, and a merge-only wave (route_wave with candidates []) exists so a retry can always be opened.
  const mergeable = (s) => {
    const held = heldBranches(s);
    return s.lanes.filter((l) => l.status === "done" && !l.merged && !held.has(l.branch));
  };
  const mergeOnlyCall = (s) => `route_wave {"run_id":"${s.run_id}","candidates":[]}`;
  const laneList = (ls) => ls.map((l) => `${l.id} (${l.task_id})`).join(", ");
  const acceptedLanding = (ls) => `accepted by the operator at ${ls.map((l) => String(l.accepted_head).slice(0, 10)).join(", ")}: it lands in the next merge`;
  const lastMergeError = (s, l) => {
    for (const w of [...s.waves].reverse()) {
      const e = (w.merge?.errors ?? []).find((x) => x.branch === l.branch);
      if (e) return e.error ?? null;
    }
    return null;
  };

  const openTasks = (s) => s.tasks.filter((t) => OPEN_TASK.has(t.status));
  // Why the run has not been verified in its current state, or null: the changes (stamp) the latest recorded merge
  // did not run with, in words. Asked between waves (the latest wave has its merge and gate) or before the first.
  const unverifiedWhy = (s) => {
    if (!s.waves.length && !openTasks(s).length) return "every task was resolved before any wave ran";
    const late = C.unverified(s);
    if (!late.length) return null;
    const m = C.lastMerge(s);
    const when = m ? `after the wave ${m.n} merge was assigned` : "before any merge ran";
    const res = C.uniq(late.filter((c) => c.kind === "resolved").map((c) => c.task));
    return [...(res.length ? [`${res.join(", ")} ${res.length === 1 ? "was" : "were"} resolved ${when}`] : []), ...late.filter((c) => c.kind !== "resolved").map((c) => `${c.what} ${when}`)].join("; ");
  };
  // What route_wave with no candidates would open, or null when a wave without lanes has nothing to do:
  //   retry   done branches waiting to merge (they failed to merge without a conflict)
  //   verify  no task is open and the run is unverified (unverifiedWhy): the wave's merge runs Verification, the
  //           merge checks and the acceptance checks held by done tasks and by the run, and its gate is recorded
  //           like any other. Without it a run whose tasks were all resolved could neither verify nor complete.
  //           While a task is open the wave that routes it verifies instead (routeCall).
  // route_wave, impl_status.next and close_impl_run all ask here, so the hint always names a call that is accepted.
  const emptyWave = (s) => {
    const retry = mergeable(s);
    const verify = openTasks(s).length ? null : unverifiedWhy(s);
    return retry.length || verify ? { retry, verify } : null;
  };
  // The dependencies of a task that have not landed (unlanded); `for` names the dependency this one replaced when
  // that task was closed in its favour (depends_via, kept by closeTask for this message only).
  const blockersOf = (s, t) =>
    (t.depends_on ?? []).flatMap((id) => {
      const d = s.tasks.find((x) => x.id === id);
      const b = d ? unlanded(s, d) : { task_id: id, status: "unknown task" };
      const was = t.depends_via?.[id];
      return b ? [was && !b.unmerged ? { ...b, for: was } : b] : [];
    });
  // The exact route_wave call that starts work now: every task that can be routed and waits on nothing, repair
  // tasks first (the server picks up to max_lanes and defers the rest). null when no open task can start.
  const routeCall = (s) => {
    const ready = s.tasks
      .filter((t) => (t.status === "pending" || t.status === "returned") && !blockersOf(s, t).length)
      .sort((a, b) => (REPAIR_SOURCES.has(b.source) ? 1 : 0) - (REPAIR_SOURCES.has(a.source) ? 1 : 0) || taskNum(a) - taskNum(b))
      .slice(0, MAX_CANDIDATES);
    return ready.length ? `route_wave ${JSON.stringify({ run_id: s.run_id, candidates: ready.map((t) => ({ task_id: t.id })) })}` : null;
  };
  // Why `complete` cannot be accepted now, most pressing first (empty: it can). close_impl_run and impl_status.next
  // both ask here, so the hint offers `complete` exactly when the close accepts it. A change the latest recorded
  // merge did not run with refuses it whatever else is open; so does any open task (its work, checks or findings
  // are still owed: route it, or resolve_task it).
  // `git show <sha>:<file>` of a full commit sha is content-addressed: its text never changes, so a success is kept
  // (bounded, per repo path). A failure is not kept: the commit may arrive later. The git test seam is never cached.
  const showCache = new Map();
  const SHOW_CACHE_MAX = 256;
  const showAtHead = (repo, head, file) => {
    const key = !H.git && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head) ? `${repo}\0${head}:${file}` : null;
    if (key !== null && showCache.has(key)) return showCache.get(key);
    perfCounters.knownIssueShow++;
    const text = C.git(repo, ["show", `${head}:${file}`], { allowFail: true });
    if (key !== null && text !== null && text !== undefined) {
      if (showCache.size >= SHOW_CACHE_MAX) showCache.delete(showCache.keys().next().value);
      showCache.set(key, text);
    }
    return text;
  };
  function knownIssueBlockers(s, wave) {
    return (s.deferred_known_issues ?? []).flatMap((entry) => {
      const head = C.mergedHead(s, wave, entry.repo);
      const text = head && showAtHead(C.repoPath(s, entry.repo), head, entry.file);
      return knownIssuePresent(text, entry.known_issue_id) ? [] : [
        `${entry.finding_id} is deferred as ${entry.known_issue_id}, but ${entry.file} has no matching row on the merged revision`,
      ];
    });
  }

  // One line per Verification obligation that is neither verified nor waived, naming its claim and disposition. A pending
  // one that lacks only its receipt carries the receipt refusal itself, so it says what to run.
  const obligationBlockers = (s) => C.verificationDispositions(s).filter((o) => o.disposition !== "verified" && o.disposition !== "waived").map((o) => {
    let reason = o.reason;
    if (o.disposition === "pending" && /no verified receipt/.test(reason ?? "")) {
      try { C.requireRuntimeClaims(s, C.implRuntimeTarget(s), [o.claim]); } catch (err) { reason = err.message; }
    }
    return `Verification obligation ${o.claim} (\`${o.cmd}\`) is ${o.disposition}${reason ? `: ${reason}` : ""}`;
  });
  // Inside one read-only call (impl_status, nextHints) the blockers are computed once: close_impl_run and the hints ask
  // the same question about the same unchanged run, and each ask costs a fingerprint and a receipt read per target.
  const completeBlockers = (s) => {
    const memo = C.scopeFor(s);
    if (memo?.blockers) return [...memo.blockers];
    perfCounters.completeBlockers++;
    const changeErr = C.openContractChangeError(s);
    const early = earlyCompleteBlocker(s);
    const contractLine = C.contractBlocker(s);
    const out = changeErr
      ? [changeErr, ...(early ? [early] : []), ...obligationBlockers(s), ...(contractLine ? [contractLine] : [])]
      : early
        ? [early, ...obligationBlockers(s), ...(contractLine ? [contractLine] : [])]
        : mainCompleteBlockers(s, contractLine);
    if (memo) memo.blockers = out;
    return [...out];
  };
  const earlyCompleteBlocker = (s) => {
    const w = C.curWave(s);
    if (C.openRemoteHolds(s).length) return "publication evidence held — resolve_remote_hold";
    if (w && (!w.merge || !w.gate)) return "the latest wave has no recorded merge and gate";
    const open = openTasks(s);
    const why = unverifiedWhy(s);
    if (why)
      return `${why}, so the run has not been verified in its current state — ${
        open.length ? `route the open tasks (${routeCall(s) ?? "impl_status next[] names the call"}): their wave's merge runs the checks` : `${mergeOnlyCall(s)} opens a verification wave (its merge runs the checks; then its gate)`
      }`;
    if (!w) return "the latest wave has no recorded merge and gate";
    return null;
  };
  // environmentReceipt of a check row, once per (cwd, path_env, setup commands) within a call: rows of one merge share them
  const environmentReceiptOnce = (s, cwd, setup) => {
    const memo = C.scopeFor(s);
    const key = memo ? JSON.stringify([cwd, s.path_env, setup]) : null;
    if (key !== null && memo.env.has(key)) return memo.env.get(key);
    perfCounters.environmentReceipt++;
    const value = environmentReceipt(cwd, s.path_env, setup);
    if (key !== null) memo.env.set(key, value);
    return value;
  };
  // What moved under the latest merge's checks since they ran: its integration head, or the environment of a check.
  const staleReceipts = (s, w) => {
    const out = [];
    const currentHeads = Object.fromEntries(C.repoIds(s).map((id) => [id, C.git(C.repoPath(s, id), ["rev-parse", C.repoOf(s, id).integration_branch], { allowFail: true })]));
    const currentRevision = C.multi(s) ? headsSnapshot(currentHeads) : Object.values(currentHeads)[0];
    if (w.merge.check_contract_version === 1 && w.merge.head_sha !== currentRevision) out.push("verification receipt is stale: integration revision changed; retry_wave_verification");
    for (const c of [...(w.merge.verification ?? []), ...(w.merge.merge_checks ?? []), ...(w.merge.local_checks ?? [])]) {
      const env = C.envOf(s, c);
      if (env && environmentReceipt && env.fingerprint !== environmentReceiptOnce(s, c.cwd, C.multi(s) && !checkRepo(c.cmd) ? C.repoIds(s).flatMap((id) => C.repoOf(s, id).setup_cmds ?? []) : C.repoOf(s, checkRepo(c.cmd)).setup_cmds ?? []).fingerprint) out.push("verification environment changed; retry_wave_verification");
    }
    return out;
  };
  const mainCompleteBlockers = (s, contractLine = C.contractBlocker(s)) => {
    const w = C.curWave(s);
    const open = openTasks(s);
    const out = [];
    out.push(...staleReceipts(s, w));
    out.push(...obligationBlockers(s));
    if (contractLine) out.push(contractLine);
    if (s.runtime && w.merge.all_checks_passed && !w.merge.conflicts.length && !w.merge.errors?.length) {
      try {
        const obligationClaims = new Set((s.verification_obligations ?? []).map((o) => o.claim));
        const claims = [...new Set([...Orb.runtimeClaims(liveAcs(s), [...liveAcs(s), ...s.verification]), ...(s.manual_verification ?? []), ...Object.keys(w.merge.runtime_evidence ?? {}), ...C.finalManualClaims(s), ...C.uncheckedPlanSteps(s).map((task) => task.id)])]
          .filter((claim) => !obligationClaims.has(claim));
        C.requireRuntimeClaims(s, C.implRuntimeTarget(s), claims);
      } catch (err) { out.push(err.message); }
    }
    if (!w.merge.all_checks_passed) out.push("the latest merge has failing checks");
    if (w.merge.conflicts.length || (w.merge.errors ?? []).length) out.push("the latest merge had conflicts or errors");
    if (!s.proposal_gate) out.push(...knownIssueBlockers(s, w));
    if (w.gate.status !== "OPEN") out.push(`the latest gate cycle is ${w.gate.status}, not OPEN`);
    const deferredNow = w.merge.deferred_merge_checks ?? [];
    if (deferredNow.length) out.push(`the latest merge skipped the checks of ACs whose steps have not landed: ${deferredNow.map((c) => c.ac).join(", ")}`);
    const inFlight = s.lanes.filter((l) => l.status === "running" || l.status === "checking" || l.status === "attesting" || l.status === "held");
    if (inFlight.length) out.push(`lanes still in flight: ${inFlight.map((l) => l.id).join(", ")}`);
    if (open.length) out.push(`${open.length} task(s) are still open (${open.slice(0, 8).map((t) => `${t.id} ${t.status}`).join(", ")}${open.length > 8 ? ", ..." : ""}): route them, or resolve_task what will not run`);
    return out;
  };

  // A wave with no lanes (route_wave with candidates []): its merge retries the branches waiting to merge and, when
  // no task is open, verifies the run. It is a normal wave: it counts against wave_cap and is merged, then gated.
  // A retry that fails again leaves the branch mergeable, so the same call opens the next one (until wave_cap).
  function mergeOnlyWave(s) {
    const ew = emptyWave(s);
    if (!ew) {
      const open = openTasks(s);
      refuse("route_wave.empty_wave_has_no_work",
        open.length
          ? `candidates is empty, but no done branch is waiting to merge and ${open.length} task(s) are still open (${open.slice(0, 8).map((t) => `${t.id} ${t.status}`).join(", ")}${open.length > 8 ? ", ..." : ""}): an empty list opens a wave without lanes, to retry a branch that failed to merge without a conflict or, once no task is open, to verify the resolved tasks. Route task ids instead (impl_status lists the tasks), or resolve_task what will not run`
          : "candidates is empty, but a wave without lanes has nothing to do: no done branch is waiting to merge, no task is open, and the latest merge ran with every resolution in place. impl_status next[] names the call (close_impl_run, or what the latest merge or gate still needs)",
      );
    }
    const { retry, verify } = ew;
    const waveN = s.wave + 1;
    const { base, bases } = C.routedFrom(s);
    s.wave = waveN;
    s.cycle = waveN;
    const retrying = retry.map((l) => ({ lane_id: l.id, task_id: l.task_id, branch: l.branch, last_error: lastMergeError(s, l) }));
    create("wave_merge", "routed", { s, retry, verify });
    create("wave_gate", "unopened");
    s.waves.push({
      n: waveN,
      base_sha: base,
      ...(bases ? { bases } : {}),
      task_ids: [],
      route: { qset: "rules-v1", model: "rules-v1", merge_only: true, retrying: retry.map((l) => l.id), ...(verify ? { verify } : {}), candidates: [], conflicts: [], picked: [] },
      lanes: [],
      merge: null,
      gate: null,
      started_at: H.nowIso(),
    });
    H.pushEvent(s, `wave ${waveN} routed: merge-only${retry.length ? `, retrying ${laneList(retry)}` : ""}${verify ? `, verifying (${verify})` : ""}`);
    H.saveRun(s);
    return {
      routed: true,
      merge_only: true,
      wave: waveN,
      base_sha: base,
      ...(bases ? { bases } : {}),
      picked: [],
      retrying,
      deferred: [],
      conflicts: [],
      reasons: {},
      verify: verify ?? null,
      note: verify
        ? `verification wave ${waveN}: no task is left to run (${verify}). Call assign_wave_merge now: its merge ${retry.length ? `retries ${laneList(retry)} and` : "lands nothing new and"} runs Verification, the merge checks and the acceptance checks of done and resolved tasks on the integration head. Launch its command, record_wave_merge, then open_wave_gate and record_wave_gate as for any wave (a wave that landed nothing and has no carried finding needs no review lanes: open_wave_gate says so), then follow impl_status next[]`
        : `merge-only wave ${waveN}: no lanes to run. Call assign_wave_merge now (its merge retries ${laneList(retry)}), launch its command, record_wave_merge, then open_wave_gate and record_wave_gate as for any wave. If a branch fails again, fix the cause from that merge's errors and ${mergeOnlyCall(s)} again`,
    };
  }

  // covers_findings of a {new} proposal (a bundle): known gate findings. Each finding has at most one owner
  // (findingOwner). An open gate-finding task whose findings all fall inside the bundle is taken over (returned for
  // the caller to close in favour of the new task once it exists); an open owner that also covers other findings,
  // is not a gate-finding task (a task that took the finding over, another bundle proposal) or has a lane in flight
  // is refused rather than split or doubled. An unowned finding and one whose owner is done are simply taken.
  function coversCheck(s, ids, i) {
    if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== "string" || !/^F-\d+$/.test(x)) || new Set(ids).size !== ids.length)
      refuse("route_wave.covers_findings_malformed", `candidate ${i}: new.covers_findings must be a non-empty array of distinct finding ids (F-NNN)`);
    if (!s.gate_run_id) refuse("route_wave.covers_findings_without_gate", `candidate ${i}: covers_findings names gate findings, but this run has no gate run yet`);
    const gs = H.loadRun(s.gate_run_id);
    const missing = ids.filter((id) => !gs.findings.some((f) => f.id === id));
    if (missing.length) refuse("route_wave.covers_unknown_finding", `candidate ${i}: unknown finding(s) ${missing.join(", ")} in gate run ${s.gate_run_id}`);
    const out = [];
    for (const id of ids) {
      const t = findingOwner(s, id);
      if (!t || !OPEN_TASK.has(t.status) || out.includes(t)) continue;
      const cov = taskFindings(t);
      if (t.status === "active") refuse("route_wave.covered_task_in_flight", `candidate ${i}: ${t.id} already covers ${cov.join(", ")} and has a lane in flight — let it finish or reset_lane + resolve_task it first`);
      const outside = cov.filter((x) => !ids.includes(x));
      if (outside.length || t.source !== "gate-finding")
        refuse("route_wave.covered_task_partly",
          `candidate ${i}: open task ${t.id} covers ${cov.join(", ")}${outside.length ? ` (also ${outside.join(", ")}, outside this bundle)` : ""}${t.inherited_findings?.[id] ? ` (it took ${id} over from ${t.inherited_findings[id]})` : ""} — ${
            t.source !== "gate-finding" ? `it already answers for ${id}: leave ${id} out, or resolve_task ${t.id} first` : `add its findings to covers_findings, or resolve_task ${t.id} first`
          }`,
        );
      out.push(t);
    }
    return out;
  }

  function proposalEvidence(s, wave, proposal, i) {
    const { covers_findings: findings, failed_check: failed, operator_decision: decision } = proposal;
    const label = `candidate ${i}`;
    if ([findings, failed, decision].filter((value) => value !== undefined).length !== 1)
      refuse("route_wave.proposal_without_evidence", `${label}: give exactly one of covers_findings, failed_check, or operator_decision; defer optional findings as known issues`);

    if (findings !== undefined) {
      const gate = H.loadRun(s.gate_run_id, { kind: "review" });
      const ids = (items) => new Set((items ?? []).map((item) => item.match(/^F-\d+/)?.[0]));
      const recorded = ids(wave?.gate?.unresolved);
      const current = ids(H.computeGate(gate).unresolved_must_fix);
      for (const id of findings) {
        if (!recorded.has(id) || !current.has(id))
          refuse("route_wave.proposal_finding_not_adopted", `${label}: ${id} is not an unresolved adopted Must Fix`);
      }
      return {};
    }

    if (decision !== undefined) {
      if (s.unattended) refuse("route_wave.proposal_decision_unattended", `${label}: record new operator decisions in an attended session`);
      if (!C.isObject(decision)) refuse("route_wave.proposal_decision_malformed", `${label}: operator_decision must be an object`);
      H.requireString(decision.decision_ref, "operator_decision.decision_ref", { max: 500 });
      H.requireString(decision.reason, "operator_decision.reason", { max: 2000 });
      return { key: `operator:${decision.decision_ref}` };
    }

    if (!C.isObject(failed)) refuse("route_wave.proposal_check_malformed", `${label}: failed_check must be an object`);
    H.requireString(failed.claim, "failed_check.claim", { max: 300 });
    H.requireString(failed.revision, "failed_check.revision", { max: 2000 });
    if (!wave?.merge || wave.merge.head_sha !== failed.revision || unverifiedWhy(s))
      refuse("route_wave.proposal_check_not_latest", `${label}: failed_check must name the latest recorded merge revision for the current run state`);
    const heads = Object.fromEntries(C.repoIds(s).map((id) =>
      [id, C.git(C.repoPath(s, id), ["rev-parse", C.repoOf(s, id).integration_branch], { allowFail: true })]));
    if ((C.multi(s) ? headsSnapshot(heads) : heads[C.SOLO]) !== failed.revision)
      refuse("route_wave.proposal_check_stale", `${label}: failed_check evidence is stale; the integration revision changed`);

    if (wave.verification_retry) refuse("route_wave.proposal_retry_first", `${label}: retry_wave_verification before proposing a repair`,
      { tool: "retry_wave_verification", args: { run_id: s.run_id } });

    const matches = (wave.merge.failed_approved_checks ?? []).filter((check) =>
      check.claim === failed.claim && (!C.multi(s) || checkRepo(check.cmd) === proposal.repo));
    if (matches.length !== 1)
      refuse("route_wave.proposal_check_unknown", `${label}: ${failed.claim} must identify one failed approved check in this repo on that revision`);
    const check = matches[0];
    const owner = openTasks(s).find((task) => task.container_claim === failed.claim || (task.local_checks ?? []).some(({ cmd }) => cmd === check.cmd));
    if (owner) refuse("route_wave.proposal_check_has_repair", `${label}: route existing repair ${owner.id} for ${failed.claim}`);
    return { key: `check:${failed.revision}:${check.cmd}`, check };
  }

  tools.route_wave = {
    description:
      "Route the next wave by rules (no model call). New runs require proposals backed by unresolved adopted Must Fixes, a current failed approved check, or an explicit attended operator decision. Candidates are existing task_ids or {new:{title, plan_step?, ac_refs, rationale, depends_on?, covers_findings?}} (persisted as proposed tasks first; covers_findings makes the proposal a bundle of gate findings: it becomes their one owner, an open gate-finding task it fully covers is closed in its favour (superseded_by: findings, finding checks and dependents handed over), a finding whose owner is done or that nobody owns is taken; refused when a finding is named by two proposals, or is owned by an open task that covers more than the bundle, is not a gate-finding task (it took the finding over, or is another bundle) or has a lane in flight. depends_on may not name a closed (resolved) task: the refusal names the task that carries its work now). Order: repair tasks (merge-conflict, verification) first, then by task id (plan order, then oldest first). Per candidate in that order: not_ready while any depends_on task has not landed on the integration branch (lanes start from its head): landed = done with no lane, or done with its lane merged, or done with a merge-conflict task for its branch that is itself done and merged, or closed by the gate without a lane; a dependency that was closed by resolve_task no longer appears: the candidate depends on the task it was closed in favour of instead (superseded_by / landed_by; waits_on entry {task_id, status, for: <the dependency it replaced>}), or on nothing more when it was resolved on_base or waived. A done task whose branch conflicted or failed to merge still blocks: its waits_on entry is {task_id, status: done, unmerged: true, repair_task, repair_status} (repair_task = the merge-conflict task to finish first; null when the branch failed to merge without a conflict: every wave merge retries it, and candidates [] opens a merge-only wave for that); other entries are {task_id, status}. The reason names each blocker. deferred_cap once max_lanes are picked; deferred_conflict when it declares a file path (backticked in its step text) that a picked candidate also declares; else picked. If nothing is ready, no wave is opened: routed:false with a blocked list (task_id, waits_on) and a note naming what to route (unfinished blockers, or the repair tasks of unmerged ones, or the merge-only call); routed:false means do not merge. candidates [] opens a wave without lanes (merge-only), allowed in two cases: (1) a done lane branch is waiting to merge (not merged, no open merge-conflict task for it: in practice one that failed to merge without a conflict), which its merge retries; (2) no task is open and the run is unverified: every task was resolved before any wave ran, or something changed after the latest merge was assigned (a task was resolved, a regression check was added: impl_status.unverified lists it) (verification wave; while a task is open, the wave that routes it verifies instead). Otherwise it is refused, saying which holds. It returns routed:true, merge_only:true, picked [], retrying [{lane_id, task_id, branch, last_error}], verify (why it verifies, else null); then assign_wave_merge (its merge retries those branches and runs Verification, the merge checks and the acceptance checks held by done tasks and by the run), record_wave_merge, open_wave_gate (no review when the merge landed nothing and no finding is carried), record_wave_gate as for any wave (it counts against wave_cap). The previous wave must have its merge and gate recorded. Returns routed, merge_only, the wave, picked task ids and a reason per candidate.",
    schema: {
      type: "object",
      required: ["run_id", "candidates"],
      properties: {
        run_id: { type: "string" },
        candidates: {
          type: "array",
          minItems: 0,
          maxItems: MAX_CANDIDATES,
          description: "task ids and proposals to route; [] opens a wave without lanes: it retries the done branches still waiting to merge and, when no task is open, verifies the resolved tasks",
          items: {
            anyOf: [
              { type: "string", description: "a bare task id, the same as {task_id}" },
              { type: "object", required: ["task_id"], properties: { task_id: { type: "string" }, repo: { type: "string", description: "workspace run: binds a task that has no repo yet (a gate-finding task whose repo could not be told) to this repo alias" } } },
              {
                type: "object",
                required: ["new"],
                properties: {
                  new: {
                    type: "object",
                    required: ["title", "ac_refs", "rationale"],
                    properties: {
                      title: { type: "string" },
                      plan_step: { type: "string" },
                      repo: { type: "string", description: "workspace run (required there): the repo alias the task changes" },
                      ac_refs: { type: "array", items: { type: "string" } },
                      rationale: { type: "string", description: "the task's step text; backticked file paths in it keep other lanes off those files" },
                      depends_on: { type: "array", items: { type: "string" }, description: "existing task ids, open or done (not closed by resolve_task), whose work must be on the integration branch before this task can start. A dependency on a task this proposal supersedes through covers_findings is dropped" },
                      failed_check: {
                        type: "object", required: ["claim", "revision"],
                        properties: { claim: { type: "string" }, revision: { type: "string" } },
                        description: "a failed approved claim from impl_status.waves[].merge.failed_approved_checks on the latest merged revision",
                      },
                      operator_decision: {
                        type: "object", required: ["decision_ref", "reason"],
                        properties: { decision_ref: { type: "string" }, reason: { type: "string" } },
                        description: "explicit operator authorization for this task, captured in an attended session; use a distinct reference for each decision",
                      },
                      covers_findings: {
                        type: "array",
                        items: { type: "string" },
                        description: "gate finding ids (F-NNN) this task fixes together (a bundle): it becomes their single owner. Open gate-finding tasks whose findings all fall inside it are closed superseded_by the new task (their finding checks move to it); once it is attested FIXED each finding is carried like a landed gate finding",
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      },
    },
    async run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      C.noAbort(s);
      C.noPause(s);
      if (C.syncContractDrift(s)) H.saveRun(s);
      C.requireNoOpenContractChanges(s);
      const prev = C.curWave(s);
      if (prev && (!prev.merge || !prev.gate))
        refuse("route_wave.previous_wave_open", `wave ${prev.n} is not finished (merge ${prev.merge ? "recorded" : "pending"}, gate ${prev.gate ? "recorded" : "pending"})`);
      if (s.wave >= s.wave_cap) refuse("route_wave.wave_cap", `wave cap ${s.wave_cap} reached — close_impl_run outcome=wave_cap`);
      if (!Array.isArray(params.candidates) || params.candidates.length > MAX_CANDIDATES)
        refuse("route_wave.candidates_malformed", `candidates must be an array of 0..${MAX_CANDIDATES} entries ([] opens a wave without lanes: a merge retry or a verification wave)`);
      // a bare task id is the same candidate as {task_id}
      params = { ...params, candidates: params.candidates.map((c) => (typeof c === "string" ? { task_id: c } : c)) };
      if (!params.candidates.length) return mergeOnlyWave(s);

      // validate everything before persisting anything
      const seen = new Set();
      const proposalKeys = new Set();
      const plan = params.candidates.map((c, i) => {
        if (!c || typeof c !== "object") refuse("route_wave.candidate_not_object", `candidate ${i} must be an object`);
        if (c.task_id !== undefined) {
          const t = C.taskOf(s, c.task_id);
          if (seen.has(t.id)) refuse("route_wave.candidate_twice", `candidate ${t.id} listed twice`);
          seen.add(t.id);
          if (t.status === "active") refuse("route_wave.candidate_in_flight", `${t.id} has an active lane — finish or reset it first`);
          if (t.status === "done" || t.status === "skipped") refuse("route_wave.candidate_closed", `${t.id} is already ${t.status}`);
          if (c.repo !== undefined) {
            if (!C.multi(s)) refuse("route_wave.candidate_repo_single", `candidate ${i}: repo applies to a workspace run only`);
            if (!C.repoIds(s).includes(c.repo)) refuse("route_wave.candidate_repo_unknown", `candidate ${i}: "${c.repo}" is not a repo of this run (${C.repoIds(s).join(", ")})`);
            if (t.repo && t.repo !== c.repo) refuse("route_wave.candidate_repo_fixed", `${t.id} is bound to ${t.repo}; a task's repo does not change`);
          } else if (C.multi(s) && !t.repo)
            refuse("route_wave.candidate_repo_missing", `${t.id} has no repo (its finding did not say where the fix goes): route it as {"task_id":"${t.id}","repo":"<alias>"} (repos: ${C.repoIds(s).join(", ")})`);
          return { task: t, repo: c.repo };
        }
        const n = c.new;
        if (!n || typeof n !== "object") refuse("route_wave.candidate_empty", `candidate ${i} needs task_id or new`);
        H.requireString(n.title, "new.title", { max: 300 });
        H.requireString(n.rationale, "new.rationale", { max: 4000 });
        if (C.multi(s) && (typeof n.repo !== "string" || !C.repoIds(s).includes(n.repo))) refuse("route_wave.new_repo_missing", `candidate ${i}: new.repo must name the repo the task changes (${C.repoIds(s).join(", ")})`);
        if (!C.multi(s) && n.repo !== undefined) refuse("route_wave.new_repo_single", `candidate ${i}: new.repo applies to a workspace run only`);
        if (!Array.isArray(n.ac_refs)) refuse("route_wave.new_ac_refs_malformed", "new.ac_refs must be an array of AC ids");
        const known = new Set(s.acs.map((a) => a.ac));
        for (const r of n.ac_refs) if (!known.has(r)) refuse("route_wave.new_ac_unknown", `new.ac_refs: unknown AC "${r}" (known: ${[...known].join(", ")})`);
        if (s.proposal_gate) {
          const prior = s.tasks.find((task) => isDeepStrictEqual(task.proposal, n));
          if (prior) {
            if (prior.status !== "pending" && prior.status !== "returned")
              refuse("route_wave.new_already_created", `candidate ${i}: this proposal already created ${prior.id} (${prior.status})`);
            if (seen.has(prior.id)) refuse("route_wave.new_twice", `candidate ${prior.id} listed twice`);
            seen.add(prior.id);
            return { task: prior };
          }
        }
        if (n.depends_on !== undefined) {
          if (!Array.isArray(n.depends_on) || n.depends_on.some((d) => typeof d !== "string")) refuse("route_wave.new_depends_malformed", "new.depends_on must be an array of task ids");
          for (const d of n.depends_on) {
            const dt = C.taskOf(s, d);
            if (!C.isClosed(dt)) continue;
            // a closed task holds nothing, so nothing can wait on it; say where its work went (the record, for the message)
            const r = dt.resolution;
            const now = r?.held_by;
            refuse("route_wave.new_depends_on_closed",
              `candidate ${i}: new.depends_on names ${d}, which is closed (${r?.kind ?? "skipped"}${r?.by_task ? ` ${r.by_task}` : ""}) and cannot be waited on — ${
                now && now !== C.RUN && now !== C.WAIVED ? `depend on ${now}, which carries its work now` : "leave it out: nothing more will land for it"
              }`,
            );
          }
        }
        const supersedes = n.covers_findings === undefined ? [] : coversCheck(s, n.covers_findings, i);
        const evidence = s.proposal_gate ? proposalEvidence(s, prev, n, i) : {};
        if (evidence.key) {
          if (proposalKeys.has(evidence.key) || s.tasks.some((task) => task.proposal_key === evidence.key))
            refuse("route_wave.new_authorization_used", `candidate ${i}: this proposal authorization already has a task`);
          proposalKeys.add(evidence.key);
        }
        if (s.proposal_gate && n.covers_findings?.length === 1 && supersedes.length)
          refuse("route_wave.new_has_repair", `candidate ${i}: route existing repair ${supersedes[0].id} or bundle related Must Fixes`);
        return { fresh: n, supersedes, evidence };
      });
      // one finding, one proposal: coversCheck ran against the state before any proposal exists, so two proposals
      // naming the same finding would both pass it and leave two open tasks for it (and two claims on one task to supersede)
      const owner = new Map();
      plan.forEach((p, i) => {
        for (const id of p.fresh?.covers_findings ?? []) {
          if (owner.has(id)) {
            const j = owner.get(id);
            refuse("route_wave.finding_in_two_proposals", `finding ${id} is covered by two proposals in this call (candidate ${j} "${String(plan[j].fresh.title).slice(0, 60)}" and candidate ${i} "${String(p.fresh.title).slice(0, 60)}"): give it to one proposal`);
          }
          owner.set(id, i);
        }
      });
      // a task a bundle proposal takes over cannot also run as its own candidate
      const both = plan.flatMap((p) => p.supersedes ?? []).filter((t) => seen.has(t.id));
      if (both.length) refuse("route_wave.task_and_its_bundle", `${both.map((t) => t.id).join(", ")} would be superseded by a covers_findings proposal in the same call — list either the proposal or the task`);
      const cands = plan.map((p) => {
        if (p.task) {
          if (p.repo && !p.task.repo) {
            p.task.repo = p.repo;
            C.note(p.task, s.wave + 1, `bound to repo ${p.repo} by route_wave`);
          }
          return p.task;
        }
        const n = p.fresh;
        const checks = n.ac_refs.flatMap((r) => {
          const a = s.acs.find((x) => x.ac === r);
          return a?.check && (!C.multi(s) || checkRepo(a.check.cmd) === n.repo) ? [{ ac: r, cmd: a.check.cmd }] : [];
        });
        if (p.evidence.check) {
          const { claim, container_only, ...check } = p.evidence.check;
          // a claim without a host check has no command a lane could run
          if (!container_only && !checks.some(({ cmd }) => cmd === check.cmd)) checks.push(check);
        }
        const t = C.addTask(s, {
          title: n.title,
          plan_step: n.plan_step ? String(n.plan_step) : null,
          step_text: n.rationale,
          depends_on: [...new Set(n.depends_on ?? [])],
          ac_refs: n.ac_refs,
          // a lane runs only checks of its own repo (a workspace run): an AC checked in another repo stays a merge-time check
          local_checks: checks,
          ...(s.proposal_gate ? { proposal: n } : {}),
          ...(p.evidence.key ? { proposal_key: p.evidence.key } : {}),
          attest_only: checks.length === 0,
          source: "proposed",
          ...(C.multi(s) ? { repo: n.repo } : {}),
        });
        C.note(t, s.wave + 1, `proposed by the main session${n.covers_findings?.length ? `, covering ${n.covers_findings.join(", ")}` : ""}`);
        // an open gate-finding task the bundle fully covers is closed in its favour: its findings, their checks (the
        // bundle runs them and, once FIXED, keeps them as regression checks) and its dependents are handed over
        for (const old of p.supersedes) {
          C.closeTask(s, old, { kind: "superseded_by", by: t, reason: `bundled into ${t.id} (covers_findings ${n.covers_findings.join(", ")})`, auto: true, wave: s.wave + 1, covers: n.covers_findings });
          C.note(old, s.wave + 1, `superseded by ${t.id}, which covers its finding(s)`);
        }
        // every finding it names is the proposal's from here on: taken from a done owner, picked up unowned, or
        // already handed over above. It owns them in its own right (no "took over from")
        for (const id of n.covers_findings ?? []) {
          const prev = findingOwner(s, id);
          if (prev && prev !== t) C.note(prev, s.wave + 1, `${id} was taken over by ${t.id} (covers_findings)`);
          C.giveFinding(s, id, t);
        }
        delete t.inherited_findings;
        return t;
      });
      H.saveRun(s); // proposals survive a refused or blocked routing (F-008)

      const waveN = s.wave + 1;
      const { base, bases } = C.routedFrom(s);
      const { rows, picked, clashes, reasons } = selectWave(cands, {
        maxLanes: s.max_lanes,
        pathsOf: (task) => [
          ...taskPaths(task),
          ...(task.protected_edits ?? []).filter((edit) => edit.base_sha === (bases?.[C.taskRepo(s, task)] ?? base)).map((edit) => edit.path),
        ].map((file) => C.multi(s) ? `${C.taskRepo(s, task)}:${file}` : file),
        blockersOf: (task) => blockersOf(s, task),
        blockerText: (blockers) => blockerText(s, blockers),
      });

      // nothing can start: opening a wave would only burn one against wave_cap, so none is opened
      if (!picked.length) {
        const blocked = rows.map((r) => ({ task_id: r.task.id, waits_on: r.blockers ?? [] }));
        const all = blocked.flatMap((b) => b.waits_on);
        const blockerIds = [...new Set(all.map(routable).filter(Boolean))];
        const merging = [...new Set(all.filter((w) => !routable(w)).map((w) => w.task_id))];
        const retry = mergeable(s);
        H.pushEvent(s, `route_wave: nothing ready, no wave opened (blocked: ${blocked.map((b) => `${b.task_id} on ${b.waits_on.map((w) => w.task_id).join("+")}`).join(", ")})`);
        H.saveRun(s);
        return {
          routed: false,
          wave: null,
          picked: [],
          blocked,
          reasons,
          note: [
            "no wave opened: every candidate waits on a dependency whose work is not on the integration branch yet. This is NOT an empty wave (do not assign_wave_merge).",
            ...(blockerIds.length ? [`Propose the blockers as candidates (route_wave with ${blockerIds.join(", ")}) or settle them, then route again.`] : []),
            ...(merging.length
              ? [
                  ...(retry.some((l) => l.accepted) ? [`${laneList(retry.filter((l) => l.accepted))}: accepted by the operator; ${mergeOnlyCall(s)} opens a merge-only wave whose merge lands it.`] : []),
                  ...(retry.some((l) => !l.accepted) ? [
                    `${merging.join(", ")}: done, but the branch has not merged and no repair task is open (it failed to merge without a conflict: see the last wave merge's errors).`,
                    `Fix the cause, then ${mergeOnlyCall(s)} opens a merge-only wave whose merge retries ${laneList(retry.filter((l) => !l.accepted))}.`,
                  ] : []),
                ]
              : []),
          ].join(" "),
        };
      }

      s.wave = waveN;
      s.cycle = waveN;
      const wave = {
        n: waveN,
        base_sha: base,
        ...(bases ? { bases } : {}),
        task_ids: picked.map((r) => r.task.id),
        route: {
          qset: "rules-v1",
          model: "rules-v1",
          candidates: rows.map((r) => ({ task_id: r.task.id, outcome: r.outcome, reason: r.reason, ...(r.blockers ? { waits_on: r.blockers } : {}) })),
          conflicts: clashes,
          picked: picked.map((r) => r.task.id),
        },
        lanes: [],
        merge: null,
        gate: null,
        started_at: H.nowIso(),
      };
      create("wave_merge", "routed", { s, picked });
      create("wave_gate", "unopened");
      s.waves.push(wave);
      H.pushEvent(s, `wave ${waveN} routed: picked ${wave.task_ids.join(", ")}`);
      H.saveRun(s);
      return {
        routed: true,
        merge_only: false,
        wave: waveN,
        base_sha: base,
        ...(bases ? { bases } : {}),
        picked: wave.task_ids,
        deferred: rows.filter((r) => r.outcome !== "picked").map((r) => r.task.id),
        conflicts: clashes,
        reasons,
        note: "assign_lane_iteration per picked task, launch each command as a background Bash task; deferred candidates go to a later route_wave",
      };
    },
  };

  Object.assign(C, {
    staleReceipts,
    heldBranches, mergeOrder, mergeable, mergeOnlyCall, laneList, acceptedLanding, openTasks, unverifiedWhy,
    emptyWave, blockersOf, routeCall, completeBlockers,
  });
}
