// The wave gate; tools: open_wave_gate, write_impl_resume_note, record_wave_gate.
import fs from "node:fs";
import { lightConfig, resolveModelForEffort } from "../model-config.mjs";
import { adaptiveReviewReason } from "../verification-tier.mjs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { reviewSkeleton } from "../prompts.mjs";
import * as integrity from "../jev-integrity.mjs";
import * as ROUTER from "../router.mjs";
import { globToRe } from "../test-paths.mjs";
import * as GM from "../gate-model.mjs";
import * as OR from "../orchestration.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  DOC_PATH_RE, OPEN_TASK, SR_REPO_RE, acFallback, buildEffortFor, checkRepo, deliversAcs, findingOwner,
  gateMode, gateRoster, heldBack, parseCite, requirementAcs, resolves, shellFirstProgram, taskFindings,
  taskNum, withRepo,
} from "./base.mjs";

export function installGate(C) {
  const { tools, H } = C;
  // ---------- wave gate (one persistent review run; wave N = its cycle N) ----------

  const gateLiveFixed = (f, snapshot, cycle) => f.attestations.some((a) => !a.superseded && a.stance === "FIXED" && a.snapshot === snapshot && a.cycle === cycle);
  // Findings claimed fixed that the gate has not confirmed on this snapshot in this cycle: every finding a done
  // task owns (findingOwner; covered_by names the task it was taken over from), and every unowned finding the run
  // holds an on_base claim for (task_id: the task that was resolved on_base). An open owner claims nothing yet, and
  // a waived finding nobody.
  const carriedFindings = (s, gs, snapshot) =>
    [
      ...s.tasks.filter((t) => t.status === "done").flatMap((t) => taskFindings(t).map((id) => ({ finding_id: id, task_id: t.id, title: t.title, ...(t.inherited_findings?.[id] ? { covered_by: t.inherited_findings[id] } : {}) }))),
      ...Object.entries(s.unowned_findings ?? {}).filter(([, u]) => u.kind === "on_base").map(([id, u]) => ({ finding_id: id, task_id: u.task_id, title: s.tasks.find((t) => t.id === u.task_id)?.title ?? "", claim: "on_base" })),
    ].filter((r) => {
      const f = gs.findings.find((x) => x.id === r.finding_id);
      return f && !gateLiveFixed(f, snapshot, gs.cycle);
    });

  // The {{DIFF_CMD}} of a gate lane: this wave's diff, run from the merge worktree (a workspace run: one git diff per
  // repo, from the merged workspace, each in that repo's directory)
  const gateReviewBase = (s, wave, id = null) => ["reduced", "adaptive-v1"].includes(s.review_policy) && wave.gate_scope?.scope === "full" ? C.repoOf(s, id).base_sha : C.waveBase(s, wave, id);
  const gateDiffCmd = (s, wave) =>
    C.multi(s)
      ? C.repoIds(s)
          .map((id) => `git -C ${H.shq(C.repoOf(s, id).rel || ".")} diff ${gateReviewBase(s, wave, id)}..${C.mergedHead(s, wave, id)}`)
          .join("; ")
      : `git diff ${gateReviewBase(s, wave)}..${wave.merge?.head_sha}`;
  // Did this wave's merge change anything? Its diff against the head the wave was routed from is empty when the
  // head did not move (a wave without lanes, a retry that failed again) or when what merged changed no file.
  // A workspace run asks every repo: the wave landed nothing only if no repo's head moved.
  const nothingLanded = (s, wave) =>
    C.repoIds(s).every((id) => {
      const b = C.waveBase(s, wave, id);
      const h = C.mergedHead(s, wave, id);
      return b === h || C.git(C.repoPath(s, id), ["diff", "--numstat", b, h], { allowFail: true }) === "";
    });

  // The wave whose merged head the gate run's current cycle judged, and whether this wave's head holds the same content.
  const judgedAlready = (s, wave, gs) => {
    const snapshot = gs?.snapshots?.[String(gs.cycle)];
    if (!snapshot || snapshot === wave.merge.head_sha) return true;
    const judged = s.waves.find((w) => w !== wave && w.merge && w.gate_cycle === gs.cycle && w.merge.head_sha === snapshot);
    return Boolean(judged) && C.repoIds(s).every((id) => {
      const a = C.mergedHead(s, judged, id), b = C.mergedHead(s, wave, id);
      return a === b || C.git(C.repoPath(s, id), ["diff", "--numstat", a, b], { allowFail: true }) === "";
    });
  };
  // Nothing for a review to read: the wave landed nothing, what stands was judged, no finding waits for its FIXED attestation.
  const nothingToReview = (s, wave, gs) => {
    if (!nothingLanded(s, wave) || ((s.review_policy === "reduced" || s.review_policy === "adaptive-v1") && !C.openTasks(s).length)) return false;
    const waiting = gs ? carriedFindings(s, gs, gs.snapshots?.[String(gs.cycle)] ?? wave.merge.head_sha) : [];
    return !waiting.length && judgedAlready(s, wave, gs) && !pendingDiscoveries(s).length && !(s.review_policy === "adaptive-v1" && adaptiveEmptyWaveReason(s, wave));
  };
  const lostGateRun = (s) => {
    const tf = path.join(C.od(s, "gate"), "review-run", "tracker.json");
    if (!fs.existsSync(tf)) return null;
    let g = null;
    try {
      g = JSON.parse(fs.readFileSync(tf, "utf8"));
    } catch {}
    if (!g) return null;
    H.requireTrackerFormat(g, tf);
    return g.name === `spec-ralph-gate-${s.run_id}` ? g.run_id : null;
  };
  // Why the gate opened for this wave does not judge what its merge left, or null. open_wave_gate opens a new cycle then.
  const gateOutdated = (s, wave, gs) => {
    if (wave.gate_scope?.scope === "none") return nothingToReview(s, wave, gs) ? null : `wave ${wave.n} was found to have nothing to review, and that no longer holds`;
    if (!wave.gate_cycle || !gs) return null;
    if (gs.cycle !== wave.gate_cycle) return `gate run is at cycle ${gs.cycle}, wave ${wave.n} expects ${wave.gate_cycle}`;
    const snapshot = gs.snapshots?.[String(gs.cycle)];
    return snapshot && snapshot !== wave.merge.head_sha ? `cycle ${gs.cycle} of the gate run judges ${snapshot}, not wave ${wave.n}'s merged head ${wave.merge.head_sha}` : null;
  };
  const gateLanesOut = (gs) => Object.values(gs?.lanes ?? {}).some((l) => l.status === "assigned" || l.aux_tasks?.length);
  const gateBusy = (gs) => {
    const out = Object.entries(gs.lanes).filter(([, l]) => l.status === "assigned" || l.aux_tasks?.length).map(([name]) => name);
    if (out.length) return `lanes still in flight: ${out.join(", ")}`;
    const unread = GM.reviewIssues(gs).length;
    return unread ? `${unread} returned review finding(s) await reconciliation` : null;
  };
  // A merge whose verification retry is due is about to be judged again: a gate now would judge a head whose checks failed.
  const retryFirst = (s) => {
    const gs = s.gate_run_id ? H.loadRun(s.gate_run_id) : null;
    return gateLanesOut(gs)
      ? [{ tool: "next_action", args: { run_id: s.gate_run_id } }, { tool: "retry_wave_verification", args: { run_id: s.run_id } }]
      : [{ tool: "retry_wave_verification", args: { run_id: s.run_id } }];
  };

  // A gate lane's approved model rides with its effort (as in the review run's own lane tuning); the default roster has none.
  function gateModelCheck(g) {
    if (typeof g.model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(g.model) || g.model === "default")
      refuse("gate.lane_model_missing", `gate_lanes: model for ${g.lane} must be an explicit model id`);
    if (g.effort === undefined) refuse("gate.lane_effort_missing", `gate_lanes: model for ${g.lane} requires explicit effort`);
  }
  // The gate facts the review router reads (model-routing plan step 8): {cycle, closing, landed_tasks, gate_scope, diffstat}. They are
  // written onto the gate run for each cycle before any lane of that cycle can be assigned. `closing` is true when no task is open at
  // that moment; the diffstat is the numstat of the merged diff (rows only, a binary file's counts null), never a hunk.
  function gateNumstat(s, wave) {
    const rows = [];
    for (const id of C.repoIds(s)) {
      const ns = C.git(C.repoPath(s, id), ["diff", "--numstat", "--no-renames", "-z", C.waveBase(s, wave, id), C.mergedHead(s, wave, id)], { allowFail: true });
      if (!ns) continue;
      for (const row of ns.split("\0").filter(Boolean)) {
        const [a, d, ...rest] = row.split("\t");
        if (!/^(\d+|-)$/.test(a) || !/^(\d+|-)$/.test(d)) continue;
        rows.push({ path: `${C.repoTag(s, id)}${rest.join("\t")}`, added: a === "-" ? null : Number(a), removed: d === "-" ? null : Number(d) });
      }
    }
    return rows;
  }
  function gateRoutingFacts(s, wave, cycle, scope) {
    const landed = [...new Set((wave.merge?.merged ?? []).map((laneId) => s.lanes.find((l) => l.id === laneId)?.task_id).filter(Boolean))];
    return {
      cycle,
      closing: C.openTasks(s).length === 0,
      landed_tasks: landed.map((id) => ({ id, title: C.taskOf(s, id).title })).sort((a, b) => taskNum(a) - taskNum(b)),
      gate_scope: scope.scope,
      diffstat: gateNumstat(s, wave),
    };
  }

  // Light or full gate for this wave. Full whenever there is anything to settle beyond the diff
  // itself (conflicts, protected files) or the diff cannot be measured. Carried findings do not force a
  // full gate: each needs only its FIXED attestation from a lane other than its reporter, which the gate
  // run's next_action assigns to any gate lane, a sat-out one included. A wave that landed nothing and
  // has no carried finding never gets here: open_wave_gate records scope "none" (no review) for it, except an
  // adaptive-v1 wave with one of the four escalation reasons (adaptiveEmptyWaveReason), which gets its full gate here.
  // The adaptive-v1 escalation inputs that come from the wave's affected tasks and its merge: a merge conflict, an
  // unresolved reproduction, a replan, a protected change. The final-completion and integration-boundary reasons are
  // the caller's (gateScope adds them; an empty wave takes neither).
  function adaptiveEscalation(s, wave, { forFixLock = false } = {}) {
    const affected = waveTaskIds(s, wave);
    const tasks = s.tasks.filter((task) => affected.has(task.id));
    const fixLock = s.monotonic_gate === true && forFixLock === true;
    const settledRepro = (task, rep) =>
      Boolean(rep.converged_note_id) ||
      (task.status === "done" && ["command_shape", "test_shape"].includes(rep.unresolved_kind) && parseCite(rep.cites).id !== "STAKES");
    const escalatingRepro = (task, rep) => rep.status === "unresolved" && !(fixLock && settledRepro(task, rep));
    const replanCounted = (task) => !(fixLock && task.status === "done" && task.accepted_on_unconfirmed === true);
    return {
      conflicts: Boolean(wave.merge.conflicts?.length),
      unresolvedReproduction: tasks.some((task) => task.repros?.some((rep) => escalatingRepro(task, rep))),
      replan: OR.replanAfterOf(s) > 0 && tasks.some((task) =>
        replanCounted(task) && OR.reviewStatus(s, task, C.laneDirOf(s)).max_streak >= OR.replanAfterOf(s)),
      protectedChange: tasks.some((task) => task.protected_edits?.length),
    };
  }
  const waveTaskIds = (s, wave) =>
    new Set([...(wave.task_ids ?? []), ...(wave.merge?.merged ?? []).map((id) => s.lanes.find((lane) => lane.id === id)?.task_id)].filter(Boolean));
  const fixOnlyTasks = (s, ids) => ids.size > 0 && [...ids].every((id) => s.tasks.find((t) => t.id === id)?.source === "gate-finding");
  const isFixOnlyWave = (s, wave) => Boolean(s.gate_run_id) && fixOnlyTasks(s, waveTaskIds(s, wave));
  function hasPriorFullGateAfterNonFix(s, wave) {
    const lastFull = (s.waves ?? []).filter((w) => w.n < wave.n && w.gate && w.gate_scope?.scope === "full").sort((a, b) => b.n - a.n)[0];
    if (!lastFull) return false;
    return (s.waves ?? [])
      .filter((w) => w.n > lastFull.n && w.n < wave.n)
      .every((w) => [...waveTaskIds(s, w)].every((id) => s.tasks.find((t) => t.id === id)?.source === "gate-finding"));
  }
  function waveDiffCheck(s, wave) {
    const files = [];
    const protectedFiles = [];
    let lines = 0;
    for (const id of C.repoIds(s)) {
      const ns = C.git(C.repoPath(s, id), ["diff", "--numstat", "--no-renames", "-z", C.waveBase(s, wave, id), C.mergedHead(s, wave, id)], { allowFail: true });
      if (ns === null || ns === undefined) return { measurable: false, lines, files, protectedFiles, unavailable_in: id };
      const res = C.pathsFor(s, s.protected_paths ?? [], id).map(globToRe);
      for (const row of ns.split("\0").filter(Boolean)) {
        const [a, d, ...rest] = row.split("\t");
        const file = rest.join("\t");
        files.push(file);
        if (res.some((re) => re.test(file))) protectedFiles.push(`${C.repoTag(s, id)}${file}`);
        if (a !== "-" && d !== "-") lines += Number(a) + Number(d);
      }
    }
    return { measurable: true, lines, files, protectedFiles };
  }
  // null: the wave landed nothing, and the review policy decides its gate as for any wave
  function fixLockScope(s, wave) {
    const full = (why) => ({ scope: "full", why: `fix-only wave: ${why}`, sat_out: [] });
    const diff = waveDiffCheck(s, wave);
    if (diff.measurable && !diff.files.length) {
      const emptyReason = s.review_policy === "adaptive-v1" ? adaptiveEmptyWaveReason(s, wave) : null;
      return emptyReason ? { scope: "full", why: `adaptive-v1: ${emptyReason}`, sat_out: [] } : null;
    }
    const lanes = gateRoster(s);
    const keep = lanes.find((lane) => lane.role === "verify");
    if (!keep) return full("no verify lane to keep");
    if (!hasPriorFullGateAfterNonFix(s, wave)) return full("no completed full gate since the last wave that landed a non-fix task");
    if (!diff.measurable) return full(`diff unavailable${C.multi(s) ? ` in ${diff.unavailable_in}` : ""}`);
    const esc = adaptiveEscalation(s, wave, { forFixLock: true });
    if (diff.protectedFiles.length || esc.protectedChange) return full("protected files changed");
    if (esc.conflicts) return full("the merge had conflicts");
    if (esc.unresolvedReproduction) return full("a task holds an unresolved reproduction");
    if (esc.replan) return full("a task reached its replan threshold");
    return {
      scope: "light",
      fix_only: true,
      why: `fix-only wave locked to its fix diff (${diff.files.length} file(s), ${diff.lines} lines)`,
      lines: diff.lines,
      files: diff.files.length,
      sat_out: lanes.filter((lane) => lane.lane !== keep.lane).map((lane) => lane.lane),
    };
  }
  // The adaptive-v1 reason, if any, that keeps an empty nonfinal wave from the no-review shortcut: only the four
  // escalation inputs count (final false, and a boundary no wave number is a multiple of).
  const adaptiveEmptyWaveReason = (s, wave) =>
    adaptiveReviewReason({ final: false, wave: 1, boundary: Number.POSITIVE_INFINITY, ...adaptiveEscalation(s, wave) });

  function gateScope(s, wave) {
    const full = (why) => ({ scope: "full", why, sat_out: [] });
    const locked = s.monotonic_gate === true && isFixOnlyWave(s, wave) ? fixLockScope(s, wave) : null;
    if (locked) return locked;
    if (s.review_policy === "adaptive-v1") {
      const reason = adaptiveReviewReason({
        final: !C.openTasks(s).length, wave: wave.n, boundary: s.review_boundary_interval ?? 2,
        ...adaptiveEscalation(s, wave),
      });
      if (reason) return full(`adaptive-v1: ${reason}`);
      const lanes = gateRoster(s);
      const keep = lanes.find((lane) => lane.role === "verify");
      if (!keep) return full("adaptive-v1: no verify lane to keep");
      return { scope: "light", why: "adaptive-v1: focused review between boundaries", sat_out: lanes.filter((lane) => lane.lane !== keep.lane).map((lane) => lane.lane) };
    }
    if (s.review_policy === "reduced") {
      const final = !C.openTasks(s).length;
      if (final || wave.n % (s.review_boundary_interval ?? 2) === 0) return full(final ? "reduced policy final completion boundary" : "reduced policy predefined integration boundary");
      const gateLanes = gateRoster(s);
      const keep = gateLanes.find((g) => g.role === "verify");
      if (!keep || wave.merge.conflicts.length) return full("reduced policy escalation");
      return { scope: "light", why: "reduced policy focused review between boundaries", sat_out: gateLanes.filter((g) => g.lane !== keep.lane).map((g) => g.lane) };
    }
    if (!s.light_gate_max_lines) return full("light gate disabled (light_gate_max_lines 0)");
    const gateLanes = gateRoster(s);
    const keep = gateLanes.find((g) => g.role === "verify");
    if (!keep) return full("no verify lane to keep");
    if (wave.merge.conflicts.length) return full("the merge had conflicts");
    // a workspace run sums the diff of every repo; a protected path is tested in the repo it names
    const files = [];
    const prot = [];
    let lines = 0;
    for (const id of C.repoIds(s)) {
      const ns = C.git(C.repoPath(s, id), ["diff", "--numstat", "--no-renames", "-z", C.waveBase(s, wave, id), C.mergedHead(s, wave, id)], { allowFail: true });
      if (ns === null) return full(`diff unavailable${C.multi(s) ? ` in ${id}` : ""}`);
      const res = C.pathsFor(s, s.protected_paths ?? [], id).map(globToRe);
      for (const row of ns.split("\0").filter(Boolean)) {
        const [a, d, ...rest] = row.split("\t");
        const file = rest.join("\t");
        files.push(file);
        if (res.some((re) => re.test(file))) prot.push(`${C.repoTag(s, id)}${file}`);
        lines += a === "-" || d === "-" ? s.light_gate_max_lines + 1 : Number(a) + Number(d); // binary: never light
      }
    }
    // an empty diff reaches a gate cycle only with carried findings to attest (open_wave_gate records "none"
    // otherwise): there is nothing for the full roster to review, so the verify lane alone keeps the cycle votable
    if (!files.length) return { scope: "light", why: "the wave landed nothing: only carried findings to attest", lines: 0, files: 0, sat_out: gateLanes.filter((g) => g.lane !== keep.lane).map((g) => g.lane) };
    if (prot.length) return full("protected files changed");
    const testsDocsOnly = files.every((f) => integrity.isTestPath(f) || DOC_PATH_RE.test(f));
    if (!testsDocsOnly && lines > s.light_gate_max_lines) return full(`${lines} changed lines > ${s.light_gate_max_lines}`);
    return {
      scope: "light",
      why: testsDocsOnly ? `tests/docs only (${files.length} file(s), ${lines} lines)` : `${lines} changed lines <= ${s.light_gate_max_lines}`,
      lines,
      files: files.length,
      sat_out: gateLanes.filter((g) => g.lane !== keep.lane).map((g) => g.lane),
    };
  }

  // Property pins at the gate: credited on the gated head only when the AC's check row of this merge passed, the bound
  // files matched the plan, and the log had the pin's own `P-x.y: holds` line (on a runtime build the OrbStack receipt
  // for the claim on that revision serves for the line). A deferred check, or one this merge did not run, is not checked.
  // touched: this wave's diff changed a file the pin lists (bound or unbound) or one its Covers: names; a diff that cannot
  // be read counts as touched.
  function propertyCredit(s, wave, a, pin) {
    const m = wave?.merge;
    if (!m) return { credited: false, why: "no merge recorded for this wave" };
    if ((m.deferred_merge_checks ?? []).some((d) => d.ac === a.ac)) return { credited: false, why: "its check is deferred: the delivering task has not landed" };
    const held = C.heldBranches(s);
    const unlanded = s.tasks.filter((t) => deliversAcs(t).includes(a.ac) && (OPEN_TASK.has(t.status) || heldBack(s, t, held))).map((t) => t.id);
    if (unlanded.length) return { credited: false, why: `a task that delivers it has not landed (${unlanded.join(", ")})` };
    const rows = [...(m.merge_checks ?? []), ...(m.local_checks ?? [])].filter((r) => r.ac === a.ac && !r.repro && r.property);
    if (!rows.length) return { credited: false, why: "its check did not run on this head" };
    const row = rows.find((r) => !C.checkOk(r) || !r.property.binding?.ok) ?? rows[0];
    if (!row.property.binding?.ok) return { credited: false, why: (row.property.binding?.problems ?? ["bound files not compared"]).join("; ") };
    if (!C.checkOk(row)) return { credited: false, why: `its check failed${row.acceptance_reason ? `: ${row.acceptance_reason}` : ` (exit ${row.exit})`}` };
    if (rows.every((r) => r.property.outcomes?.[pin.id] === "holds")) return { credited: true, why: `\`${pin.id}: holds\` in the check log` };
    if (s.runtime && m.runtime_evidence?.[pin.id]) return { credited: true, why: `OrbStack receipt ${m.runtime_evidence[pin.id]} for ${pin.id} on this revision` };
    return { credited: false, why: `the check log has no \`${pin.id}: holds\` line (${rows.map((r) => r.property.outcomes?.[pin.id] ?? "NOT CHECKED").join(", ")})` };
  }
  function propertyTouched(s, wave, a, pin) {
    const id = C.multi(s) ? a.repo : C.repoIds(s)[0];
    if (C.multi(s) && !id) return { touched: true, files: [], why: "the AC names no repo" };
    let out = null;
    try { out = C.git(C.repoPath(s, id), ["diff", "--name-only", "--no-renames", "-z", C.waveBase(s, wave, id), C.mergedHead(s, wave, id)], { allowFail: true }); } catch {}
    if (out === null || out === undefined) return { touched: true, files: [], why: "the wave diff is unavailable" };
    const changed = out.split("\0").filter(Boolean);
    const listed = new Set(pin.property.files.map((f) => f.path));
    const covers = (pin.property.covers ?? []).map((g) => globToRe(g));
    const files = changed.filter((f) => listed.has(f) || covers.some((re) => re.test(f)));
    return { touched: files.length > 0, files };
  }
  // The first wave that credits a pin is where the gate accepts the model's mapping to the code, whatever this wave's
  // diff touched: credit on an earlier wave's merge is what makes a later untouched wave need no review.
  // (a gate that ran no review, scope "none", reviewed nothing, so it accepted no mapping)
  const creditedBefore = (s, wave, a, pin) => (s.waves ?? []).some((w) => w.n < wave.n && w.merge && w.gate && w.gate_scope?.scope !== "none" && propertyCredit(s, w, a, pin).credited);
  const propertyLine = (s, wave, a, pin) => {
    const c = propertyCredit(s, wave, a, pin);
    const t = propertyTouched(s, wave, a, pin);
    const touched = t.touched ? `TOUCHED by this wave (${t.files.length ? t.files.map((f) => `\`${f}\``).join(", ") : t.why})` : "this wave did not touch its model or covered files";
    const head = `    - ${pin.id} [property: ${pin.property.kind}]: ${pin.text}${pin.property.covers?.length ? ` (covers ${pin.property.covers.map((f) => `\`${f}\``).join(", ")})` : ""}`;
    if (!c.credited) return `${head}\n      NOT CHECKED on this head (${c.why}); ${touched}: not credited; it stays open. Do not count an example test as covering it.`;
    if (!creditedBefore(s, wave, a, pin)) return `${head}\n      CREDITED on this head for the first time (${c.why}); ${touched}: accept the model's mapping to the code now (see your stance), as if touched.`;
    if (!t.touched) return `${head}\n      CREDITED on this head (${c.why}); ${touched}: no review.`;
    return `${head}\n      CREDITED on this head (${c.why}); ${touched}: review it (see your stance).`;
  };

  // The AC list a gate lane's prompt gets ({{AC_LIST}} in the skeleton): each AC with its text, its check and the
  // steps that deliver it. Every AC's pins are listed with it as required coverage: no lane writes a pin's tests
  // first, so the gate is where they are checked: the verify lane must find a test for each on the merged head.
  // A property pin is listed apart: a model checker decides it, credited or not checked on this head, and touched or not.
  const gateAcList = (s, wave = null) =>
    (s.acs ?? [])
      .flatMap((a) => {
        const pins = (a.pins ?? []).filter((p) => !p.property);
        const props = s.rules === 2 ? [] : (a.pins ?? []).filter((p) => p.property);
        return [
          `- ${a.ac}: ${a.text ?? acFallback(a, s.tasks)}${a.check ? ` — check: \`${a.check.cmd}\`` : ""} (plan step${a.steps.length > 1 ? "s" : ""} ${a.steps.join(", ")})`,
          ...(pins.length
            ? [
                "  - REQUIRED COVERAGE (no lane writes these tests first; each pin needs a test on the merged head, and a pin without one is a finding):",
                ...pins.map((p) => `    - ${p.id}: ${p.text}`),
              ]
            : a.no_test && !props.length
              ? [`  - no test planned (${a.no_test.kind}${a.no_test.reason ? `: ${a.no_test.reason}` : ""})`]
              : []),
          ...(props.length
            ? ["  - PROPERTY PINS (a model checker decides the rule within the bounds the plan approved; no example test is required for them):", ...props.map((p) => propertyLine(s, wave, a, p))]
            : []),
        ];
      })
      .join("\n");

  const pendingDiscoveries = (s) => s.tasks.flatMap((task) => (task.review_discoveries ?? [])
    .filter((discovery) => !discovery.finding_id).map((discovery) => ({ task_id: task.id, ...discovery })));

  tools.open_wave_gate = {
    description:
      "Open this wave's gate cycle on the run's single persistent gate run. The result's ac_list is the text for the {{AC_LIST}} placeholder of every gate lane's prompt_skeleton: each AC with its text, check and delivering steps, and its pins as REQUIRED COVERAGE (no lane writes those tests first: the verify lane must find a test for each pin on the merged head, a pin without one is a finding). (Consensus rule; default lanes codex verify and claude-blind discover (override: gate_lanes at create); snapshot = merged head). Idempotent and crash-safe: an unset gate_run_id adopts an open gate tracker for this run instead of creating a second one; the cycle is advanced at most once per wave. Returns carried_findings {finding_id, task_id, title, covered_by?, claim?}: each finding with no FIXED attestation on the current snapshot that a done task owns (task_id; every finding of a bundle; covered_by names the task the finding was taken over from when resolve_task handed it over: a finding of T-1 superseded_by T-2 is carried once T-2 is done), and each finding whose owner was resolved on_base (task_id: that task, claim: on_base). The skill must adjudicate them ADOPTED with cycle_fixed=<cycle> and get them attested FIXED by a lane other than the reporter. Carried findings do not force a full gate; in a light gate a lane that sits out the review may still take that attest (next_action on the gate run names it). A wave that landed nothing (empty diff against the head it was routed from: a verification wave, a merge retry that failed again) and has no carried finding gets no review: no cycle is opened, the result has no_review:true, gate_scope {scope: none, why}, gate_lanes [] and cycle null, and record_wave_gate is the next call; with carried findings such a wave gets a light gate (the verify lane alone) so they are attested. Under review_policy adaptive-v1, a nonfinal wave that landed nothing still gets a full gate (why \"adaptive-v1: <reason>\") when its affected tasks have a merge conflict, an unresolved reproduction, a replan or a protected change; the integration boundary and final completion do not escalate an empty wave.",
    schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
    async run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      C.noAbort(s);
      C.noPause(s);
      const wave = C.needWave(s);
      if (!wave.merge) refuse("open_wave_gate.not_merged", "record_wave_merge first");
      if (wave.verification_retry) refuse("open_wave_gate.retry_due", `wave ${wave.n}'s failed checks are due for a verification retry: retry_wave_verification first, then gate what it leaves`, retryFirst(s));
      const head = wave.merge.head_sha;
      // a call cut short before it saved the build: its gate run is on disk, and nothing below may open a second one or a new cycle
      const recovered = s.gate_run_id ? null : lostGateRun(s);
      if (recovered) {
        s.gate_run_id = recovered;
        H.pushEvent(s, `adopted gate run ${recovered}`);
        H.saveRun(s);
      }
      // the gate run lives as long as its build: one closed on its own is opened again, its ledger kept
      const linked = s.gate_run_id ? H.loadRun(s.gate_run_id) : null;
      if (linked?.status === "closed") {
        (linked.closure_history ??= []).push({ closed_at: linked.closed_at, reason: linked.close_reason });
        fire("gate_run", linked, "reopened_for_build", { s });
        delete linked.closed_at;
        delete linked.close_reason;
        H.pushEvent(linked, `reopened: build ${s.run_id} is still open`);
        H.saveRun(linked);
      }
      const outdated = gateOutdated(s, wave, linked);
      if (outdated) {
        fire("wave_gate", wave, "outdated", { s, outdated, write() { delete wave.gate; delete wave.gate_cycle; delete wave.gate_scope; delete wave.gate_snapshot; } });
        H.pushEvent(s, `wave ${wave.n} gate opened again: ${outdated}`);
      }
      const gateBase = C.od(s, "gate");
      const isSatOutInCycle = (gs, laneName) =>
        Boolean(gs?.lanes?.[laneName]?.results?.some((r) => r.cycle === gs.cycle && r.sat_out === true));
      const view = (gs, extra) => {
        const snapshot = gs.snapshots[String(gs.cycle)] ?? head;
        const carried = carriedFindings(s, gs, snapshot);
        // the vendored companion for each gate lane: the skill must use exactly these paths
        const satOut = new Set(wave.gate_scope?.sat_out ?? []);
        const roster = [...gateRoster(s)];
        const autoVisLane = s.auto_visual_gate_lane
          ?? Object.keys(gs.lanes).find((n) => gs.lanes[n]?.auto_visual === true && !roster.some((g) => g.lane === n))
          ?? (s.visual_provider && !roster.some((g) => g.lane === `${s.visual_provider}-visual`) ? `${s.visual_provider}-visual` : null);
        if (autoVisLane && gs.lanes[autoVisLane] && !isSatOutInCycle(gs, autoVisLane) && !roster.some((g) => g.lane === autoVisLane)) {
          roster.push({ lane: autoVisLane, role: gs.lanes[autoVisLane].role, lens: gs.lanes[autoVisLane].lens });
        }
        const lanes = roster.filter((g) => !satOut.has(g.lane) && !isSatOutInCycle(gs, g.lane)).map((g) => ({
          lane: g.lane,
          role: g.role,
          companion: H.resolveCompanion(H.laneBase(g.lane)),
          ...(gs.lanes[g.lane]?.model ? { model: gs.lanes[g.lane].model } : {}),
          ...(gs.lanes[g.lane]?.effort ? { effort: gs.lanes[g.lane].effort } : {}),
          prompt_skeleton: reviewSkeleton({ stage: "gate", role: g.role, lens: g.lens, lane: g.lane, workspace: C.multi(s), reachability: gs.reachability_rules === true, monotonicGate: s.monotonic_gate === true, fixOnly: s.monotonic_gate === true && wave.gate_scope?.fix_only === true, planAdherence: s.plan_adherence === true }),
        }));
        return {
          gate_run_id: s.gate_run_id,
          cycle: gs.cycle,
          snapshot,
          merge_worktree: C.mergeRoot(s),
          diff_cmd: gateDiffCmd(s, wave), // the text for {{DIFF_CMD}}
          ...(C.multi(s) ? { repos: Object.fromEntries(C.repoIds(s).map((id) => [id, { dir: C.repoOf(s, id).rel, base: gateReviewBase(s, wave, id), head: C.mergedHead(s, wave, id) }])), held_back: [...C.heldBranches(s)] } : {}),
          gate_scope: wave.gate_scope ?? { scope: "full" },
          gate_lanes: lanes,
          carried_findings: carried,
          pending_discoveries: pendingDiscoveries(s),
          ac_list: gateAcList(s, wave), // the text for {{AC_LIST}} in each gate lane's prompt_skeleton
          ...extra,
        };
      };
      // No review: the wave landed nothing and no finding is waiting for its FIXED attestation, so the head is the one
      // the gate last judged (or the base, when no cycle ever ran) and a cycle would pay lanes to read an empty diff.
      // That is a recorded outcome, not a skipped step: gate_scope "none", no cycle opened, and record_wave_gate
      // records the gate run's standing verdict (OPEN when no gate run exists). A wave with carried findings still
      // opens a cycle so they get attested.
      const noReview = (extra) => ({
        gate_run_id: s.gate_run_id ?? null,
        cycle: null,
        snapshot: head,
        merge_worktree: C.mergeRoot(s),
        gate_scope: wave.gate_scope,
        gate_lanes: [],
        carried_findings: [],
        no_review: true,
        note: `nothing to review: ${wave.gate_scope.why}. Run no gate lane; call record_wave_gate now: it records ${s.gate_run_id ? `the standing verdict of gate run ${s.gate_run_id} (its last cycle judged this head)` : "OPEN (no gate cycle has run and there is no finding)"}`,
        ...extra,
      });
      if (wave.gate_scope?.scope === "none") return noReview({ idempotent: true });
      if (wave.gate_cycle && s.gate_run_id) {
        const open = H.loadRun(s.gate_run_id);
        if (open.gate_routing?.cycle !== open.cycle) {
          open.gate_routing = gateRoutingFacts(s, wave, open.cycle, wave.gate_scope ?? { scope: "full" });
          H.saveRun(open);
        }
        return view(open, { note: "gate cycle already open for this wave", idempotent: true });
      }
      if (nothingToReview(s, wave, linked)) {
        const gate_scope = { scope: "none", why: `the wave landed nothing (integration head ${String(head).slice(0, 10)} unchanged) and no finding awaits a FIXED attestation`, sat_out: [] };
        fire("wave_gate", wave, "found_empty", { s, nothing_to_review: nothingToReview(s, wave, linked), write() { wave.gate_scope = gate_scope; } });
        H.pushEvent(s, `wave ${wave.n} gate: no review (${wave.gate_scope.why})`);
        H.saveRun(s);
        return noReview({});
      }

      const expected = Math.max(0, wave.retry_gate_cycle_floor ?? 0, ...s.waves.map((w) => w.gate_cycle ?? 0)) + 1;
      let how = recovered ? "adopted" : "advanced";
      if (!s.gate_run_id) {
        const res = await tools.create_run.run({
          name: `spec-ralph-gate-${s.run_id}`,
          mode: gateMode(gateRoster(s)),
          gate_rule: "consensus",
          lanes: gateRoster(s),
          base_dir: gateBase,
          cycle_cap: s.review_contract_version === 0 ? s.wave_cap : s.wave_cap * 3,
          snapshot: head,
          skeleton_stage: "gate",
          require_skeleton: true,
          // one cycle per wave over a different diff each time: the convergence and confirmation-cycle rules do not apply
          convergence_check: false,
          review_contract_version: s.review_contract_version ?? 0,
          gate_for: s.run_id,
          ...(s.auto !== undefined ? { auto: s.auto } : {}),
          reachability_rules: s.reachability_rules === true,
          monotonic_gate: s.monotonic_gate === true,
          plan_adherence: s.plan_adherence === true,
          // the build's saved routing (its saved mode, never the kill-switch view: the gate run reads the switch at every assignment)
          ...(s.routing ? {
            routing: s.routing.mode,
            ...(s.routing.menu ? { routing_menu: ROUTER.isLegacyMenu(s.routing.menu) ? ROUTER.migrateLegacyMenu(s.routing.menu) : s.routing.menu } : {}),
            ...(s.routing.ceiling ? { routing_ceiling: s.routing.ceiling } : {}),
            // the gate run decides under the build's policy, whatever the default for its mode would be
            routing_policy: (ROUTER.policyFor(s.routing.policy_version) ?? ROUTER.ROUTING_POLICY).version,
            routing_stakes: (s.stakes_lines ?? []).join("\n"),
          } : {}),
          ...(s.runtime ? { runtime: s.runtime } : {}),
          ...(s.experiment ? { experiment_manifest: path.join(s.experiment.root, "manifest.json") } : {}),
        });
        s.gate_run_id = res.run_id;
        how = "created";
        H.pushEvent(s, `gate run ${res.run_id} created`);
        H.saveRun(s); // persist the id the moment it exists (F-001, F-009)
      }
      let gs = H.loadRun(s.gate_run_id);
      if (gs.status !== "open") refuse("open_wave_gate.gate_run_closed", `gate run ${s.gate_run_id} is closed`);
      // this wave's cycle: the current one when it is new and judges this head (a call cut short after next_cycle), else the next
      const ours = gs.cycle >= expected && (gs.snapshots?.[String(gs.cycle)] ?? head) === head;
      if (!ours && gs.cycle >= expected - 1 && gs.cycle > 0) {
        const busy = gateBusy(gs);
        if (busy) refuse("open_wave_gate.reviews_in_flight", `${busy}: record them on gate run ${s.gate_run_id} first, then open_wave_gate`, [{ tool: "next_action", args: { run_id: s.gate_run_id } }, { tool: "open_wave_gate", args: { run_id: s.run_id } }]);
        if (gs.cycle + 1 > gs.cycle_cap && s.review_contract_version !== 0) { gs.cycle_cap = gs.cycle + 1; H.saveRun(gs); }
        await tools.next_cycle.run({ run_id: s.gate_run_id, snapshot: head });
        gs = H.loadRun(s.gate_run_id);
      }
      if (gs.cycle < expected) refuse("open_wave_gate.cycle_mismatch", `gate run is at cycle ${gs.cycle} but wave ${wave.n} expects cycle ${expected}`);
      // scale the gate to the diff: a small or test/doc-only wave gets the verify lane alone, while ensuring every visual wave
      // has an active visual reviewer (matching active verify lane on all-visual waves, else dedicated <visual_provider>-visual)
      const scope = gateScope(s, wave);
      const landedLanes = (wave.merge?.merged ?? []).map((id) => s.lanes.find((l) => l.id === id)).filter(Boolean);
      const anyVisual = landedLanes.some((l) => C.needsVisualAttest(s, C.taskOf(s, l.task_id), l));
      const allVisual = landedLanes.length > 0 && landedLanes.every((l) => C.isDedicatedVisualTask(s, C.taskOf(s, l.task_id)));
      const satOutSet = new Set(scope.sat_out ?? []);
      const roster = gateRoster(s);
      const rosterNames = new Set(roster.map((g) => g.lane));
      const runLightCfg = s.light === true ? lightConfig() : null;
      const matchingActiveVerify = s.visual_provider && s.visual_model
        ? roster.find((g) => g.role === "verify" && !satOutSet.has(g.lane) && H.laneBase(g.lane) === H.laneBase(s.visual_provider))
        : null;
      const useExistingVerifyForVisual = allVisual && Boolean(matchingActiveVerify);
      const needDedicatedVisualLane = anyVisual && !useExistingVerifyForVisual && Boolean(s.visual_provider && s.visual_model);
      for (const g of roster) {
        const lane = gs.lanes[g.lane];
        if (!lane) continue;
        const rosterEff = (scope.scope === "light" && g.light_effort) ? g.light_effort : g.effort;
        if (rosterEff === undefined) delete lane.effort;
        else lane.effort = rosterEff;
        if (g.role === "verify" && s.visual_provider && s.visual_model && H.laneBase(g.lane) === H.laneBase(s.visual_provider)) {
          if (useExistingVerifyForVisual && g.lane === matchingActiveVerify.lane) {
            const visEff = rosterEff ?? buildEffortFor(s.visual_provider) ?? "medium";
            const syncedVis = resolveModelForEffort(H.laneBase(s.visual_provider), s.visual_model, visEff);
            lane.model = syncedVis.model;
            lane.effort = syncedVis.effort ?? visEff;
          } else if (g.model) {
            const gEff = rosterEff ?? buildEffortFor(H.laneBase(g.lane));
            const syncedG = resolveModelForEffort(H.laneBase(g.lane), g.model, gEff);
            lane.model = syncedG.model;
            if (syncedG.effort) lane.effort = syncedG.effort;
          } else if (runLightCfg && H.laneBase(g.lane) === runLightCfg.provider) {
            const lightEff = rosterEff ?? s.attester_effort ?? runLightCfg.effort;
            const syncedLight = resolveModelForEffort(runLightCfg.provider, s.attester_model ?? runLightCfg.model, lightEff);
            lane.model = syncedLight.model;
            lane.effort = syncedLight.effort ?? lightEff;
          } else {
            delete lane.model;
          }
        } else if (g.model) {
          const gEff = rosterEff ?? buildEffortFor(H.laneBase(g.lane));
          const syncedG = resolveModelForEffort(H.laneBase(g.lane), g.model, gEff);
          lane.model = syncedG.model;
          if (syncedG.effort) lane.effort = syncedG.effort;
        } else if (runLightCfg && g.role === "verify" && H.laneBase(g.lane) === runLightCfg.provider) {
          const lightEff = rosterEff ?? s.attester_effort ?? runLightCfg.effort;
          const syncedLight = resolveModelForEffort(runLightCfg.provider, s.attester_model ?? runLightCfg.model, lightEff);
          lane.model = syncedLight.model;
          lane.effort = syncedLight.effort ?? lightEff;
        }
      }
      const allocateAutoVisualLane = () => {
        if (s.auto_visual_gate_lane) return s.auto_visual_gate_lane;
        const tagged = Object.keys(gs.lanes).find((n) => gs.lanes[n]?.auto_visual === true && !rosterNames.has(n));
        if (tagged) return tagged;
        if (!s.visual_provider) return null;
        const taken = new Set([...rosterNames, ...Object.keys(gs.lanes)]);
        const base = `${s.visual_provider}-visual`;
        if (!taken.has(base)) return base;
        for (let n = 2; n <= 99; n++) {
          const cand = `${s.visual_provider}-visual${n}`;
          if (!taken.has(cand)) return cand;
        }
        return `${s.visual_provider}-visauto`;
      };
      const autoVisLaneName = allocateAutoVisualLane();
      if (needDedicatedVisualLane && autoVisLaneName) {
        // Persist auto_visual_gate_lane BEFORE calling add_lane so an interrupted open_wave_gate adopts the same ID on retry.
        if (s.auto_visual_gate_lane !== autoVisLaneName) {
          s.auto_visual_gate_lane = autoVisLaneName;
          H.saveRun(s);
        }
        if (!Object.hasOwn(gs.lanes, autoVisLaneName)) {
          H.saveRun(gs);
          tools.add_lane.run({
            run_id: s.gate_run_id,
            lane: autoVisLaneName,
            role: "verify",
            lens: "browser & visual verification of landed UI changes",
            model: s.visual_model,
            effort: buildEffortFor(s.visual_provider) ?? "medium",
          });
          gs = H.loadRun(s.gate_run_id);
          gs.lanes[autoVisLaneName].auto_visual = true;
        } else {
          const visEff = buildEffortFor(s.visual_provider) ?? gs.lanes[autoVisLaneName].effort ?? "medium";
          const syncedVis = resolveModelForEffort(H.laneBase(s.visual_provider), s.visual_model, visEff);
          gs.lanes[autoVisLaneName].model = syncedVis.model;
          gs.lanes[autoVisLaneName].effort = syncedVis.effort ?? visEff;
          gs.lanes[autoVisLaneName].auto_visual = true;
        }
      } else if (autoVisLaneName && !rosterNames.has(autoVisLaneName) && Object.hasOwn(gs.lanes, autoVisLaneName)) {
        if (s.auto_visual_gate_lane !== autoVisLaneName) s.auto_visual_gate_lane = autoVisLaneName;
        H.sitOutLane(gs, autoVisLaneName, anyVisual ? "visual verification covered by matching verify lane" : "no visual changes landed in this wave");
      }
      if (scope.scope === "light") {
        for (const name of scope.sat_out) H.sitOutLane(gs, name, `sat out: light gate (${scope.why})`);
        H.pushEvent(gs, `wave ${wave.n}: light gate (${scope.why}); sitting out ${scope.sat_out.join(", ")}`);
      }
      const activeVoting = Object.entries(gs.lanes).filter(([name, l]) => (l.role === "verify" || l.role === "discover") && !isSatOutInCycle(gs, name));
      if (activeVoting.length === 0) {
        refuse("open_wave_gate.no_voting_lane", `wave ${wave.n} gate has no active voting lane (verify/discover) after sit-outs`);
      }
      // the facts the router reads for this cycle, saved on the gate run before the wave records the cycle: no lane of the cycle can be
      // assigned without them (a closing gate stays fixed)
      gs.gate_routing = gateRoutingFacts(s, wave, gs.cycle, scope);
      if (s.monotonic_gate === true && scope.scope === "light" && scope.fix_only === true) (gs.fix_lock_cycles ??= {})[String(gs.cycle)] = { wave: wave.n, scope: "light", fix_only: true, why: scope.why, at: H.nowIso() };
      else if (gs.fix_lock_cycles) delete gs.fix_lock_cycles[String(gs.cycle)];
      H.saveRun(gs);
      // Mark the wave's gate cycle open only AFTER add_lane, sit-outs, and gate_routing have been persisted on gs,
      // so an interruption right after reserving auto_visual_gate_lane finishes initialization cleanly on retry.
      fire("wave_gate", wave, "opened", { s, gs, expected, write() {
        wave.gate_cycle = gs.cycle;
        wave.gate_snapshot = head;
        wave.gate_scope = scope;
      } });
      H.pushEvent(s, `wave ${wave.n} gate cycle ${gs.cycle} ${how} (${scope.scope} gate${scope.why ? `: ${scope.why}` : ""})`);
      H.saveRun(s);
      return view(gs, { how, note: "land carried_findings first; then per gate lane write its prompt from prompt_skeleton (fill every {{PLACEHOLDER}}) and assign_task with cwd=<merge_worktree> (the tracker builds the tuned companion command); spec-ralplan's review steps 1-3; then gate_status and record_wave_gate (pass finding_checks for findings with a reproducing command)" });
    },
  };

  function saveResumeNote(runId, boundary = false) {
    const s = C.loadImpl(runId);
    const status = tools.impl_status.run({ run_id: runId });
    const file = C.od(s, boundary ? `resume-wave-${s.wave}.json` : "resume-current.json");
    const previousPath = C.od(s, `resume-wave-${s.wave - (boundary ? 1 : 0)}.json`);
    const doc = OR.resumeNote(s, status, {
      heads: Object.fromEntries(C.repoIds(s).map((id) => [C.aliasOf(s, id), C.integrationHeadOrNull(s, id)])),
      previous: fs.existsSync(previousPath) ? previousPath : null,
      dispatcherLock: C.od(s, "dispatch.lock"),
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    H.atomicWrite(file, JSON.stringify(doc, null, 2) + "\n");
    return { file, revision: doc.revision, wave: doc.wave };
  }

  function boundaryResumeNote(s) {
    try { return saveResumeNote(s.run_id, true); }
    catch (error) { return { problem: error.message }; }
  }

  tools.write_impl_resume_note = {
    description: "Render a fresh implementation resume note from persisted state. Use live status and ownership checks before acting.",
    schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
    run({ run_id }) { return saveResumeNote(run_id); },
  };

  function settleCapped(gs, wave) {
    const settled = [];
    for (const d of GM.defectViews(gs)) {
      if (d.capped_reason === null || (d.disposition && d.disposition !== "ADOPTED")) continue;
      if (!d.capped_settled) d.root.capped_settled = { cycle: gs.cycle, reason: d.capped_reason, settled_at: H.nowIso(), wave: wave.n, settled_report_keys: d.reports.map(GM.reportKey) };
      settled.push(d.id);
    }
    if (settled.length) H.saveRun(gs);
    return settled;
  }

  tools.record_wave_gate = {
    description:
      "Evaluate the gate run's current cycle and record it on the wave. For a wave open_wave_gate found nothing to review in (gate_scope none) no cycle ran: the result has no_review, and the gate is OPEN when no gate run exists, else the gate run's standing verdict (its last cycle judged this same head; the task bookkeeping below still runs). A finding has at most one owner: the one task that lists it (resolve_task hands a closed task's findings to the task it was closed in favour of; on_base and waived leave them unowned). Every ADOPTED CRITICAL/MAJOR still unresolved and unowned becomes a gate-finding task, one per finding unless `bundles` groups findings into one task (replaced_skipped lists those whose last owner was resolved on_base or waived). One whose owner is open gets no second task (followed_by_task lists each finding its owner took over: {finding_id, skipped_task: the task it came from, by_task: the owner}). An owner that is done and whose finding was attested PARTIAL/NOT-FIXED, or reported again after its fix (the fix did not hold), is reopened as 'returned' with the evidence (a bundle reopens as a whole; an owner that took the finding over gets the finding's text added to its step). A pending/returned gate-finding task whose every finding is ADOPTED and attested FIXED on this cycle's merged head is closed 'done' with resolution landed_by (auto; by_task = a T-n named in the finding's adjudication note, else null) and no lane runs for it; its checks have not run at a merge yet, so when it holds any the run is unverified until the next merge. Returns the gate status (OPEN/HELD), new_tasks, reopened and auto_closed.",
    schema: {
      type: "object",
      required: ["run_id"],
      properties: {
        run_id: { type: "string" },
        discovery_findings: { type: "object", description: "Map each pending lane discovery ID to its adjudicated gate finding ID" },
        finding_checks: {
          type: "object",
          description: '{"F-003": "<command that fails while the finding is present>"}: the finding\'s task (or its bundle) gets it as a local check, and once FIXED it runs on every later merge as a regression check. The command runs with /bin/sh -c in the finding\'s repo and must parse as /bin/sh; a shell one-liner is fine (`r=$(mktemp -d) && cp -r src "$r"/ && ...`): the first command it runs, after any leading VAR=value assignments, must name a program on the run\'s path_env or an executable file in the repo. At most 2000 characters: put a longer program in an executable file outside the repo\'s tracked tree (the run\'s output_dir, finding-checks/F-NNN.sh) and pass its absolute path, or `bash <that file>`',
        },
        bundles: {
          type: "array",
          description: "group findings into one task each: [{title, finding_ids, plan_step?, ac_refs?}]. Findings not unresolved this cycle or already covered by a task are dropped from the bundle (listed in bundle_dropped); a finding may be in one bundle only. Without ac_refs, a build created with reachability_rules gives the bundle the ACs its findings' must-fix requirement claims name. Unbundled findings keep one task each",
          items: {
            type: "object",
            required: ["title", "finding_ids"],
            properties: { title: { type: "string" }, finding_ids: { type: "array", items: { type: "string" } }, plan_step: { type: "string" }, ac_refs: { type: "array", items: { type: "string" } }, repo: { type: "string", description: "workspace run: the repo the bundle's fix goes in" } },
          },
        },
        finding_repos: {
          type: "object",
          description: 'workspace run: {"F-003": "<alias>"}, the repo each new finding\'s fix goes in (its finding check runs there too). Without it the repo is taken from the finding\'s ref when that starts with a repo\'s directory (api/src/x.ts:12), or is the run\'s only repo; a finding whose repo cannot be told gets a task with no repo, which route_wave refuses until its candidate names one ({task_id, repo})',
        },
      },
    },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      const wave = C.needWave(s);
      // open_wave_gate found nothing to review (gate_scope "none"): no cycle was opened for this wave
      const noReview = wave.gate_scope?.scope === "none";
      if (wave.verification_retry) refuse("record_wave_gate.retry_due", `wave ${wave.n}'s failed checks are due for a verification retry: retry_wave_verification first, then open_wave_gate`, retryFirst(s));
      if (!noReview && (!wave.gate_cycle || !s.gate_run_id)) refuse("record_wave_gate.not_opened", "open_wave_gate first");
      const rawChecks = params.finding_checks ?? {};
      if (typeof rawChecks !== "object" || Array.isArray(rawChecks)) refuse("record_wave_gate.finding_checks_malformed", "finding_checks must be an object of finding id -> command");
      const findingRepos = params.finding_repos ?? {};
      if (typeof findingRepos !== "object" || Array.isArray(findingRepos)) refuse("record_wave_gate.finding_repos_malformed", 'finding_repos must be an object of finding id -> repo alias');
      if (Object.keys(findingRepos).length && !C.multi(s)) refuse("record_wave_gate.finding_repos_single", "finding_repos applies to a workspace run only");
      for (const [fid, a] of Object.entries(findingRepos)) {
        if (!/^F-\d+$/.test(fid)) refuse("record_wave_gate.finding_repos_id", `finding_repos: "${fid}" is not a finding id (F-NNN)`);
        if (!C.repoIds(s).includes(a)) refuse("record_wave_gate.finding_repos_unknown", `finding_repos.${fid}: "${a}" is not a repo of this run (${C.repoIds(s).join(", ")})`);
      }
      for (const [i, b] of (Array.isArray(params.bundles) ? params.bundles : []).entries())
        if (b?.repo !== undefined && (!C.multi(s) || !C.repoIds(s).includes(b.repo))) refuse("record_wave_gate.bundle_repo", `bundles[${i}].repo: ${C.multi(s) ? `"${b.repo}" is not a repo of this run (${C.repoIds(s).join(", ")})` : "applies to a workspace run only"}`);
      // The repo a finding's fix (and its finding check) belongs to in a workspace run: finding_repos, else its bundle's
      // repo, else the repo whose directory starts the finding's ref, else the run's only repo; null when none tells.
      const gsForRepo = s.gate_run_id ? H.loadRun(s.gate_run_id) : null;
      const repoForFinding = (id) => {
        if (!C.multi(s)) return C.SOLO;
        if (findingRepos[id]) return findingRepos[id];
        const b = (params.bundles ?? []).find((x) => x?.repo && (x.finding_ids ?? []).includes(id));
        if (b) return b.repo;
        const ref = String(gsForRepo?.findings.find((f) => f.id === id)?.ref ?? "").replace(/^\.\//, "");
        const hit = C.repoIds(s)
          .filter((a) => C.repoOf(s, a).rel && ref.startsWith(`${C.repoOf(s, a).rel}/`))
          .sort((a, b2) => C.repoOf(s, b2).rel.length - C.repoOf(s, a).rel.length)[0];
        if (hit) return hit;
        return C.repoIds(s).length === 1 ? C.repoIds(s)[0] : null;
      };
      const findingChecks = {};
      for (const [fid, cmd] of Object.entries(rawChecks)) {
        if (!/^F-\d+$/.test(fid)) refuse("record_wave_gate.finding_check_id", `finding_checks: "${fid}" is not a finding id (F-NNN)`);
        if (typeof cmd === "string" && cmd.length > 2000)
          refuse("record_wave_gate.finding_check_too_long", `finding_checks.${fid}: ${cmd.length} characters, over the 2000 limit. Put the program in an executable file outside the repo's tracked tree (for example ${path.join(C.od(s), "finding-checks", `${fid}.sh`)}) and pass its absolute path, or \`bash <that file>\``);
        H.requireString(cmd, `finding_checks.${fid}`, { max: 2000 });
        const fr = repoForFinding(fid);
        if (C.multi(s) && !fr) refuse("record_wave_gate.finding_check_repo_missing", `finding_checks.${fid}: say which repo the check runs in (finding_repos {"${fid}": "<alias>"}; repos: ${C.repoIds(s).join(", ")})`);
        const bare = checkRepo(cmd) ? cmd.replace(SR_REPO_RE, "") : cmd;
        if (C.multi(s) && checkRepo(cmd) && checkRepo(cmd) !== fr) refuse("record_wave_gate.finding_check_other_repo", `finding_checks.${fid}: the command names repo ${checkRepo(cmd)}, but the finding's fix goes in ${fr}`);
        const parsed = spawnSync("/bin/sh", ["-n", "-c", bare], { encoding: "utf8", timeout: 10000 });
        if (parsed.status !== 0) refuse("record_wave_gate.finding_check_syntax", `finding_checks.${fid}: \`${cmd}\` does not parse as /bin/sh (${String(parsed.stderr ?? parsed.error?.message ?? "").trim().split("\n")[0] || `exit ${parsed.status}`})`);
        const first = shellFirstProgram(bare);
        if (!(first && resolves(first, s.path_env, C.repoPath(s, fr))) && !resolves(bare, s.path_env, C.repoPath(s, fr)))
          refuse("record_wave_gate.finding_check_program", `finding_checks.${fid}: the first program of \`${cmd}\` (${first ?? "none"}) does not resolve on the run's path_env. A finding check runs with /bin/sh -c in the finding's repo: the first command it runs, after any leading VAR=value assignments (which may hold $(...)), must name a program on path_env or an executable file in the repo`);
        findingChecks[fid] = C.multi(s) ? withRepo(fr, bare) : cmd;
      }
      let receipts = null;
      if (s.runtime && wave.merge.all_checks_passed && Object.keys(wave.merge.runtime_evidence ?? {}).length)
        receipts = C.requireRuntimeClaims(s, C.implRuntimeTarget(s), Object.keys(wave.merge.runtime_evidence));
      const reopen = [{ tool: "open_wave_gate", args: { run_id: s.run_id } }];
      const outdated = gateOutdated(s, wave, gsForRepo);
      if (noReview && outdated) refuse("record_wave_gate.review_needed", `${outdated}: open_wave_gate opens a review cycle`, reopen);
      if (noReview && !s.gate_run_id) {
        // no gate cycle has ever run, so there is no finding to settle: the wave's gate is OPEN without a review
        const gate = { cycle: null, status: "OPEN", no_review: wave.gate_scope.why, adopted: [], unresolved: [], reasons: [], warnings: [], new_tasks: [], reopened: [], auto_closed: [], recorded_at: H.nowIso() };
        fire("wave_gate", wave, "recorded_without_review", { s, nothing_to_review: nothingToReview(s, wave, null), write() { wave.gate = gate; } });
        H.pushEvent(s, `wave ${wave.n} gate recorded: OPEN without a review (${wave.gate_scope.why})`);
        H.saveRun(s);
        return { wave: wave.n, gate: "OPEN", cycle: null, resume_note: boundaryResumeNote(s), no_review: wave.gate_scope.why, adopted: [], unresolved: [], reasons: [], warnings: [], new_tasks: [], reopened: [], auto_closed: [] };
      }
      // With a gate run, a no-review wave records its standing verdict: the last cycle judged this very head, so
      // what it left unresolved still holds the gate, and the bookkeeping below (tasks for findings nobody owns
      // any more, reopening, auto-close) runs on the findings as they stand.
      const gs = H.loadRun(s.gate_run_id);
      if (!noReview && gs.cycle !== wave.gate_cycle) refuse("record_wave_gate.cycle_mismatch", `gate run is at cycle ${gs.cycle}, wave ${wave.n} expects ${wave.gate_cycle}`, reopen);
      if (outdated) refuse("record_wave_gate.other_head", `${outdated}: open_wave_gate opens a cycle on it`, reopen);
      const bundles = params.bundles ?? [];
      if (!Array.isArray(bundles)) refuse("record_wave_gate.bundles_malformed", "bundles must be an array of {title, finding_ids, plan_step?, ac_refs?}");
      const knownAc = new Set(s.acs.map((a) => a.ac));
      const inBundle = new Map();
      bundles.forEach((b, i) => {
        if (!b || typeof b !== "object") refuse("record_wave_gate.bundle_not_object", `bundles[${i}] must be an object`);
        H.requireString(b.title, `bundles[${i}].title`, { max: 300 });
        if (!Array.isArray(b.finding_ids) || !b.finding_ids.length) refuse("record_wave_gate.bundle_without_findings", `bundles[${i}].finding_ids must be a non-empty array of finding ids`);
        for (const id of b.finding_ids) {
          if (typeof id !== "string" || !/^F-\d+$/.test(id)) refuse("record_wave_gate.bundle_finding_id", `bundles[${i}]: "${id}" is not a finding id (F-NNN)`);
          if (!gs.findings.some((f) => f.id === id)) refuse("record_wave_gate.bundle_finding_unknown", `bundles[${i}]: unknown finding ${id} in gate run ${s.gate_run_id}`);
          if (inBundle.has(id)) refuse("record_wave_gate.finding_in_two_bundles", `bundles: ${id} is in bundles[${inBundle.get(id)}] and bundles[${i}]; a finding goes in one bundle`);
          inBundle.set(id, i);
        }
        if (b.plan_step !== undefined) H.requireString(String(b.plan_step), `bundles[${i}].plan_step`, { max: 40 });
        if (b.ac_refs !== undefined && (!Array.isArray(b.ac_refs) || b.ac_refs.some((r) => !knownAc.has(r))))
          refuse("record_wave_gate.bundle_ac_unknown", `bundles[${i}].ac_refs must be known AC ids (${[...knownAc].join(", ")})`);
      });
      const g = H.computeGate(gs);
      const adopted = s.monotonic_gate === true
        ? GM.defectViews(gs).filter((d) => d.must_fix && d.disposition === "ADOPTED").map((d) => d.id)
        : gs.findings.filter((f) => !f.merged_into && (f.severity === "CRITICAL" || f.severity === "MAJOR") && f.disposition === "ADOPTED").map((f) => f.id);
      const discoveryMap = params.discovery_findings ?? {};
      if (!C.isObject(discoveryMap)) refuse("record_wave_gate.discovery_findings_malformed", "discovery_findings must map discovery ids to finding ids");
      const pending = pendingDiscoveries(s);
      for (const discovery of pending) {
        const finding = GM.defectOf(gs, discoveryMap[discovery.id]);
        if (!finding?.disposition) refuse("record_wave_gate.discovery_untriaged", `triage discovery ${discovery.id} on the gate ledger before recording the wave`);
      }
      for (const discovery of pending) {
        const task = C.taskOf(s, discovery.task_id);
        task.review_discoveries.find((entry) => entry.id === discovery.id).finding_id = discoveryMap[discovery.id];
      }
      const cappedSettled = s.monotonic_gate === true ? settleCapped(gs, wave) : null;
      const unresolved = (g.unresolved_must_fix ?? []).map((x) => x.match(/^F-\d+/)?.[0]).filter(Boolean);
      const snapshot = gs.snapshots?.[String(gs.cycle)] ?? wave.gate_snapshot;
      const newTasks = [];
      const reopened = [];
      const autoClosed = [];
      const findingAcs = (id) => requirementAcs(gs, id, knownAc);
      const findingText = (f) => `${f.severity} finding ${f.id}${f.ref ? ` at ${f.ref}` : ""} from the wave ${wave.n} gate review:\n${f.description}\n\nSuggested fix: ${f.fix ?? "(none given)"}`;

      // A finding already landed inside another task (a bundle, a neighbouring fix) and attested FIXED on this merged
      // head needs no lane: close its task. Only a gate-finding task is closed this way; a proposed task also carries ACs.
      for (const t of s.tasks.filter((x) => x.source === "gate-finding" && (x.status === "pending" || x.status === "returned"))) {
        const fs_ = taskFindings(t).map((id) => gs.findings.find((f) => f.id === id));
        if (!fs_.length || fs_.some((f) => !f || f.disposition !== "ADOPTED" || !gateLiveFixed(f, snapshot, gs.cycle))) continue;
        const named = fs_.flatMap((f) => [...String(f.disposition_note ?? "").matchAll(/\bT-\d+\b/g)].map((m) => m[0])).find((id) => id !== t.id && s.tasks.some((x) => x.id === id));
        C.closeTask(s, t, {
          kind: "landed_by",
          by: named ? s.tasks.find((x) => x.id === named) : null,
          reason: `${fs_.map((f) => f.id).join(", ")} attested FIXED on ${String(snapshot).slice(0, 10)} (gate cycle ${gs.cycle})`,
          wave: wave.n,
          gate: { cycle: gs.cycle, snapshot, fixed: fs_.map((f) => ({ adopted: f.disposition === "ADOPTED", live: gateLiveFixed(f, snapshot, gs.cycle) })) },
        });
        autoClosed.push(t.id);
      }

      // A finding some task already answers for gets no second task. It has one owner at most (findingOwner; a task
      // closed in favour of another handed the finding to that task): open -> nothing to do (followed_by_task
      // names the task it was taken over from, if any); done -> its claim is the gate's to check
      // (carried_findings), and a PARTIAL/NOT-FIXED reopens it; unowned (never covered, or its owner was resolved
      // on_base or waived) -> a finding the gate still lists unresolved gets work again, through giveFinding.
      const follow = (id, o) => {
        const was = o.inherited_findings?.[id];
        if (was && !followed.some((x) => x.finding_id === id)) followed.push({ finding_id: id, skipped_task: was, by_task: o.id });
      };
      // the task that last answered for an unowned finding and how it was closed (for the result and the note)
      const letGo = (id) => s.unowned_findings?.[id] ?? null;
      const replace = (t, id, u) => {
        C.note(t, wave.n, `${u.task_id} was ${u.kind} but the gate still lists ${id} unresolved`);
        replaced.push({ finding_id: id, skipped_task: u.task_id, resolution: u.kind === "skipped" ? null : u.kind, new_task: t.id });
      };
      const replaced = [];
      const followed = [];
      const bundleDropped = [];
      const bundled = new Set();
      bundles.forEach((b, i) => {
        const ids = [];
        const gone = []; // [finding, who let it go]
        for (const id of b.finding_ids) {
          const cover = findingOwner(s, id);
          if (!unresolved.includes(id)) bundleDropped.push({ bundle: i, finding_id: id, why: "not an unresolved ADOPTED must-fix finding this cycle" });
          else if (cover) {
            bundleDropped.push({ bundle: i, finding_id: id, why: `already covered by ${cover.id} (${cover.status})` });
            follow(id, cover);
          } else {
            ids.push(id);
            if (letGo(id)) gone.push([id, letGo(id)]);
          }
        }
        if (!ids.length) return;
        const checks = ids.filter((id) => findingChecks[id]).map((id) => ({ ac: id, cmd: findingChecks[id] }));
        const t = C.addTask(s, {
          title: `Gate findings ${ids.join(", ")}: ${b.title}`,
          plan_step: b.plan_step === undefined ? null : String(b.plan_step),
          step_text: [`Fix these ${ids.length} findings together; each one must be fixed.`, ...ids.map((id) => findingText(gs.findings.find((f) => f.id === id)))].join("\n\n---\n\n"),
          ac_refs: b.ac_refs ?? (s.reachability_rules === true ? C.uniq(ids.flatMap(findingAcs)) : []),
          ...(b.ac_refs !== undefined ? { ac_refs_explicit: true } : {}),
          attest_only: !checks.length,
          ...(checks.length ? { local_checks: checks, regression_checks: checks.map((c) => ({ ...c })) } : {}),
          source: "gate-finding",
          ...(C.multi(s) ? { repo: b.repo ?? (C.uniq(ids.map(repoForFinding)).length === 1 ? repoForFinding(ids[0]) : null) } : {}),
        });
        for (const id of ids) C.giveFinding(s, id, t);
        C.note(t, wave.n, `bundle of ${ids.join(", ")} adopted by the wave ${wave.n} gate`);
        for (const [id, u] of gone) replace(t, id, u);
        newTasks.push(t.id);
        for (const id of ids) bundled.add(id);
      });

      for (const id of unresolved) {
        if (bundled.has(id)) continue;
        const f = gs.findings.find((x) => x.id === id);
        const existing = findingOwner(s, id);
        if (!existing) {
          const u = letGo(id);
          const t = C.addTask(s, {
            title: `Gate finding ${id}: ${f.description.slice(0, 100)}`,
            plan_step: null,
            step_text: findingText(f),
            ac_refs: s.reachability_rules === true ? findingAcs(id) : [],
            attest_only: !findingChecks[id],
            ...(findingChecks[id] ? { local_checks: [{ ac: id, cmd: findingChecks[id] }], regression_check: { ac: id, cmd: findingChecks[id] } } : {}),
            source: "gate-finding",
            ...(C.multi(s) ? { repo: repoForFinding(id) } : {}),
          });
          C.giveFinding(s, id, t);
          C.note(t, wave.n, `adopted by the wave ${wave.n} gate`);
          if (u) replace(t, id, u);
          newTasks.push(t.id);
          continue;
        }
        follow(id, existing);
        if (existing.status === "done" || reopened.includes(existing.id)) {
          const att = [...f.attestations].reverse().find((a) => !a.superseded && (a.stance === "PARTIAL" || a.stance === "NOT-FIXED") && a.cycle >= (f.cycle_fixed ?? 0));
          // The gate model invalidates a fix when a report arrives after it, with no attestation involved: the defect
          // view says so (a fix on record, a live report later than it). A done owner of such a finding gets the work
          // again, or the gate waits for a fix nobody is making. A claim with no fix on record yet (a carried finding
          // the skill still has to adjudicate and attest) is not this case.
          // Also a 1.9.0 tracker's reopen: it cleared cycle_fixed and kept the earlier fix in the history, so the view has
          // no fix now and no later report, yet a fix did land once and the finding is unresolved again.
          const view = GM.defectOf(gs, id);
          const fixedOnce = (view?.members ?? []).some((mid) => {
            const m = gs.findings.find((x) => x.id === mid);
            return Number.isInteger(m?.cycle_fixed) || (m?.fix_log ?? []).some((e) => Number.isInteger(e.cycle));
          });
          const again = view && !view.fix_landed && fixedOnce ? (view.rereported?.at(-1) ?? { lane: null, cycle: null }) : null;
          if (!att && !again) continue;
          if (s.reachability_rules === true && existing.source === "gate-finding" && !existing.ac_refs_explicit) existing.ac_refs = C.uniq([...(existing.ac_refs ?? []), ...findingAcs(id)]);
          // an owner that took the finding over was not written for it: its step must name it, or the lane that
          // picks the reopened task up would not know what is still wrong
          const from = existing.inherited_findings?.[id];
          if (from && !new RegExp(`finding ${id}\\b`).test(existing.step_text ?? "")) {
            const added = `\n\n---\n\nAlso fix this gate finding, which ${existing.id} took over from ${from}:\n${findingText(f)}`;
            // the appended text is new: its fields join the task's own (a task from an older state file has none yet)
            Object.assign(existing, C.taskFields(added, existing));
            existing.step_text = `${existing.step_text || existing.title}${added}`;
          }
          if (existing.status !== "done") continue; // reopened by another of its findings in this call
          fire("task", existing, "gate_reopened", { attestation: att, reported_again: again });
          delete existing.resolution; // an auto-close the gate now contradicts
          delete existing.gate_closed;
          C.giveFinding(s, id, existing); // it is the owner already; said through the one place that keeps it to one
          C.note(existing, wave.n, att ? `${att.stance} per ${att.lane}${taskFindings(existing).length > 1 || from ? ` on ${id}` : ""}: ${att.evidence ?? ""}` : `${id} was reported again${again.lane ? ` by ${again.lane}` : ""} after its fix (cycle ${again.cycle ?? "?"}): the fix did not hold`);
          reopened.push(existing.id);
        }
      }
      const discretionary = !noReview ? GM.discretionaryFindings(gs,
        Math.max(0, (s.proposal_gate ? 0 : s.discretionary_wave_budget ?? 0) - (wave.gate?.discretionary ?? []).filter((entry) => entry.task_id).length),
        new Set(gs.findings.filter((f) => findingOwner(s, f.id)).map((f) => f.id)),
        new Set(gs.findings.filter((f) => !findingChecks[f.id] || (C.multi(s) && !repoForFinding(f.id))).map((f) => f.id))) : [];
      for (const entry of discretionary.filter(({ disposition }) => disposition === "scheduled")) {
        const f = gs.findings.find(({ id }) => id === entry.finding_id);
        const check = { ac: f.id, cmd: findingChecks[f.id] };
        const task = C.addTask(s, {
          title: `Discretionary finding ${f.id}: ${f.description.slice(0, 100)}`,
          plan_step: null, step_text: findingText(f), local_checks: [check], regression_check: check,
          source: "gate-finding",
          ...(C.multi(s) ? { repo: repoForFinding(f.id) } : {}),
        });
        C.giveFinding(s, f.id, task);
        entry.task_id = task.id;
        newTasks.push(task.id);
      }
      const scheduledBefore = (wave.gate?.discretionary ?? []).filter((entry) => entry.task_id);
      const recordedDiscretionary = [...scheduledBefore, ...discretionary];
      const gate = { cycle: gs.cycle, status: g.gate, ...(noReview ? { no_review: wave.gate_scope.why } : {}), discretionary: recordedDiscretionary, adopted, ...(cappedSettled ? { capped_settled: cappedSettled } : {}), unresolved: g.unresolved_must_fix, reasons: g.reasons, warnings: g.warnings, new_tasks: newTasks, reopened, auto_closed: autoClosed, recorded_at: H.nowIso() };
      fire("wave_gate", wave, g.gate === "OPEN" ? "recorded_open" : "recorded_held", { s, gs, outdated, receipts, verdict: g.gate, write() { wave.gate = gate; } });
      H.pushEvent(s, `wave ${wave.n} gate recorded: ${g.gate}${noReview ? ` without a review (standing verdict of cycle ${gs.cycle})` : ""}${newTasks.length ? `, ${newTasks.length} new task(s)` : ""}${autoClosed.length ? `, closed ${autoClosed.join(", ")} (landed)` : ""}`);
      H.saveRun(s);
      return {
        wave: wave.n,
        gate: g.gate,
        cycle: gs.cycle,
        resume_note: boundaryResumeNote(s),
        ...(noReview ? { no_review: wave.gate_scope.why } : {}),
        adopted,
        unresolved: g.unresolved_must_fix,
        reasons: g.reasons,
        warnings: g.warnings,
        new_tasks: newTasks,
        discretionary: recordedDiscretionary,
        reopened,
        auto_closed: autoClosed,
        ...(replaced.length ? { replaced_skipped: replaced } : {}),
        ...(followed.length ? { followed_by_task: followed } : {}),
        ...(bundleDropped.length ? { bundle_dropped: bundleDropped } : {}),
      };
    },
  };

  Object.assign(C, { gateOutdated, gateLanesOut, gateBusy });
}
