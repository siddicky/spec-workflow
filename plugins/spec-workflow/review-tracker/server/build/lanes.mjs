// A lane's iterations; tools: assign_lane_iteration, record_lane_iteration.
import fs from "node:fs";
import { resolveModelForEffort } from "../model-config.mjs";
import { guidanceText, launchConfiguration } from "../executor-guidance.mjs";
import { verificationTier } from "../verification-tier.mjs";
import path from "node:path";
import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as integrity from "../jev-integrity.mjs";
import { jevAvailability } from "../jev.mjs";
import * as ROUTER from "../router.mjs";
import { globToRe, isTestPath } from "../test-paths.mjs";
import * as OR from "../orchestration.mjs";
import * as REX from "../rex.mjs";
import { create, fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  DOC_PATH_RE, EXECUTORS, LANE_ACTIVE, SERVER_ROOT, attestationLocked, buildEffortFor, heldRefusal,
  hostReproSkipped, laneMcpConfig, repoRelativeFile, sha256, tamperFailures, taskPaths,
} from "./base.mjs";

export function installLanes(C) {
  const { tools, H } = C;
  // ---------- routing of executor iterations and attestations (model-routing plan step 4) ----------
  // The caller reads three things before, and outside, the routing block, with functions that cannot throw (the block's exception
  // handler needs them): the effective mode (PD-12), whether a fixed reason holds, and for an attestation the task's minimum tier.
  const routingModeNow = (s) => {
    try {
      const m = ROUTER.effectiveMode(s?.routing).mode;
      return m === "shadow" || m === "live" ? m : "off";
    } catch {
      return "off";
    }
  };
  // The fixed reason of an attestation, from stored run state; a record it cannot read counts as one that holds. Only a live
  // attestation can be fixed by an earlier attestation's settings (step 5's lock, from the task's attestation stamps); an
  // executor iteration has none.
  const routingFixedReason = (s, point, mode, task) => {
    if (point !== "attester") return null;
    try {
      if (mode !== "live") return null;
      if (!Array.isArray(s.routing?.decisions)) return "earlier attestation ran fixed settings";
      return attestationLocked(task, "live") ? "earlier attestation ran fixed settings" : null;
    } catch {
      return "earlier attestation ran fixed settings";
    }
  };
  // The minimum tier of an attestation (step 5's `min_tier`): the highest tier an attester already ran on the task, null when none
  // ran a tier (AC-7: the attester tier sequence never decreases). The saved decisions and the task's attestation stamps both
  // count, any verdict, FIXED included: a stamp is its own attempt's tier. null counts for nothing (the fixed settings; their
  // defect verdicts hold the lock instead); a tier the policy does not know counts as `high`. A record it does not
  // understand counts as `high`.
  const routingMinTier = (s, task, point) => {
    if (point !== "attester") return null;
    try {
      let top = null;
      const raise = (t) => {
        if (t === null || t === undefined) return;
        const rank = ROUTER.TIERS.indexOf(t);
        if (rank < 0) { top = "high"; return; }
        if (top !== "high" && (top === null || rank > ROUTER.TIERS.indexOf(top))) top = t;
      };
      for (const d of s.routing.decisions) {
        if (d?.point !== "attester" || d.task_id !== task.id) continue;
        raise(d.ran?.tier ?? null);
      }
      if (task.attest_runs !== undefined && task.attest_runs !== null) {
        if (!Array.isArray(task.attest_runs)) return "high";
        for (const r of task.attest_runs) raise(r?.ran_tier ?? null);
      }
      return top;
    } catch {
      return "high";
    }
  };
  // PD-2 test hook: the fake makes the routing block throw before its facts are built or after `decide` returned.
  const routingTestHook = () => {
    try {
      if (process.env.REVIEW_TRACKER_JEV_FAKE !== "1") return null;
      const v = JSON.parse(process.env.REVIEW_TRACKER_ROUTING_FAKE ?? "null")?.throw_in_block;
      return v === "before_facts" || v === "after_facts" ? v : null;
    } catch {
      return null;
    }
  };
  // The decision of a routing block that threw (step 4): a fallback `error` with `caught: true`; `state` and the facts but the two
  // pre-read ones are null. In `live`, with no fixed reason and a minimum tier whose menu entry exists, `ran` is that entry (D7).
  const caughtRoutingDecision = (s, a, err) => {
    const legacy = ROUTER.isLegacyMenu(s.routing?.menu);
    const fixedChoice = { vendor: a.fixed.vendor ?? null, model: a.fixed.model ?? null, effort: a.fixed.effort ?? null, tier: null };
    let ran = { ...fixedChoice };
    const guards = [];
    if (a.mode === "live" && !a.fixedReason && a.point === "attester" && ROUTER.TIERS.includes(a.minTier)) {
      const entry = legacy
        ? (Array.isArray(s.routing?.menu?.[fixedChoice.vendor]) ? s.routing.menu[fixedChoice.vendor].find((e) => e?.tier === a.minTier) : null)
        : ROUTER.effortOf(s.routing?.menu, fixedChoice.vendor, fixedChoice.model, a.minTier);
      if (entry) {
        ran = { vendor: fixedChoice.vendor, model: entry.model, effort: entry.effort, tier: a.minTier };
        guards.push({ guard: "monotonic", from: null, to: a.minTier, why: `an earlier defect set the minimum tier ${a.minTier}; a fallback never runs below it` });
      }
    }
    return {
      id: `d-${crypto.randomUUID()}`,
      point: a.point,
      ...(a.role ? { role: a.role } : {}),
      task_id: a.task.id,
      lane: a.lane.id,
      iteration: a.iteration,
      mode: a.mode,
      ...(legacy ? {} : { effort_only: true }),
      state: null,
      state_sha256: null,
      facts: { protected: null, streak: null, iteration: null, replan: null, prev_tier: null, min_tier: a.minTier ?? null, fixed_reason: a.fixedReason ?? null, locked_vendor: null, tests_docs_only: null, changed_lines: null },
      qset: ROUTER.ROUTING_QSET,
      jev_model: null,
      answers: null,
      answers_received: null,
      latency_ms: 0,
      jev_usage: null,
      policy_version: (ROUTER.policyFor(s.routing?.policy_version) ?? ROUTER.ROUTING_POLICY).version,
      trace: { demand: null, tier: null, guards },
      fixed_choice: fixedChoice,
      routed: { ...fixedChoice },
      rules_only: { tier: "fixed", label: "routing error", model: fixedChoice.model, effort: fixedChoice.effort },
      ran,
      fallback: "error",
      caught: true,
      error_detail: String(err?.message ?? err).slice(0, 300),
    };
  };
  // Resolve the effective diff base for from..to: when from is not an ancestor of to (e.g. a returned task's fresh
  // lane branched from an earlier wave's task.last_branch while waveBase has moved forward), use merge-base(from, to)
  // so earlier waves' merged files are never misreported as deleted or changed by this lane.
  // Inspect git merge-base between `from` and `to`: returns { ok, base, kind, detail }.
  // kind: "same" | "ancestor" | "unique" | "ambiguous" | "unresolved" | "not_commit" | "non_hex" | "invalid" | "synthetic".
  const HEX_SHA_RE = /^[0-9a-f]{7,64}$/i;
  const inspectDiffBase = (dir, from, to) => {
    if (H.git) return { ok: true, base: from, kind: "synthetic" };
    if (typeof from !== "string" || !from || typeof to !== "string" || !to)
      return { ok: false, base: from, kind: "invalid", detail: "missing commit sha for merge-base resolution" };
    if (from.includes("\0") || to.includes("\0") || !HEX_SHA_RE.test(from) || !HEX_SHA_RE.test(to)) {
      return { ok: false, base: from, kind: "non_hex", detail: `invalid commit sha (${from.replace(/\0/g, "\\0").slice(0, 10)}..${to.replace(/\0/g, "\\0").slice(0, 10)})` };
    }
    const toType = C.git(dir, ["cat-file", "-t", to], { allowFail: true })?.trim() ?? null;
    if (toType !== "commit") {
      return {
        ok: false,
        base: from,
        kind: toType ? "not_commit" : "unresolved",
        detail: toType
          ? `head ${to.slice(0, 10)} is a git ${toType}, not a commit`
          : `could not resolve commit ${to.slice(0, 10)}`,
      };
    }
    const toResolved = C.git(dir, ["rev-parse", "-q", "--verify", `${to}^{commit}`], { allowFail: true })?.trim() ?? null;
    if (!toResolved || !toResolved.toLowerCase().startsWith(to.toLowerCase())) {
      return { ok: false, base: from, kind: "not_commit", detail: `head ${to.slice(0, 10)} is a ref name, not a commit OID` };
    }
    const fromType = C.git(dir, ["cat-file", "-t", from], { allowFail: true })?.trim() ?? null;
    if (fromType !== "commit") {
      return {
        ok: false,
        base: from,
        kind: fromType ? "not_commit" : "unresolved",
        detail: fromType
          ? `base ${from.slice(0, 10)} is a git ${fromType}, not a commit`
          : `could not resolve commit ${from.slice(0, 10)}`,
      };
    }
    const fromResolved = C.git(dir, ["rev-parse", "-q", "--verify", `${from}^{commit}`], { allowFail: true })?.trim() ?? null;
    if (!fromResolved || !fromResolved.toLowerCase().startsWith(from.toLowerCase())) {
      return { ok: false, base: from, kind: "not_commit", detail: `base ${from.slice(0, 10)} is a ref name, not a commit OID` };
    }
    if (fromResolved === toResolved) return { ok: true, base: from, kind: "same", resolvedHead: toResolved };
    if (C.git(dir, ["merge-base", "--is-ancestor", fromResolved, toResolved], { allowFail: true }) !== null)
      return { ok: true, base: from, kind: "ancestor", resolvedHead: toResolved };
    const out = C.git(dir, ["merge-base", "--all", fromResolved, toResolved], { allowFail: true });
    if (out !== null) {
      const bases = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => HEX_SHA_RE.test(l));
      if (bases.length === 1) return { ok: true, base: bases[0], kind: "unique", resolvedHead: toResolved };
      if (bases.length > 1)
        return { ok: false, base: from, kind: "ambiguous", detail: `ambiguous merge-base between ${from.slice(0, 10)} and ${to.slice(0, 10)} (${bases.length} best ancestors); reconcile branches before continuing` };
    }
    return { ok: false, base: from, kind: "unresolved", detail: `could not resolve merge-base between ${from.slice(0, 10)} and ${to.slice(0, 10)}` };
  };
  const effectiveDiffBase = (dir, from, to) => {
    const res = inspectDiffBase(dir, from, to);
    return res.ok ? res.base : from;
  };
  // Shared ancestry check for a lane's wave base vs a candidate commit SHA.
  // Returns { kind: "ancestry", reason } if git cannot resolve a unique merge-base (unreadable repo, ambiguous
  // criss-cross merge, unrelated histories, non-commit object, ref name, branch mismatch when matchBranch is true,
  // or invalid/missing OID on a real lane branch), else { ok: true, base, wb }.
  const checkLaneAncestry = (s, lane, head, { matchBranch = false } = {}) => {
    const wave = (s.waves ?? []).find((w) => w.n === lane.wave) ?? null;
    if (!wave) return { ok: true, base: null, wb: null };
    if (typeof head !== "string" || !head) return { ok: false, kind: "ancestry", reason: `lane ${lane.id}: missing head_sha`, wb: null };
    if (head.includes("\0")) return { ok: false, kind: "ancestry", reason: `lane ${lane.id}: invalid head_sha`, wb: null };
    const lr = C.laneRepo(s, lane);
    const repo = C.repoPath(s, lr);
    const wb = C.waveBase(s, wave, lr);
    if (!wb) return { ok: true, base: wb, wb };
    if (H.git) return { ok: true, base: wb, wb };
    const res = inspectDiffBase(repo, wb, head);
    const gitReadable = C.git(repo, ["rev-parse", "--git-dir"], { allowFail: true }) !== null;
    const branchTip = gitReadable && lane.branch && !String(lane.branch).includes("\0")
      ? (C.git(repo, ["rev-parse", "-q", "--verify", `refs/heads/${lane.branch}^{commit}`], { allowFail: true })?.trim() ?? null)
      : null;
    if (res.ok) {
      if (matchBranch && branchTip && res.resolvedHead && branchTip !== res.resolvedHead) {
        return {
          ok: false,
          kind: "ancestry",
          reason: `lane ${lane.id}: result head ${head.slice(0, 10)} does not match branch ${lane.branch} (${branchTip.slice(0, 10)})`,
          wb,
        };
      }
      return { ok: true, base: res.base, wb };
    }
    // Exempt only pure synthetic test fixtures: git repo is readable, head is not dash-prefixed or any git
    // object/ref (neither commit nor blob/tree/tag/ref), and the lane's git branch was never created by lane-iter.
    const headIsAnyObject = gitReadable && !head.startsWith("-") && C.git(repo, ["cat-file", "-e", head], { allowFail: true }) !== null;
    const branchExists = branchTip !== null || (gitReadable && lane.branch && !String(lane.branch).includes("\0") && C.git(repo, ["rev-parse", "-q", "--verify", `refs/heads/${lane.branch}`], { allowFail: true }) !== null);
    if ((res.kind === "unresolved" || res.kind === "non_hex") && gitReadable && !head.startsWith("-") && !headIsAnyObject && !branchExists)
      return { ok: true, base: wb, wb, synthetic: true };
    return { ok: false, kind: "ancestry", reason: `lane ${lane.id}: ${res.detail}`, wb };
  };
  // Single receipt validator shared by record_lane_iteration, resultUnusable, impl_status, reset_lane, and
  // laneFinishedUnrecorded so a malformed or ancestry-failing receipt can never strand a lane.
  const isPlainObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const validateIterationReceipt = (s, lane, r) => {
    if (!isPlainObj(r))
      return { ok: false, reason: "malformed result.json (expected object)" };
    if (r.iter !== undefined && r.iter !== lane.current_iter)
      return { ok: false, reason: `stale or malformed result.json (iter ${r.iter}, expected ${lane.current_iter})` };
    if (r.error)
      return { ok: false, reason: String(r.error), recordReason: `iteration failed in the runner: ${r.error} — reset_lane and re-dispatch` };
    if (r.iter !== lane.current_iter || !Array.isArray(r.checks))
      return { ok: false, reason: `stale or malformed result.json (iter ${r.iter}, expected ${lane.current_iter})` };
    if (r.checks.some((c) => !isPlainObj(c)))
      return { ok: false, reason: "malformed result.json (checks entries must be objects)" };
    if (Array.isArray(r.base_checks) && r.base_checks.some((c) => !isPlainObj(c)))
      return { ok: false, reason: "malformed result.json (base_checks entries must be objects)" };
    if (r.changed_files !== undefined && r.changed_files !== null && (!Array.isArray(r.changed_files) || r.changed_files.some((f) => typeof f !== "string" && (!isPlainObj(f) || typeof f.path !== "string"))))
      return { ok: false, reason: "malformed result.json (changed_files must be an array of paths or change records)" };
    if (r.repros !== undefined && r.repros !== null && (!Array.isArray(r.repros) || r.repros.some((x) => !isPlainObj(x))))
      return { ok: false, reason: "malformed result.json (repros entries must be objects)" };
    if (r.check_inputs_modified !== undefined && r.check_inputs_modified !== null && !Array.isArray(r.check_inputs_modified))
      return { ok: false, reason: "malformed result.json (check_inputs_modified must be an array)" };
    if (r.test_files_changed !== undefined && r.test_files_changed !== null && (!isPlainObj(r.test_files_changed) || ["modified", "deleted", "added"].some((k) => r.test_files_changed[k] !== undefined && !Array.isArray(r.test_files_changed[k]))))
      return { ok: false, reason: "malformed result.json (test_files_changed must be an object of arrays)" };
    if (r.conflict !== undefined && r.conflict !== null) {
      if (!isPlainObj(r.conflict) || (r.conflict.failure !== undefined && r.conflict.failure !== null && typeof r.conflict.failure !== "string") || (r.conflict.unresolved !== undefined && !Array.isArray(r.conflict.unresolved)))
        return { ok: false, reason: "malformed result.json (conflict must be an object with a string failure and an unresolved array)" };
      // the runner skips setup and the baselines before the executor only for a lane resolving a merge conflict
      if (!lane.conflict_branch)
        return { ok: false, reason: `result.json skipped setup and baselines before the executor for a merge conflict, but lane ${lane.id} has no conflict branch` };
    }
    if (typeof r.head_sha !== "string" || !r.head_sha)
      return { ok: false, reason: "result.json has no head_sha" };
    if (r.head_sha.includes("\0"))
      return { ok: false, reason: "result.json has invalid head_sha" };
    const anc = checkLaneAncestry(s, lane, r.head_sha, { matchBranch: true });
    if (!anc.ok) return { ok: false, reason: anc.reason };
    return { ok: true, anc };
  };
  // Check whether a lane has an unresolvable/ambiguous ancestry relative to its wave base, or pre-upgrade facts /
  // attestation recorded against a non-ancestor wave base instead of merge-base(wb, head).
  // Returns { kind: "ancestry" | "stale_facts" | "stale_attest", reason } or null when clean.
  const divergentLaneIssue = (s, lane, { checkAttest = false } = {}) => {
    if (H.git || !lane.last_head_sha) return null;
    const anc = checkLaneAncestry(s, lane, lane.last_head_sha);
    if (!anc.ok) return { kind: "ancestry", reason: anc.reason };
    if (!anc.wb || anc.base === anc.wb) return null;
    if (lane.facts && lane.facts.diff_base !== anc.base)
      return {
        kind: "stale_facts",
        reason: `lane ${lane.id} was recorded before the merge-base diff fix (wave base ${anc.wb.slice(0, 10)} vs merge-base ${anc.base.slice(0, 10)}) — run reset_lane ${lane.id} and re-run the iteration`,
      };
    if (checkAttest && lane.attest && lane.attest.diff_base !== anc.base)
      return {
        kind: "stale_attest",
        reason: `lane ${lane.id} attestation was assigned before the merge-base diff fix (wave base ${anc.wb.slice(0, 10)} vs merge-base ${anc.base.slice(0, 10)}) — re-assign with assign_lane_attest`,
      };
    return null;
  };
  // `git diff --numstat` of a range as IC-5a diffstat rows (a binary file's counts are null).
  const numstatOf = (dir, range) => {
    const out = C.git(dir, ["diff", "--numstat", "--no-renames", "-z", range], { raw: true });
    const rows = [];
    for (const rec of out.split("\0")) {
      if (!rec) continue;
      const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(rec);
      if (!m) throw new Error("unreadable numstat row");
      rows.push({ path: m[3], added: m[1] === "-" ? null : Number(m[1]), removed: m[2] === "-" ? null : Number(m[2]) });
    }
    return rows;
  };
  const isTestOrDocsPath = (s, lane, p) => isTestPath(p, C.laneTestPaths(s, lane)) || DOC_PATH_RE.test(p);
  // {tests_docs_only, changed_lines} of a diffstat: unknown (null) for an empty one; the line count is unknown with a binary file.
  const sizeOfDiff = (s, lane, rows) => ({
    tests_docs_only: rows.length ? rows.every((r) => isTestOrDocsPath(s, lane, r.path)) : null,
    changed_lines: rows.every((r) => r.added !== null && r.removed !== null) ? rows.reduce((t, r) => t + r.added + r.removed, 0) : null,
  });
  // Whether any of `paths` is a protected path of the lane's repo.
  const touchesProtected = (s, lane, paths) => {
    const res = C.laneProtected(s, lane).map((g) => globToRe(g));
    return paths.some((p) => res.some((re) => re.test(p)));
  };
  // The facts every build decision carries (IC-1), except `tests_docs_only` and `changed_lines`, which the caller adds from its own
  // diff. A protected fact that cannot be read counts as true.
  const buildFacts = (s, task, lane, { iteration, rows, locked, minTier, fixedReason }) => {
    let prot = true;
    try {
      const names = new Set(taskPaths(task));
      for (const r of rows) names.add(r.path);
      prot = touchesProtected(s, lane, [...names]);
    } catch {
      prot = true;
    }
    let replan = false;
    try {
      replan = OR.replanFor(s, task, C.laneDirOf(s)) != null;
    } catch {
      replan = false;
    }
    // the task's last executor tier: the stamp of the last executor assignment, so an iteration that ran the fixed
    // settings (routing off, kill switch, fallback, shadow — no decision or a tier-less one) makes prev_tier null
    // instead of falling back to an older routed iteration (P-7.8)
    const last = Array.isArray(task.exec_runs) ? task.exec_runs.at(-1) : null;
    const prevTier = ROUTER.TIERS.includes(last?.ran_tier) ? last.ran_tier : null;
    return {
      protected: prot,
      streak: OR.reviewStatus(s, task, C.laneDirOf(s)).streak,
      iteration,
      replan,
      prev_tier: prevTier,
      min_tier: minTier,
      fixed_reason: fixedReason,
      locked_vendor: EXECUTORS.includes(task.routing_vendor) ? task.routing_vendor : null,
      tests_docs_only: null,
      changed_lines: null,
    };
  };
  const flagCount = (lane) => {
    const fl = lane.facts?.integrity_flags;
    return (fl?.likely_weakened?.length ?? 0) + (fl?.test_disabled?.length ?? 0);
  };
  // The one routing call of an assignment. `a`: {point, role, task, lane, iteration, mode, fixed, fixedReason, minTier, inputs()},
  // `inputs()` returns {state, facts} and may throw. Returns the decision appended to routing.decisions (the caller's save keeps
  // it), or null when routing is off (nothing recorded). `decide` is called at most once; any exception becomes the one caught decision.
  const routeAssignment = (s, a) => {
    let decision = null;
    try {
      const hook = routingTestHook();
      if (hook === "before_facts") throw new Error("test hook: the routing block threw before its facts");
      const { state, facts } = a.inputs();
      decision = ROUTER.decide({
        state, facts, menu: s.routing.menu, legacy_saved_run: ROUTER.isLegacyMenu(s.routing.menu), ceiling: s.routing.ceiling ?? null, fixed: a.fixed, mode: s.routing,
        point: a.point, role: a.role, lane: a.lane.id, task_id: a.task.id, iteration: a.iteration,
      });
      if (hook === "after_facts") throw new Error("test hook: the routing block threw after its decision");
      const high = a.mode === "live" && a.executorHigh ? ROUTER.executorHighChoice(decision.ran, a.executorHigh) : decision.ran;
      if (a.mode === "live" && a.executorHigh) decision.executor_high = a.executorHigh;
      if (high !== decision.ran) {
        decision.ran = high;
      } else if (a.mode === "live" && a.effortCeiling) {
        const capped = ROUTER.capExecutorEffort(decision.ran, a.effortCeiling);
        decision.effort_ceiling = a.effortCeiling;
        decision.ran = capped.choice;
        if (capped.clamp) decision.effort_clamp = capped.clamp;
      }
    } catch (err) {
      decision = caughtRoutingDecision(s, a, err);
    }
    if (!decision) return null;
    try {
      (s.routing.decisions ??= []).push(decision);
    } catch {}
    return decision;
  };
  // Browser and visual verification task detection (dispatched to stages.build.visual from server/models.json).
  const VISUAL_HARNESS_RE = /\b(?:playwright|cypress|puppeteer|storybook|agent-browser|orca\s+(?:browser|computer)|cua-driver|visual[- ]parity|screenshot|toHaveScreenshot|axe-core|lighthouse)\b/i;
  const VISUAL_FILE_RE = /(?:^|\/)(?:e2e|playwright|cypress)\/.*\.(?:spec|test)\.[jt]sx?$|\.(?:visual|screenshot)\.(?:spec|test)\.[jt]sx?$/i;
  const VISUAL_RECEIPT_EXT_RE = /\.(?:png|jpe?g|webp|gif|webm|mp4|har)$/i;
  const VISUAL_STEP_MARKER_RE = /\[visual\]|\bVisual verification:|\bVerification profile:\s*visual-parity\b/i;
  const taskChecksText = (task) => (task.local_checks ?? []).map((c) => String(c.cmd ?? "")).filter(Boolean);
  const isDedicatedVisualTask = (s, task) => {
    const eng = s.engineering_task_profiles?.[task.id] ?? s.engineering_profile;
    if (eng === "visual-parity") return true;
    const text = `${task.title ?? ""}\n${task.step_text ?? ""}`;
    if (VISUAL_STEP_MARKER_RE.test(text)) return true;
    const checks = taskChecksText(task);
    const paths = taskPaths(task);
    const checksAllVisual = checks.length > 0 && checks.every((c) => VISUAL_HARNESS_RE.test(c));
    const pathsAllVisual = paths.length > 0 && paths.every((p) => VISUAL_FILE_RE.test(p));
    if (checksAllVisual && (!paths.length || pathsAllVisual)) return true;
    if (pathsAllVisual && !checks.length) return true;
    return false;
  };
  const hasVisualQaReceipts = (lane) => {
    try {
      const files = fs.readdirSync(lane?.qa_dir ?? "");
      return files.some((f) => !f.startsWith(".") && VISUAL_RECEIPT_EXT_RE.test(f));
    } catch {
      return false;
    }
  };
  const needsVisualAttest = (s, task, lane = null) => {
    if (isDedicatedVisualTask(s, task)) return true;
    if (taskChecksText(task).some((c) => VISUAL_HARNESS_RE.test(c))) return true;
    if (taskPaths(task).some((p) => VISUAL_FILE_RE.test(p))) return true;
    if (lane && hasVisualQaReceipts(lane)) return true;
    return false;
  };
  // The settings an executor iteration launches with when the decision does not say: visual lanes use visual_provider/visual_model,
  // ordinary lanes use the run's own executor settings (or the other vendor's defaults from models.json).
  const executorFixedSettings = (s, vendor, lane = null) => {
    if (lane?.visual && s.visual_provider && vendor === s.visual_provider) {
      const eff = buildEffortFor(vendor);
      const synced = resolveModelForEffort(vendor, s.visual_model ?? s.model_defaults?.[vendor] ?? null, eff);
      return { model: synced.model, effort: synced.effort ?? eff, advisor: null };
    }
    if (lane?.reference_oracle && vendor === lane.executor) {
      const eff = buildEffortFor(vendor);
      const synced = resolveModelForEffort(vendor, lane.executor_model ?? s.model_defaults?.[vendor] ?? null, eff);
      return { model: synced.model, effort: synced.effort ?? eff, advisor: null };
    }
    // a lane created before set_run_executor keeps the executor settings it was created with (lane.executor_pinned)
    const own = lane?.executor_pinned && vendor === lane.executor ? lane.executor_pinned : (vendor === s.executor ? s : null);
    if (own) {
      const rawModel = own.executor_model ?? s.model_defaults?.[vendor] ?? null;
      const synced = resolveModelForEffort(vendor, rawModel, own.executor_effort ?? null);
      return { model: synced.model, effort: synced.effort ?? (own.executor_effort ?? null), advisor: own.executor_advisor_model ?? null };
    }
    const rawModel = s.model_defaults?.[vendor] ?? null;
    const eff = buildEffortFor(vendor);
    const synced = resolveModelForEffort(vendor, rawModel, eff);
    return { model: synced.model, effort: synced.effort ?? eff, advisor: vendor === "claude" ? (s.executor_advisor_model ?? null) : null };
  };

  // The effort ceiling of an ordinary lane (routing.cap_executor_effort): the run's executor_effort, or the one a lane
  // created before set_run_executor was pinned with. Visual lanes and lanes on another vendor have none.
  const laneEffortCeiling = (s, lane) => {
    if (!s.routing?.cap_executor_effort || lane.visual) return null;
    if (lane.executor_pinned) return lane.executor === lane.executor_pinned.executor ? (lane.executor_pinned.executor_effort ?? null) : null;
    return lane.executor === s.executor ? (s.executor_effort ?? null) : null;
  };

  // The model high-tier iterations of an ordinary lane run (executor_high), or null. A lane created before set_run_executor
  // keeps the one it was pinned with; visual and reference lanes have their own settings and never use it.
  const laneExecutorHigh = (s, lane) => {
    if (lane.visual || lane.reference_oracle) return null;
    const own = lane.executor_pinned
      ? (lane.executor === lane.executor_pinned.executor ? lane.executor_pinned : null)
      : (lane.executor === s.executor ? s : null);
    return own?.executor_high ? { vendor: lane.executor, ...own.executor_high } : null;
  };

  tools.assign_lane_iteration = {
    description:
      "Optional executor_timeout_sec overrides this assignment only and requires executor_timeout_reason. Optional operator_note is guidance for this assignment only, persisted in lane.operator_notes and shown to every reviewer and the final report; it exempts no checks. Assign the next execute->check iteration of a picked task. A pending/returned task with no active lane gets a NEW lane (iterations 0, branch spec-ralph/<slug>-<run8>/<task>-l<n>, starting from the task's last_branch when it has one). `iteration` is the lane's run number (the iter-<n> directory). Refuses while an iteration is in flight, while the lane awaits attestation, or when the lane is at lane_iter_cap. A merge-conflict task's lane starts from the integration head and merges the conflicting branch --no-commit. Writes the prompt/checks files and returns the lane-iter command to launch as a background Bash task. When the task holds reproductions (repro_handoff, default true) they go to lane-iter in repros.json (the answer's repros {to_verify, carried, not_kept}): a proposed one is written into the worktree and run on the lane's commit before the executor runs, and is kept (status 'verified') only when it exits non-zero because a test failed (not a timeout, exit 126/127, a runner that found no test, an infrastructure failure, a command naming a missing test file, or no failure output), else removed and 'rejected' with the reason; a verified one is put back when the worktree lacks it and run; the executor's prompt gets a Reproductions section (verified ones as checks it must make pass, rejected ones as findings in prose) and each verified one is a check of the iteration that must pass.",
    schema: { type: "object", required: ["run_id", "task_id"], properties: { run_id: { type: "string" }, task_id: { type: "string" }, review_rule: {
      type: "object", required: ["rule", "command", "fails_with", "passes_with"],
      properties: { rule: { type: "string" }, command: { type: "string" }, fails_with: { type: "string" }, passes_with: { type: "string" } },
    }, executor_timeout_sec: { type: "integer", minimum: 1, maximum: 86400 }, executor_timeout_reason: { type: "string", maxLength: 2000, description: "required with executor_timeout_sec" }, operator_note: { type: "string", maxLength: 8000, description: "guidance for this assignment only; persisted and shown to reviewers, never exempts checks" } } },
    run(params) {
      if (params.operator_note !== undefined) H.requireString(params.operator_note, "operator_note", { max: 8000 });
      if (params.executor_timeout_sec !== undefined) {
        H.requireInt(params.executor_timeout_sec, "executor_timeout_sec", { min: 1 });
        if (params.executor_timeout_sec > 86400) refuse("assign_lane_iteration.timeout_too_large", "executor_timeout_sec must be <= 86400");
        H.requireString(params.executor_timeout_reason, "executor_timeout_reason (required with executor_timeout_sec)", { max: 2000 });
      } else if (params.executor_timeout_reason !== undefined) {
        refuse("assign_lane_iteration.timeout_reason_unused", "executor_timeout_reason only applies with executor_timeout_sec");
      }
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      C.noAbort(s);
      C.noPause(s);
      const task = C.taskOf(s, params.task_id);
      const heldLane = s.lanes.find((l) => l.task_id === task.id && l.status === "held");
      if (heldLane) refuse("assign_lane_iteration.lane_held", heldRefusal(heldLane));
      if (params.review_rule !== undefined) {
        const rule = params.review_rule;
        for (const field of ["rule", "command", "fails_with", "passes_with"]) {
          H.requireString(rule?.[field], `review_rule.${field}`, { max: 2000 });
          if (rule[field].includes("\n")) refuse("assign_lane_iteration.review_rule_multiline", `review_rule.${field} must be one line`);
        }
        const contract = { rule: rule.rule, command: rule.command, fails_with: rule.fails_with, passes_with: rule.passes_with };
        if (contract.fails_with === contract.passes_with) refuse("assign_lane_iteration.review_rule_same_observation", "the failing and passing observations must differ");
        if (!task.local_checks.some((check) => check.cmd === contract.command && !C.isDelta(check))) refuse("assign_lane_iteration.review_rule_check_unknown", "review rule must select an approved local check");
        if (task.review_rule && !isDeepStrictEqual(task.review_rule, contract)) refuse("assign_lane_iteration.review_rule_exists", "this task already has an agreed review rule");
        task.review_rule = contract;
      }
      const wave = C.needWave(s);
      if (!wave.task_ids.includes(task.id)) refuse("assign_lane_iteration.not_picked", `${task.id} was not picked in wave ${wave.n} (picked: ${wave.task_ids.join(", ") || "none"})`);
      if (wave.merge) refuse("assign_lane_iteration.wave_merged", `wave ${wave.n} is already merged — route_wave the next wave`);
      let lane = s.lanes.find((l) => l.task_id === task.id && LANE_ACTIVE.has(l.status));
      if (lane) {
        if (lane.status === "running") refuse("assign_lane_iteration.iteration_in_flight", `lane ${lane.id}: iteration ${lane.current_iter} is in flight — record_lane_iteration when lane-iter exits, or reset_lane`);
        if (lane.status === "attesting") refuse("assign_lane_iteration.awaits_attestation", `lane ${lane.id} awaits attestation — assign_lane_attest / record_lane_attest`);
        if (lane.iterations >= s.lane_iter_cap) refuse("assign_lane_iteration.iter_cap", `lane ${lane.id} reached lane_iter_cap ${s.lane_iter_cap}`);
      } else {
        if (task.status !== "pending" && task.status !== "returned") refuse("assign_lane_iteration.task_not_open", `${task.id} is ${task.status}; only pending/returned tasks get a lane`);
        const tr = C.taskRepo(s, task);
        if (C.multi(s) && !tr) refuse("assign_lane_iteration.task_without_repo", `${task.id} is not bound to a repo of this workspace run (repos: ${C.repoIds(s).join(", ")})`);
        const wb = C.waveBase(s, wave, tr);
        const n = ++s.lane_seq;
        // a repair task's every lane merges its conflict branch, also one that continues a returned lane's branch: that branch
        // may hold the merge unfinished (never committed) or committed with markers, and lane-iter finds either
        // (a branch that already contains the merge makes the merge a no-op)
        const useConflict = Boolean(task.conflict_branch);
        const referenceOracle = task.reference_for ?? null;
        const visualTask = !referenceOracle && isDedicatedVisualTask(s, task);
        const laneExecutor = referenceOracle ? s.attester : visualTask && s.visual_provider ? s.visual_provider : s.executor;
        lane = {
          id: `L-${n}`,
          task_id: task.id,
          wave: wave.n,
          worktree: C.sr(s, "worktrees", `L-${n}`),
          branch: `spec-ralph/${s.slug}-${s.run8}/${task.id}-l${n}`,
          ...(C.multi(s) ? { repo: tr } : {}),
          start_from: task.last_branch ?? wb,
          conflict_branch: useConflict ? task.conflict_branch : null,
          port: C.lanePort(s, n),
          qa_dir: C.od(s, "lanes", `L-${n}`, "qa"),
          executor: laneExecutor,
          ...(referenceOracle
            ? { executor_model: s.attester_model ?? null, reference_oracle: referenceOracle, executor_reason: `reference oracle ${referenceOracle}` }
            : {}),
          ...(visualTask ? { visual: true } : {}),
          iterations: 0,
          current_iter: 0,
          out_dir: null,
          pid_file: null,
          child_pid_file: null,
          last_check_output: null,
          last_head_sha: null,
          attest: null,
          merged: false,
          status: create("lane", "created", { s, wave, task }), // interrupted: a placeholder, set to running below
          history: [],
        };
        s.lanes.push(lane);
        wave.lanes.push(lane.id);
      }
      const exe = H.resolveCompanion(lane.executor);
      if (!exe && !process.env.SPEC_RALPH_EXECUTOR_CMD) refuse("assign_lane_iteration.no_companion", `no ${lane.executor} companion found (REVIEW_TRACKER_COMPANION_ROOT) and SPEC_RALPH_EXECUTOR_CMD is unset`);

      // the run number: the lane's iterations so far plus one (an interrupted dispatch is re-dispatched under its own number)
      const k = lane.status === "interrupted" && lane.current_iter > lane.iterations ? lane.current_iter : lane.iterations + 1;
      const laneDir = C.od(s, "lanes", lane.id);
      const dispatchId = crypto.randomUUID();
      const outDir = path.join(laneDir, s.review_contract_version !== 0 && lane.status === "interrupted" && lane.current_iter > 0 ? `iter-${k}-${dispatchId}` : `iter-${k}`);
      const previous = lane.iterations;
      let lastResult = null;
      if (previous > 0) {
        const entry = lane.history.findLast((row) => row.iter === previous && row.head_sha);
        const recorded = entry?.result_path ?? (lane.last_check_output ? path.join(lane.last_check_output, "result.json") : null);
        const file = recorded ?? path.join(laneDir, `iter-${previous}`, "result.json");
        try {
          lastResult = C.readJson(file, "previous iteration result");
          if (lastResult?.iter !== previous || !Array.isArray(lastResult.checks) ||
              (entry && lastResult.head_sha !== entry.head_sha) ||
              (entry?.result_sha256 && sha256(JSON.stringify(lastResult)) !== entry.result_sha256)) {
            refuse("assign_lane_iteration.previous_result_mismatch", `previous iteration result does not match recorded attempt ${entry?.attempt_id ?? previous}: ${file}`);
          }
        } catch (err) {
          if (recorded) throw err;
          lastResult = null;
        }
      }
      const effectiveTimeout = params.executor_timeout_sec ?? s.executor_timeout_sec ?? 1800;
      const configuredExe = executorFixedSettings(s, lane.executor, lane);
      // Visual and failover lanes use their own provider settings. The saved
      // primary executor budget applies to ordinary assignments on that provider.
      const effortCeiling = laneEffortCeiling(s, lane);
      let cappedFixed = { choice: configuredExe };
      if (effortCeiling) {
        try {
          cappedFixed = ROUTER.capExecutorEffort({ ...configuredExe, vendor: lane.executor }, effortCeiling);
        } catch (err) {
          refuse("assign_lane_iteration.effort_invalid", `executor_effort: ${err.message}`);
        }
      }
      const fixedExe = cappedFixed.choice;
      fs.mkdirSync(outDir, { recursive: true });
      fs.rmSync(path.join(outDir, "result.json"), { force: true });
      const checksFile = path.join(laneDir, "checks.json");
      const checks = task.local_checks;
      const laneApproved = C.approvedEditsAt(task, C.waveBase(s, wave, C.laneRepo(s, lane)));
      fs.writeFileSync(checksFile, JSON.stringify(C.withBaseline(s, checks).map((c) => C.withOracle(s, c, laneApproved)), null, 2) + "\n");
      const reviewRuleFile = task.review_rule ? path.join(outDir, "review-rule.json") : null;
      if (reviewRuleFile) fs.writeFileSync(reviewRuleFile, JSON.stringify(task.review_rule));
      const promptFile = path.join(outDir, "prompt.md");
      const assignedAt = H.nowIso();
      if (params.operator_note !== undefined) {
        lane.operator_notes ??= [];
        lane.operator_notes.push({ iter: k, at: assignedAt, text: params.operator_note });
      }
      const reviewRulePrompt = task.review_rule ? `\n## Agreed review rule\n${task.review_rule.rule}\nCheck: ${task.review_rule.command}\n` : "";
      fs.writeFileSync(promptFile, C.lanePrompt(s, task, lane, k, lastResult, wave) + reviewRulePrompt + (params.operator_note !== undefined
        ? `\n## Operator guidance for this assignment\n${params.operator_note}\nThis guidance does not exempt any harness check or replace the approved plan.\n` : ""));
      fs.mkdirSync(lane.qa_dir, { recursive: true });
      // the task's reproductions (finding-to-test handoff): lane-iter verifies, restores and runs them before the executor
      const reproPlan = C.writeReprosFile(s, task, lane, outDir);
      const counterexamples = C.taskCounterexamples(s, task).kept;
      const counterexamplesFile = counterexamples.length ? path.join(outDir, "counterexamples.json") : null;
      if (counterexamplesFile) fs.writeFileSync(counterexamplesFile, JSON.stringify({ counterexamples }, null, 2) + "\n");
      else fs.rmSync(path.join(outDir, "counterexamples.json"), { force: true });
      const engineering = s.engineering_task_profiles?.[task.id] ?? s.engineering_profile;
      const verification = { ...verificationTier({
        checks, approvedRuntime: Boolean(s.runtime),
        runtimeClaims: s.runtime ? C.withoutFinalManual(s, C.laneRuntimeClaims(s, task, checks)) : [],
        reproductions: [...(reproPlan?.to_verify ?? []), ...(reproPlan?.carried ?? [])],
      }), ...(engineering ? { engineering_profile: engineering } : {}) };
      // property pins: the first iteration of a lane of the task that delivers a property AC starts with the approved
      // model files (lane-iter --place-file); a later iteration keeps what the lane has, so a deleted bound file stays
      // missing and the binding check names it
      const placeFiles = lane.iterations === 0 ? C.modelFilesFor(s, task, C.laneRepo(s, lane)) : [];
      const placeFile = placeFiles.length ? path.join(outDir, "place.json") : null;
      if (placeFile) fs.writeFileSync(placeFile, JSON.stringify({ files: placeFiles }, null, 2) + "\n");
      const setupFile = path.join(laneDir, "setup.json");
      const lr = C.laneRepo(s, lane);
      const laneBase = C.waveBase(s, wave, lr);
      fs.writeFileSync(setupFile, JSON.stringify(C.repoOf(s, lr).setup_cmds ?? [], null, 2) + "\n");
      // PD-10: the recipe's secret files go into the lane worktree before its setup commands run (the place file is applied after setup)
      const laneSecrets = C.secretFilesOf(s, lr);
      const secretsFile = laneSecrets.length ? path.join(laneDir, "secret-files.json") : null;
      if (secretsFile) fs.writeFileSync(secretsFile, JSON.stringify({ files: laneSecrets }, null, 2) + "\n");
      const qaServers = s.qa_mcp_servers ?? {};
      const mcpFile = path.join(laneDir, "qa-mcp.json");
      const useMcp = Object.keys(qaServers).length > 0;
      if (useMcp) fs.writeFileSync(mcpFile, JSON.stringify(laneMcpConfig(qaServers, { QA_DIR: lane.qa_dir, PORT: String(lane.port) }), null, 2) + "\n");

      lane.current_iter = k;
      lane.out_dir = outDir;
      lane.prompt_file = promptFile;
      lane.checks_file = checksFile;
      lane.setup_file = setupFile;
      lane.pid_file = path.join(outDir, "lane.pid");
      lane.child_pid_file = path.join(outDir, "child.pid");
      const executor = exe ?? process.env.SPEC_RALPH_EXECUTOR_CMD;
      fire("lane", lane, "dispatched", { s, wave, task, executor });
      lane.assigned_at = assignedAt;
      lane.attempt_id = dispatchId;
      lane.executor_timeout_sec = effectiveTimeout;
      lane.executor_timeout_reason = params.executor_timeout_reason?.trim() ?? null;
      lane.attempts ??= [];
      lane.attempts.push({
        attempt_id: dispatchId, iter: k, assigned_at: assignedAt, out_dir: outDir,
        executor_timeout_sec: effectiveTimeout, executor_timeout_reason: lane.executor_timeout_reason,
      });
      fire("task", task, "assigned", { s, wave, executor });
      // model routing (plan step 4): one decision per assignment, before the command is built. Off: nothing is recorded and the
      // settings are today's. Shadow: the decision is recorded and its `ran` is the fixed settings. Live: the command carries `ran`.
      let effortClamp = cappedFixed.clamp;
      const routeMode = routingModeNow(s);
      let launchExe = fixedExe;
      // the tier this iteration launches at (step 5's prev_tier reads the stamp): null when it runs the fixed
      // settings — routing off, the kill switch, a fallback or a shadow assignment
      let launchTier = null;
      if (routeMode !== "off") {
        const fixedReason = routingFixedReason(s, "executor", routeMode);
        const decision = routeAssignment(s, {
          point: "executor", role: "executor", task, lane, iteration: k, mode: routeMode, fixedReason, minTier: null, effortCeiling,
          executorHigh: laneExecutorHigh(s, lane),
          fixed: { vendor: lane.executor, model: fixedExe.model, effort: fixedExe.effort, tier: null },
          inputs: () => {
            // the previous iteration's numstat (its recorded base and head); the first iteration reads the step's own paths
            let rows = [];
            let size = { tests_docs_only: null, changed_lines: null };
            if (previous > 0) {
              if (lastResult?.base_sha && lastResult?.head_sha) {
                rows = numstatOf(C.repoPath(s, lr), `${lastResult.base_sha}..${lastResult.head_sha}`);
                size = sizeOfDiff(s, lane, rows);
              }
            } else {
              const own = taskPaths(task);
              size.tests_docs_only = own.length ? own.every((p) => isTestOrDocsPath(s, lane, p)) : null;
            }
            // the lane's diff since the wave base counts for the protected-path fact
            const sinceRaw = lane.last_head_sha ?? lane.start_from;
            const since = sinceRaw && !HEX_SHA_RE.test(sinceRaw)
              ? (C.git(C.repoPath(s, lr), ["rev-parse", "-q", "--verify", `${sinceRaw}^{commit}`], { allowFail: true }) ?? sinceRaw)
              : sinceRaw;
            const diffFrom = since && laneBase && since !== laneBase ? effectiveDiffBase(C.repoPath(s, lr), laneBase, since) : null;
            const diff = diffFrom && diffFrom !== since ? numstatOf(C.repoPath(s, lr), `${diffFrom}..${since}`) : [];
            const facts = { ...buildFacts(s, task, lane, { iteration: k, rows: diff, minTier: null, fixedReason }), ...size };
            const review = OR.reviewStatus(s, task, C.laneDirOf(s));
            const state = ROUTER.buildLaneState({
              task_id: task.id, title: task.title, step_text: task.step_text, files: taskPaths(task), stakes: s.stakes_lines ?? [], role: "executor",
              iteration: k, reviews: review.records.length, streak: review.streak, integrity_flags: flagCount(lane),
            }, "executor");
            return { state, facts };
          },
        });
        if (decision?.ran?.vendor === lane.executor) {
          effortClamp = decision.effort_clamp ?? (decision.ran.effort === fixedExe.effort ? cappedFixed.clamp : undefined);
          launchExe = { ...fixedExe, model: decision.ran.model ?? null, effort: decision.ran.effort ?? null };
          // a high-tier model that is the run's advisor does not advise itself
          if (decision.executor_high && launchExe.advisor && launchExe.advisor === launchExe.model) launchExe.advisor = null;
          if (ROUTER.TIERS.includes(decision.ran.tier)) launchTier = decision.ran.tier;
        }
      }
      (task.exec_runs ??= []).push({
        ts: assignedAt, iter: k, ran_tier: launchTier,
        ...(effortClamp ? { effort_clamp: effortClamp } : {}),
      });
      const args = [
        "--repo", C.repoPath(s, lr), "--worktree", lane.worktree, "--branch", lane.branch, "--base", lane.start_from,
        ...(lane.conflict_branch ? ["--conflict-branch", lane.conflict_branch] : []),
        ...(exe ? ["--executor", exe, "--executor-lane", lane.executor] : []),
        ...(exe && launchExe.model ? ["--executor-model", launchExe.model] : []),
        ...(exe && launchExe.advisor ? ["--executor-advisor-model", launchExe.advisor] : []),
        ...(exe && launchExe.effort ? ["--executor-effort", launchExe.effort] : []),
        "--prompt-file", promptFile, "--checks-file", checksFile, "--setup-file", setupFile, "--qa-dir", lane.qa_dir, "--port", String(lane.port),
        ...(useMcp ? ["--qa-mcp-config", mcpFile] : []),
        "--out-dir", outDir, "--iter", String(k),
        ...(reproPlan ? ["--repros-file", reproPlan.file] : []),
        ...(reviewRuleFile ? ["--review-rule-file", reviewRuleFile] : []),
        ...(placeFile ? ["--place-file", placeFile] : []),
        ...(counterexamplesFile ? ["--counterexamples-file", counterexamplesFile] : []),
        ...(secretsFile ? ["--secret-files-file", secretsFile] : []),
        "--executor-timeout-sec", String(effectiveTimeout),
        "--hooks-dir", path.join(SERVER_ROOT, "hooks", "no-push"),
        ...(C.multi(s) ? ["--workspace-root", C.mergeRoot(s)] : []),
        "--changed-from", C.repoOf(s, lr).base_sha,
        // the lane's cumulative change is judged against its effective wave/merge base, as the attester sees it
        "--diff-base", laneBase,
        ...(C.laneTestPaths(s, lane).length ? ["--test-paths", JSON.stringify(C.laneTestPaths(s, lane))] : []),
        // baseline: only a lane's first run from the wave base measures the checks pre-change
        ...(lane.iterations === 0 && !lane.conflict_branch && lane.start_from === laneBase && checks.length ? ["--baseline", "1"] : []),
      ];
      // kept (as arguments, not the command) so a dispatcher can launch an assignment a decider session made and left
      // unlaunched (impl_status lanes[].launch rebuilds the command)
      const execution = launchConfiguration({
        vendor: H.laneBase(lane.executor), model: launchExe.model, effort: launchExe.effort,
        advisor: launchExe.advisor, guidance: s.executor_guidance,
      });
      const hint = guidanceText(execution);
      if (hint) fs.appendFileSync(promptFile, `\n## Executor hand-in\n${hint}\n`);
      Object.assign(lane.attempts.at(-1), { execution, verification });
      lane.launch_spec = { bin: "lane-iter.mjs", args, out: path.join(outDir, "lane-iter.out"), err: path.join(outDir, "lane-iter.err") };
      delete lane.launch_command;
      // inside Rex: lane-iter passes this to the executor companion (SPEC_LANE_META), which runs the executor as a live
      // session in the wave's tab; outside Rex no file is written and nothing changes
      // a lane metadata file left by an earlier assignment of this iteration's directory (the tracker's own artifact)
      try { if (fs.statSync(path.join(outDir, "lane.meta.json")).isFile()) fs.rmSync(path.join(outDir, "lane.meta.json")); } catch {}
      REX.writeLaneMeta({
        metaFile: path.join(outDir, "lane.meta.json"), outputFile: path.join(outDir, "executor.out"), tabsRoot: C.od(s, "rex"),
        tab: `build ${s.slug} w${lane.wave}`, label: `${lane.id} ${task.id} i${k}`, key: lane.id, run_id: s.run_id, lane: lane.id, kind: "executor",
      });
      const command = C.launchCommand(s, lane.launch_spec);
      H.pushEvent(s, `lane ${lane.id} (${task.id}) iteration ${k} assigned`);
      H.saveRun(s);
      return {
        lane_id: lane.id,
        task_id: task.id,
        iteration: k,
        branch: lane.branch,
        worktree: lane.worktree,
        start_from: lane.start_from,
        out_dir: outDir,
        prompt_file: promptFile,
        operator_note: params.operator_note ?? null,
        attempt_id: dispatchId,
        execution, verification,
        ...(effortClamp ? { effort_clamp: effortClamp } : {}),
        executor_timeout_sec: effectiveTimeout,
        executor_timeout_reason: lane.executor_timeout_reason,
        qa_dir: lane.qa_dir,
        port: lane.port,
        ...(reproPlan ? { repros: { to_verify: reproPlan.to_verify, carried: reproPlan.carried, not_kept: reproPlan.not_kept, note: "lane-iter verifies the proposed ones on the lane's commit before the executor runs, puts back and runs the carried ones, and shows the executor the rest as findings" } } : {}),
        ...(counterexamples.length ? { counterexamples } : {}),
        command,
        note: `launch as a background Bash task; on completion call record_lane_iteration (exit 75 = another instance is live: impl_status / reset_lane)`,
      };
    },
  };

  // ---------- Jev test-integrity pass (System One judgments; decisions stay in code) ----------
  // The one model-backed judgment left in a build: for each changed hunk of an existing test, was an assertion
  // weakened or a test switched off. Annotation only: the flags go to the attester, who answers each. The
  // check-strength review at create, the mirror-test questions and the path-intent exemption were removed (run
  // data: they cost calls and decided nothing).

  // The changed hunks of the existing tests that a test-edit review reads: null when there is nothing to review.
  // Shared by the Jev pass and the heuristic fallback.
  function testEditHunks(s, lane, r) {
    const wave = s.waves.find((w) => w.n === lane.wave);
    const rawBase = r.diff_base ?? C.waveBase(s, wave, C.laneRepo(s, lane));
    const repo = C.repoPath(s, C.laneRepo(s, lane));
    const t = r.test_files_changed ?? { modified: [], deleted: [] };
    const touched = [...t.modified, ...t.deleted];
    if (!rawBase || !touched.length) return null;
    const base = effectiveDiffBase(repo, rawBase, r.head_sha);
    const diff = C.git(repo, ["--literal-pathspecs", "diff", "-U5", "--no-renames", base, r.head_sha, "--", ...touched], { allowFail: true }) ?? "";
    return integrity.extractTestHunks(diff);
  }

  // The test-edit pass of one iteration. TypeSafe (Jev) when it can run. Otherwise, because the caller passed
  // jev:false or jevAvailability() says no key or SDK, the deterministic heuristic over the same hunks: same flag
  // shape, so the attester answers them as FLAG J-n like Jev's. `skipped` is the reason Jev did not run (kept in the lane
  // history and the report). An unconfigured TypeSafe with nothing to review records nothing: there is no pass to skip.
  async function integrityPass(s, lane, task, r, { jev, skipReason } = {}) {
    const hunks = testEditHunks(s, lane, r);
    const heuristic = (skipped) => ({ skipped, ...(hunks ? { heuristic: true, flags: integrity.heuristicTestEditFlags(hunks) } : {}) });
    if (jev === false) return heuristic(skipReason);
    if (!hunks) return {};
    const ts = jevAvailability();
    if (!ts.available) return heuristic(`TypeSafe not configured: ${ts.reason}`);
    let edits;
    try {
      edits = await integrity.scoreTestEdits({ hunks, step_text: task.step_text ?? task.title, spec_excerpt: task.step_text ?? null });
    } catch (err) {
      refuse("record_lane_iteration.edit_review_failed", `Jev test-edit review failed: ${err.message} — retry record_lane_iteration, or pass jev:false with jev_skip_reason to record without the TypeSafe pass (the heuristic test-edit check runs instead; the report lists the iteration and the reason)`);
    }
    return { edits, model: edits.model, flags: integrity.integrityFlags(edits, integrity.INTEGRITY_POLICY) };
  }

  tools.record_lane_iteration = {
    description:
      "Record a finished iteration from <out_dir>/result.json. The tracker runs configured runtime checks automatically. For a manual claim, run_claim_check on the current lane target before recording. Failing checks and tamper stops (a check script or protected file changed) fail the iteration, and so does an iteration with no new commit (committed false and head_sha == base_sha) on a non-conflict lane that already has a diff (failing entry ac 'executor'); the executor's exit code alone never fails it. A check script or protected file is exempt from the tamper stop only when the step text names it literally. Every check passed -> lane 'attesting' (even at the cap), except an empty diff: the iteration committed nothing and the lane's whole diff against the wave base is empty, so there is nothing to attest -> lane and task 'returned' with the reason (the step may already be on base: resolve_task on_base if so, or re-plan); a conflict-resolution lane is exempt. An empty diff with a FAILING check is not that case: the lane iterates again and its next prompt says the last iteration changed nothing; two empty-diff iterations in a row return the task to routing ('the executor produced no change twice'). A check generated from a baselined Verification command (delta_of) counts as passed when it fails with no failure line beyond the baseline's. Otherwise below lane_iter_cap -> 'checking' (assign the next iteration), at the cap -> lane 'returned' and its task back to routing. Baseline: a [new] behavioral or regression check that exits 0 on the base while the test files it names do not exist is VACUOUS (the runner skipped them): the base row keeps vacuous and missing_tests, the answer lists it under vacuous_on_base (not passed_on_base), and on ANY base it adds a plan defect {kind: 'vacuous_on_base', ac, cmd, missing_tests} (a check that passes on the run's base keeps kind 'passed_on_base'). The harness fails such a check until the named files exist (a green iteration that leaves them missing is non_run, acceptance_valid false). Test-edit review: TypeSafe (Jev) when configured; otherwise (jev:false, or no key or SDK) a deterministic heuristic over the same test hunks (assertion removed with nothing replacing it, assertion commented out or reduced to a truthiness check, assertion count lowered, skip/only markers added) whose flags reach the attester as FLAG J-n like Jev's; without TypeSafe the iteration is recorded as skipped ('TypeSafe not configured: ...') and the answer carries test_edit_pass: 'heuristic' (the history entry heuristic_review: true). Refuses a stale result (iteration mismatch) or a missing one. The task's reproductions are updated from the result (status verified or rejected with reject_reason, verified_on {sha, same_commit, ...}, last_run, passed); the answer's repros {verified, rejected: [{id, reason}], restored, passed, failed, edited, deleted} says what happened, a reproduction that ran no test (its file deleted, or a runner that skipped it) fails the iteration and is listed in failing, and an edit or deletion of a verified reproduction file is held as a FLAG J-n for the next attester. In a run whose reproductions are judged in the container (repro_container on) lane-iter never runs them on the host: the tracker runs them in the approved service first, and one that does not pass there holds back the lane's other container checks. A host reproduction run that could not start (exit 126/127, or its runtime refused, such as a PHPUnit that needs a newer PHP) is blocked, not failed: it is listed in repro_blocked and the lane and task return to routing with the reason (another iteration cannot make it run).",
    schema: {
      type: "object",
      required: ["run_id", "lane_id"],
      properties: {
        run_id: { type: "string" },
        lane_id: { type: "string" },
        jev: { type: "boolean", description: "false = record without the TypeSafe (Jev) test-edit pass, the build's only model-backed judgment (only after a Jev failure the user chose to skip); needs jev_skip_reason. The deterministic heuristic check (removed or loosened assertions, skip markers) runs instead and its flags go to the attester like Jev's. Not needed when TypeSafe is not configured (no key or SDK; create_impl_run's test_edit_review says so): the iteration is then recorded as skipped ('TypeSafe not configured: ...') with the heuristic flags automatically. A configured TypeSafe that errors still refuses the record" },
        jev_skip_reason: { type: "string", description: "required with jev:false: why the pass was skipped (e.g. the Jev error); kept in the lane history and listed in the report" },
      },
    },
    async run(params) {
      const pre = C.loadImpl(params.run_id);
      H.requireOpen(pre);
      const preLane = C.laneOf(pre, params.lane_id);
      if (preLane.status !== "running" && preLane.status !== "interrupted") refuse("record_lane_iteration.lane_not_running", `lane ${preLane.id} is ${preLane.status}, not awaiting an iteration result`);
      if (preLane.checks_rerun?.pending) C.foldChecksRerun(pre, preLane);
      const r = C.readJson(path.join(preLane.out_dir, "result.json"), `iteration ${preLane.current_iter} result`);
      const receipt = validateIterationReceipt(pre, preLane, r);
      if (!receipt.ok) refuse("record_lane_iteration.receipt_invalid", receipt.recordReason ?? receipt.reason);
      if (params.jev !== undefined && typeof params.jev !== "boolean") refuse("record_lane_iteration.jev_not_boolean", "jev must be a boolean");
      if (params.jev === false) H.requireString(params.jev_skip_reason, "jev_skip_reason (required with jev:false)", { max: 2000 });
      else if (params.jev_skip_reason !== undefined) refuse("record_lane_iteration.jev_reason_unused", "jev_skip_reason only applies with jev:false");
      const preTask = C.taskOf(pre, preLane.task_id);
      const preLr = C.laneRepo(pre, preLane);
      const preRepo = C.repoPath(pre, preLr);
      const anc = receipt.anc;
      // An iteration that made no new commit on a lane that already has a diff fails, whatever its checks say: they only
      // re-test an earlier iteration's commit (harbor T-1 iteration 4, AC-14 T-9 iteration 2). The exit code alone is no
      // signal: the agy executor exits 1 on iterations that committed and were attested FIXED. A lane whose whole diff is
      // empty keeps the empty-diff rules below; a conflict lane may legitimately commit nothing.
      const executorFailure = C.executorRunFailure(r, preLane);
      // a merge conflict left unresolved, or a setup that failed on the resolved tree: no check ran, the iteration fails
      const conflictFailure = isPlainObj(r.conflict) && typeof r.conflict.failure === "string" && r.conflict.failure ? r.conflict : null;
      // host reproduction rows that do not judge this iteration: blocked (could not start on this machine), or any host
      // run of a run whose reproductions are judged in the container (a result from an older lane-iter)
      const allPassed = C.hostAllPassed(pre, r);
      // reproductions judged in the container run first: one that does not pass there holds the lane's other container
      // checks back, as a failing host reproduction row does in a run judged on the host
      const attempt = C.fixAttempt(preLane, r.iter);
      const fixTarget = pre.repro_container?.on && !conflictFailure ? C.implRuntimeTarget(pre, preLane.id, r.head_sha) : null;
      const reproRuns = fixTarget ? await C.runRepros(pre, preTask, fixTarget, C.verifiedRepros(preTask), "fix", attempt, preLane.out_dir) : [];
      const reprosPass = !fixTarget || C.verifiedRepros(preTask).every((rep) => reproRuns.find((run) => run.id === rep.id)?.class === "passed");
      const pendingClaims = pre.runtime && allPassed && reprosPass && !conflictFailure && r.checks.every((c) => C.checkOk(c) || hostReproSkipped(pre, c))
        ? C.laneRuntimeClaims(pre, preTask, r.checks) : [];
      if (pre.runtime) await C.autoRuntimeClaims(pre, C.implRuntimeTarget(pre, preLane.id, r.head_sha), pendingClaims);
      // Jev judgments first (network), then reload the run and apply: a failure leaves no trace, and a
      // concurrent record of another lane is not overwritten.
      const expectedDiffBase = anc.base;
      // Always derive protected-path, check-input, and test-edit facts authoritatively from Git on real commit pairs
      // (never trusting changed_files/test_files_changed from result.json even when r.diff_base matches expectedDiffBase).
      let effResult = r;
      if (!H.git && !anc.synthetic && expectedDiffBase) {
        try {
          const { diffFacts } = await import("../../bin/lane-iter.mjs");
          effResult = { ...r, ...diffFacts(preRepo, expectedDiffBase, r.head_sha, preTask.local_checks, C.laneTestPaths(pre, preLane)) };
        } catch (err) {
          refuse("record_lane_iteration.diff_facts_failed", `lane ${preLane.id}: failed to compute authoritative git diff facts: ${err?.message ?? err}`);
        }
      }
      const jevPass = await integrityPass(pre, preLane, preTask, effResult, { jev: params.jev, skipReason: params.jev_skip_reason });
      const requiredCounterexamples = C.firstCaptures([
        ...C.taskCounterexamples(pre, preTask).all,
        ...C.foundCounterexamples(r.checks, r.counterexamples_before_rerun),
      ]).filter((cx) => cx.sha256 !== null);
      const uncommittedCounterexamples = requiredCounterexamples.length
        ? (await import("../../bin/lane-iter.mjs")).droppedCounterexamples(requiredCounterexamples, preRepo, String(r.head_sha ?? ""))
        : [];
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s); // it may have been closed meanwhile
      const lane = C.laneOf(s, params.lane_id);
      if (lane.status !== preLane.status || lane.current_iter !== preLane.current_iter || lane.attempt_id !== preLane.attempt_id) refuse("record_lane_iteration.lane_changed", `lane ${lane.id} changed while recording — call record_lane_iteration again`);
      const task = C.taskOf(s, lane.task_id);
      // The task may have retired a reproduction while deployment or review was in flight.
      const claims = s.runtime && pendingClaims.length ? C.laneRuntimeClaims(s, task, r.checks) : [];
      // a container check that ran and failed is a failed iteration, not a refused record (KI-42); anything else unproven refuses
      const runtimeVerdict = s.runtime && claims.length ? C.laneRuntimeVerdict(s, C.implRuntimeTarget(s, lane.id, r.head_sha), claims) : null;
      const runtimeEvidence = runtimeVerdict?.evidence ?? null;
      const recipePath = path.join(C.repoPath(s, C.laneRepo(s, lane) ?? undefined), ".spec-ralph", "environment.json");
      const containerFailures = (runtimeVerdict?.failures ?? []).map((failure) => ({ ...failure, recipe_path: recipePath }));
      lane.iterations += 1;
      lane.last_head_sha = r.head_sha;
      lane.last_check_output = lane.out_dir;
      // the executor's live session in Rex, when it ran in one
      const execRex = REX.readRexSidecar(path.join(lane.out_dir, "executor.out"));
      if (execRex) lane.rex = execRex;
      const assignedAttempt = lane.attempts?.findLast((entry) => entry.attempt_id === lane.attempt_id);
      const attemptEvidence = {
        attempt_id: lane.attempt_id ?? null,
        ...(assignedAttempt?.execution ? { execution: assignedAttempt.execution } : {}),
        ...(assignedAttempt?.verification ? { verification: assignedAttempt.verification } : {}),
        result_path: path.join(lane.out_dir, "result.json"),
        result_sha256: sha256(JSON.stringify(r)),
        executor_timeout_sec: lane.executor_timeout_sec ?? s.executor_timeout_sec ?? 1800,
        executor_timeout_reason: lane.executor_timeout_reason ?? null,
        // when the runner wrote result.json: what follows until this record is the orchestrator's time (ready-time.mjs)
        ...C.finishedField(path.join(lane.out_dir, "result.json")),
      };
      if (Array.isArray(r.base_checks) && !lane.base_checks) {
        // vacuous / missing_tests: lane-iter's mark on a [new] test check that exited 0 only because the test files it names
        // were absent at base (the runner skipped them); kept so the report, the attester and the output can say so
        lane.base_checks = r.base_checks.map((c) => ({
          ac: c.ac ?? null, cmd: c.cmd, exit: c.exit,
          ...(typeof c.behavior === "string" ? { behavior: c.behavior } : {}),
          ...(c.non_run ? { ran_no_test: true } : {}),
          ...(typeof c.vacuous === "string" && c.vacuous ? { vacuous: c.vacuous } : {}),
          ...(Array.isArray(c.missing_tests) && c.missing_tests.length ? { missing_tests: c.missing_tests.filter((f) => typeof f === "string") } : {}),
        }));
        // An AC check that passes on the run's ORIGINAL base passes without the feature: it does not test
        // the AC (a plan defect, kind passed_on_base). On a later wave's base it may pass because an earlier wave delivered
        // it. A vacuous check passed for another reason, so it is no passed_on_base defect: the second rule below
        // covers it. Recorded as residue for spec-flow to carry back to /spec-ralplan; the run keeps going.
        const runBase = C.repoOf(s, C.laneRepo(s, lane)).base_sha;
        const where = C.multi(s) ? { repo: C.laneRepo(s, lane) } : {};
        s.plan_defects ??= [];
        const seen = (kind, c) => s.plan_defects.some((d) => (d.kind ?? "passed_on_base") === kind && (c.ac ? d.ac === c.ac : d.cmd === c.cmd));
        if (lane.start_from === runBase) {
          for (const c of lane.base_checks.filter((x) => x.ac && x.exit === 0 && !x.git_absent && !x.ran_no_test && !x.vacuous && (x.behavior === "new" || (s.review_contract_version === 0 && (x.behavior === undefined || x.behavior === "unspecified"))))) {
            if (seen("passed_on_base", c)) continue;
            s.plan_defects.push({ ac: c.ac, cmd: c.cmd, kind: "passed_on_base", lane: lane.id, task_id: lane.task_id, base_sha: runBase, ...where, found_at: H.nowIso() });
            H.pushEvent(s, `plan defect: ${c.ac}'s check \`${c.cmd}\` passed on the run's base before any change — it does not test the AC`);
          }
        }
        // On ANY base: a [new] test check that exited 0 while the test files it names did not exist. The runner skipped
        // them, so the pass says nothing; the harness fails the check until they exist. The plan's check names files its
        // step creates, which the plan author should have said (Files:) and made the check run only once they exist.
        for (const c of lane.base_checks.filter((x) => x.vacuous)) {
          if (seen("vacuous_on_base", c)) continue;
          s.plan_defects.push({ ac: c.ac, cmd: c.cmd, kind: "vacuous_on_base", missing_tests: c.missing_tests ?? [], lane: lane.id, task_id: lane.task_id, base_sha: lane.start_from, ...where, found_at: H.nowIso() });
          H.pushEvent(s, `plan defect: ${c.ac ?? "a check"}'s check \`${c.cmd}\` names test file(s) that do not exist on the base (${(c.missing_tests ?? []).join(", ") || "none listed"}), so the runner skipped them and exited 0; the harness fails it until they exist`);
        }
      }
      lane.facts = {
        iter: r.iter,
        executor_timed_out: r.executor_timed_out === true,
        diff_base: effResult.diff_base ?? expectedDiffBase ?? null,
        check_inputs_modified: effResult.check_inputs_modified ?? [],
        test_files_changed: effResult.test_files_changed ?? { modified: [], deleted: [], added: [] },
        changed_files: (effResult.changed_files ?? []).length,
      };
      const protectedEdits = (task.protected_edits ?? []).filter((edit) => edit.base_sha === C.waveBase(s, C.needWave(s), C.laneRepo(s, lane)));
      const specRel = s.contract?.spec_path ? repoRelativeFile(s.contract.spec_path, C.repoPath(s, C.laneRepo(s, lane))) : null;
      const tamper = tamperFailures(effResult, task, C.laneProtected(s, lane), protectedEdits.map((edit) => edit.path), specRel ? [specRel] : [], C.oracleTamperRules(s));
      lane.facts.tamper = tamper;
      if (jevPass.skipped) lane.facts.jev_skipped = jevPass.skipped;
      if (jevPass.flags) {
        lane.facts.integrity_flags = jevPass.flags;
        // the heuristic ran instead of Jev: the flags (possibly none) are its; no model scored these edits
        if (jevPass.heuristic) lane.facts.heuristic_review = true;
        else lane.facts.jev = { qset: integrity.TEST_QSET, model: jevPass.model, edits: jevPass.edits };
      }
      // Integrity flags are annotations the attester answers (assign_lane_attest lists them), never a failed
      // iteration: a false positive hard-failed a lane twice before it was bypassed.
      const reproFailures = [];
      if (fixTarget) for (const rep of C.verifiedRepros(task)) {
        const run = reproRuns.find((item) => item.id === rep.id);
        if (run) C.appendReproRun(rep, run);
        const reason = C.reproCredit(s, task, rep, fixTarget, "fix", attempt);
        rep.last_run = { lane: lane.id, iter: r.iter, head_sha: r.head_sha, passed: !reason };
        rep.passed = reason ? null : { lane: lane.id, iter: r.iter, head_sha: r.head_sha };
        if (!reason) rep.ever_passed = { lane: lane.id, iter: r.iter };
        else reproFailures.push({ id: rep.id, class: run?.class ?? "unresolved", reason, evidence_id: run?.evidence_id, log_file: run?.log_file });
      }
      const failing = [
        ...reproFailures.map((f) => ({ ac: `repro ${f.id}`, cmd: C.verifiedRepros(task).find((item) => item.id === f.id).cmd, exit: 1, reason: f.reason })),
        // a check that ran no test (a missing named test file, a deleted reproduction, a runner that skipped everything) fails
        // the iteration and says why, so the answer and the next prompt name the missing test
        ...r.checks.filter((c) => !C.checkOk(c) && !hostReproSkipped(s, c)).map((c) => ({ ac: c.ac, cmd: c.cmd, exit: c.exit, ...(c.acceptance_reason || c.non_run ? { reason: c.acceptance_reason ?? c.non_run, execution_status: c.execution_status } : {}), ...(c.missing_tests?.length ? { missing_tests: c.missing_tests } : {}), ...(Array.isArray(c.new_sigs) ? { new_sigs: c.new_sigs } : {}) })),
        ...tamper.map((t) => ({ ac: t.ac, cmd: t.cmd, exit: t.exit, path: t.path, reason: t.reason })),
        // one entry per claim whose check failed in the approved environment: the command is the argv as a JSON array
        ...containerFailures.map((c) => ({ ac: c.claim, cmd: JSON.stringify(c.argv), exit: c.exit_code, reason: c.reason })),
        ...(conflictFailure ? [{
          ac: "merge conflict", cmd: `git merge ${lane.conflict_branch}`, exit: null, reason: conflictFailure.failure,
          ...(Array.isArray(conflictFailure.unresolved) && conflictFailure.unresolved.length ? { files: conflictFailure.unresolved.filter((f) => typeof f === "string") } : {}),
        }] : []),
      ];

      // Nothing committed and nothing in the lane's diff against the wave base: an attester cannot pass an empty
      // change, and the usual cause is a step that is already on the base. A conflict lane whose branch was already
      // contained legitimately has an empty diff; it is attested as before.
      const emptyDiff = r.committed === false && Array.isArray(effResult.changed_files) && effResult.changed_files.length === 0 && !lane.conflict_branch;
      // an empty diff with a failing check is a different case from a step already on base: the executor did nothing
      // useful, so the lane iterates again (the next prompt says so); twice in a row it goes back to routing
      const lastEmpty = lane.history.length > 0 && lane.history[lane.history.length - 1].empty_diff === true;
      // the whole-lane empty diff keeps the empty-diff rules, so no commit fails only a lane that has a diff
      if (executorFailure && !emptyDiff)
        failing.push({ ac: "executor", cmd: "executor", exit: Number.isInteger(r.executor_exit) ? r.executor_exit : null, reason: executorFailure.reason });
      // a reproduction whose host run could not start is not a failed check (no test ran); it returns the task below
      const reproBlocked = r.checks.filter((c) => c.repro && c.blocked).map((c) => ({ id: c.repro, reason: c.blocked }));
      failing.push(...C.uniqueDrops([...C.counterexampleDrops(r), ...C.counterexampleDrops({ counterexample_failures: uncommittedCounterexamples })]));
      const counterexamples = C.foundCounterexamples(r.checks, r.counterexamples_before_rerun);
      lane.history.push({
        ...(r.checks_rerun ? { checks_rerun: r.checks_rerun } : {}),
        ...attemptEvidence,
        ...(runtimeEvidence ? { runtime_evidence: runtimeEvidence } : {}),
        iter: r.iter,
        ts: H.nowIso(),
        executor_exit: r.executor_exit,
        executor_timed_out: r.executor_timed_out === true,
        all_passed: allPassed && !failing.length,
        head_sha: r.head_sha,
        failing,
        ...(containerFailures.length ? { container_failures: containerFailures } : {}),
        ...(reproFailures.length ? { repro_failures: reproFailures } : {}),
        ...(jevPass.flags ? { integrity_flags: jevPass.flags } : {}),
        ...(jevPass.skipped ? { jev_skipped: jevPass.skipped } : {}),
        ...(jevPass.heuristic ? { heuristic_review: true } : {}),
        ...(emptyDiff ? { empty_diff: true } : {}),
        ...(reproBlocked.length ? { repro_blocked: reproBlocked } : {}),
        ...(counterexamples.length ? { counterexamples } : {}),
      });
      // the task's reproductions: verified or rejected at the start of this iteration, how each check ended, edits and deletions
      const reproOut = C.applyReproResults(s, lane, task, r);
      if (reproOut) lane.history[lane.history.length - 1].repros = reproOut.history;
      const facts = { s, lane, task, r, failing, changed: effResult.changed_files, blocked: reproBlocked, claims, receipts: runtimeEvidence };
      let next;
      if (allPassed && !failing.length && emptyDiff) {
        fire("lane", lane, "iteration_empty", facts);
        fire("task", task, "returned_by_iteration", facts);
        task.last_branch = lane.branch;
        const why = `empty diff: the step may already be on base; \`resolve_task ${task.id} on_base\` if so, or re-plan`;
        C.note(task, s.wave, `lane ${lane.id} iteration ${r.iter}: ${why}`);
        next = `returned to routing (${why})`;
      } else if (reproBlocked.length) {
        // a reproduction that cannot start here can never be shown passing by another iteration (the executor may not change
        // its command), and attesting without it would credit the fix unrun: the task goes back to routing with the reason
        fire("lane", lane, "iteration_repro_blocked", facts);
        fire("task", task, "returned_by_iteration", facts);
        task.last_branch = lane.branch;
        const why = `reproduction ${reproBlocked.map((b) => b.id).join(", ")} could not start on the host (${reproBlocked[0].reason})`;
        C.note(task, s.wave, `lane ${lane.id} iteration ${r.iter}: ${why}`);
        next = `returned to routing (${why}; fix the host runtime or the reproduction's command with disposition_repro, then route the task again)`;
      } else if (allPassed && !failing.length) {
        fire("lane", lane, "iteration_passed", facts);
        next = "assign_lane_attest";
      } else if (emptyDiff && lastEmpty) {
        fire("lane", lane, "iteration_empty", facts);
        fire("task", task, "returned_by_iteration", facts);
        task.last_branch = lane.branch;
        const why = "the executor produced no change twice";
        C.note(task, s.wave, `lane ${lane.id} iterations ${r.iter - 1} and ${r.iter}: ${why}; failing: ${failing.map((f) => f.ac ?? f.cmd).join(", ")}`);
        next = `returned to routing (${why}; re-plan the step, or resolve_task ${task.id} if the failing check is not this step's)`;
      } else if (lane.iterations >= s.lane_iter_cap) {
        fire("lane", lane, "iteration_capped", facts);
        fire("task", task, "returned_by_iteration", facts);
        task.last_branch = lane.branch;
        C.note(task, s.wave, `lane ${lane.id} exhausted ${s.lane_iter_cap} iterations; failing: ${failing.map((f) => f.ac ?? f.cmd).join(", ")}`);
        next = "returned to routing";
      } else {
        fire("lane", lane, "iteration_failed", facts);
        next = "assign_lane_iteration";
      }
      H.pushEvent(s, `lane ${lane.id} iteration ${r.iter} recorded: ${failing.length ? `${failing.length} failing` : "all checks passed"} -> ${lane.status}`);
      C.pauseOnBinding(s, r.checks ?? [], `lane ${lane.id} iteration ${r.iter}`);
      H.saveRun(s);
      return {
        lane_id: lane.id,
        task_id: task.id,
        iterations: lane.iterations,
        executor_timed_out: r.executor_timed_out === true,
        all_passed: failing.length === 0,
        ...(runtimeEvidence ? { runtime_evidence: runtimeEvidence } : {}),
        failing,
        head_sha: r.head_sha,
        ...C.baseLists(lane),
        test_files_changed: lane.facts.test_files_changed,
        ...(emptyDiff ? { empty_diff: true } : {}),
        ...(lane.facts.integrity_flags ? { integrity_flags: lane.facts.integrity_flags } : {}),
        ...(lane.facts.jev_skipped ? { jev_skipped: lane.facts.jev_skipped } : {}),
        ...(lane.facts.heuristic_review ? { test_edit_pass: "heuristic" } : {}),
        ...(reproOut ? { repros: reproOut.answer } : {}),
        ...(reproBlocked.length ? { repro_blocked: reproBlocked } : {}),
        lane_status: lane.status,
        task_status: task.status,
        next,
      };
    },
  };

  Object.assign(C, {
    routingModeNow, routingFixedReason, routingMinTier, HEX_SHA_RE, effectiveDiffBase, isPlainObj,
    validateIterationReceipt, divergentLaneIssue, numstatOf, sizeOfDiff, buildFacts, flagCount, routeAssignment,
    isDedicatedVisualTask, needsVisualAttest, executorFixedSettings,
  });
}
