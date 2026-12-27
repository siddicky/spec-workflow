// Judging a lane; tools: assign_lane_attest, record_lane_attest.
import fs from "node:fs";
import { modelDefaults, resolveModelForEffort, resolveStageRoleDefaults } from "../model-config.mjs";
import { launchConfiguration } from "../executor-guidance.mjs";
import path from "node:path";
import crypto from "node:crypto";
import { SUPPRESSION_DEFECT } from "../prompts.mjs";
import * as integrity from "../jev-integrity.mjs";
import * as ROUTER from "../router.mjs";
import * as OR from "../orchestration.mjs";
import { holdAsks, holdPolicyOf, holdTimeoutOf } from "../hold-policy.mjs";
import * as REX from "../rex.mjs";
import { gitReportedPath } from "../reference-oracle.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  ATTESTERS, ATTEST_RE, FLAG_RE, PLAN_RE, autoPlanReading, buildEffortFor, heldRefusal, holdTimeoutHint,
  planAdherencePrompt, planStakes, reproCitePrompt, reproFlagLine, reproPrompt, reproRealismPrompt,
  reproStakesPrompt, scanRepros, sha256, taskPaths, unsafeHold,
} from "./base.mjs";

export function installAttest(C) {
  const { tools, H } = C;
  const counterexamplePath = (p) => gitReportedPath(p) ?? p;

  function firstCaptures(list) {
    const byPath = new Map();
    for (const cx of list) {
      if (!C.isPlainObj(cx) || typeof cx.path !== "string") continue;
      const entry = { ...cx, path: counterexamplePath(cx.path) };
      const prior = byPath.get(entry.path);
      if (!prior || (prior.sha256 === null && entry.sha256 !== null)) byPath.set(entry.path, entry);
    }
    return [...byPath.values()];
  }

  const foundCounterexamples = (checks, earlier = []) => firstCaptures([
    ...(Array.isArray(earlier) ? earlier : []),
    ...(checks ?? []).filter((c) => !C.checkOk(c) && C.isPlainObj(c.oracle) && Array.isArray(c.oracle.counterexample_files))
      .flatMap((c) => c.oracle.counterexample_files.filter(C.isPlainObj)
        .map((f) => ({ ac: c.oracle.ac ?? c.ac ?? null, path: f.path, sha256: f.sha256 ?? null, text: f.text ?? null, seed: c.oracle.seed ?? null }))),
  ]);

  const uniqueDrops = (drops) => [...new Map(drops.map((d) => [d.path, d])).values()];

  const counterexampleDrops = (r) => (Array.isArray(r.counterexample_failures) ? r.counterexample_failures : [])
    .filter((f) => C.isPlainObj(f) && f.exit === "counterexample-dropped" && typeof f.path === "string")
    .map((f) => ({ exit: f.exit, path: counterexamplePath(f.path), reason: f.reason }));

  // -> {reason} when the iteration made no new commit (committed false and head_sha == base_sha: an executor that commits
  // itself leaves committed false but moves the head), else null. Only explicit fields count: an older result without
  // committed is judged by its checks alone. The exit code is reported in the reason, never judged.
  const executorRunFailure = (r, lane) => {
    const noCommit = r.committed === false && typeof r.head_sha === "string" && r.head_sha === r.base_sha && !lane.conflict_branch;
    if (!noCommit) return null;
    const exit = Number.isInteger(r.executor_exit) ? `, executor exit ${r.executor_exit}` : "";
    return { reason: `the executor made no new commit (head ${String(r.head_sha).slice(0, 12)} unchanged${exit})` };
  };

  // The baseline lists of a record_lane_iteration answer: checks that passed on the base (they prove nothing by
  // themselves) and, apart from them, [new] test checks that exited 0 only because the test files they name were absent
  // (lane-iter's vacuous: the runner skipped them). The harness fails those until the files exist.
  const baseLists = (lane) => {
    if (!lane.base_checks) return {};
    const vacuous = lane.base_checks.filter((c) => c.vacuous);
    return {
      passed_on_base: lane.base_checks.filter((c) => c.exit === 0 && !c.git_absent && !c.vacuous).map((c) => c.ac ?? c.cmd),
      ...(vacuous.length ? { vacuous_on_base: vacuous.map((c) => ({ ac: c.ac ?? c.cmd, missing_tests: c.missing_tests ?? [] })) } : {}),
    };
  };

  const executionContext = (lane) => [
    ...(lane.operator_notes ?? []).map((n) => `- Operator guidance for iteration ${n.iter}, assigned ${n.at}: ${n.text} (guidance only; the approved plan and checks still apply)`),
    ...(lane.history ?? []).filter((h) => h.executor_timed_out).map((h) => `- Executor timed out in iteration ${h.iter} (exit ${h.executor_exit}); its final message may be missing and some instructions may be unfinished. Review the committed work and receipts.`),
  ];

  // What the harness measured, stated as facts for the attester.
  function harnessFacts(task, lane, { monotonicGate = false } = {}) {
    const out = ["## Harness facts (measured by code, not reported by the implementer)", ...executionContext(lane)];
    const base = lane.base_checks;
    // A check that failed on the base says little: in one build it only ever meant "the test file does not exist
    // yet". The line says how little the failure shows. A check that already PASSED on the base is stated too.
    if (!base) out.push("- No baseline was measured for this lane (it continued earlier work or resolved a conflict).");
    else if (!base.length) out.push("- The task has no acceptance checks to baseline.");
    else
      for (const c of base) {
        if (c.vacuous) out.push(`- ${c.ac ?? "check"} \`${c.cmd}\` exited 0 before the change only because the test file(s) it names did not exist yet (${(c.missing_tests ?? []).join(", ") || "none listed"}): the runner skipped them, so it is not a pass. The harness fails the check until every named file exists`);
        else if (c.exit === 0 && !c.git_absent) out.push(`- ${c.ac ?? "check"} \`${c.cmd}\` ALREADY PASSED before the change`);
        else out.push(`- ${c.ac ?? "check"} \`${c.cmd}\` failed before the change (exit ${c.exit}); this does not show that a test fails without the behaviour (the check may only have had nothing to run yet)`);
      }
    const f = lane.facts ?? {};
    const t = f.test_files_changed ?? { modified: [], deleted: [], added: [] };
    const list = (xs) => (xs.length ? xs.map((x) => `\`${x}\``).join(", ") : "none");
    out.push(`- Test files modified: ${list(t.modified)}; deleted: ${list(t.deleted)}; added: ${list(t.added)}`);
    const inputs = (f.check_inputs_modified ?? []).filter((m) => !m.is_program);
    if (inputs.length) out.push(`- Files the acceptance checks read were changed: ${inputs.map((m) => `\`${m.path}\` (${m.ac ?? "check"})`).join(", ")}`);
    const fl = f.integrity_flags;
    if (fl) {
      // likely_weakened / test_disabled are listed with ids under "Test-integrity flags" for a FLAG answer each
      for (const x of fl.unclear ?? []) out.push(`- ${x.source === integrity.HEURISTIC_SOURCE ? "Heuristic" : "Jev"}: unclear, look closely at \`${x.file}\` (${x.why})`);
    }
    out.push(...C.reproFacts(task, lane, { monotonicGate }));
    if (f.heuristic_review)
      out.push(`- Test edits were checked by the deterministic heuristic only (${f.jev_skipped ?? "TypeSafe did not run"}): it flags removed or loosened assertions and skip markers by their text and can miss subtler weakening, so read the changed tests yourself.`);
    out.push("");
    return out;
  }

  // The flags an attester must answer, numbered J-1.. in a stable order (weakened first, then disabled), from the
  // lane's last recorded iteration (its integrity pass covers the lane's whole diff).
  // After them come the reproduction flags: an edit or deletion of a verified reproduction file that no attestation has answered.
  const attestFlags = (lane, task) => {
    const fl = lane.facts?.integrity_flags;
    const rows = [...(fl?.likely_weakened ?? []).map((x) => ({ kind: "likely_weakened", ...x })), ...(fl?.test_disabled ?? []).map((x) => ({ kind: "test_disabled", ...x })), ...C.reproEditFlags(task)];
    return rows.map((x, i) => ({ id: `J-${i + 1}`, kind: x.kind, file: x.file, why: x.why, ...(x.repro ? { repro: x.repro, iter: x.iter, key: x.key, content_file: x.content_file } : {}) }));
  };

  tools.assign_lane_attest = {
    description:
      "Assign the cross-vendor review of an 'attesting' lane: the task's attestation, by a read-only attester companion (defaults to the other executor vendor) run inside the lane worktree against git diff <effective base>..<head> (wave base, or merge-base(wave base, head) when a returned task continued from an earlier wave's branch). Writes the prompt and returns the command; the attester must end with `ATTEST T-n: FIXED|PARTIAL|NOT-FIXED — evidence`. When the test-integrity pass flagged a test edit (likely weakened / disabled), the prompt lists each flag with an id (J-n) and the attester must answer each with a line `FLAG J-n: OK|PROBLEM — reason` before the ATTEST line (returned as flags). Also used to re-attest after record_lane_attest returned needs_reattest. With repro_handoff (default true) the prompt also asks a PARTIAL or NOT-FIXED attester for a failing test per defect it can demonstrate (REPRO R-n / FILE / CMD lines and a fenced code block, before the FLAG and ATTEST lines); an edit or a deletion of a verified reproduction file since the harness verified it is listed as one more FLAG J-n, answered like a test-integrity flag.",
    schema: {
      type: "object",
      required: ["run_id", "lane_id"],
      properties: { run_id: { type: "string" }, lane_id: { type: "string" }, attester: { type: "string", enum: ATTESTERS, description: "default: the run's attester" } },
    },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      C.noAbort(s);
      C.noPause(s);
      const lane = C.laneOf(s, params.lane_id);
      if (lane.status === "held") refuse("assign_lane_attest.lane_held", heldRefusal(lane));
      if (lane.status !== "attesting") refuse("assign_lane_attest.not_attesting", `lane ${lane.id} is ${lane.status}; only an 'attesting' lane is attested`);
      const task = C.taskOf(s, lane.task_id);
      const visualAttest = C.needsVisualAttest(s, task, lane);
      let attester = params.attester;
      let useVisualModel = false;
      if (attester === undefined) {
        if (lane.reference_oracle) {
          attester = s.executor;
        } else if (visualAttest && s.visual_provider && H.laneBase(lane.executor) !== H.laneBase(s.visual_provider)) {
          attester = s.visual_provider;
          useVisualModel = true;
        } else if (H.laneBase(s.attester) !== H.laneBase(lane.executor)) {
          attester = s.attester;
        } else {
          const order = resolveStageRoleDefaults().ralph.cross_vendor_fallback_order;
          attester = order.find((v) => ATTESTERS.includes(v) && H.laneBase(v) !== H.laneBase(lane.executor)) ?? s.attester;
        }
      } else if (visualAttest && s.visual_provider && H.laneBase(attester) === H.laneBase(s.visual_provider) && H.laneBase(lane.executor) !== H.laneBase(s.visual_provider)) {
        useVisualModel = true;
      }
      if (!ATTESTERS.includes(attester)) refuse("assign_lane_attest.attester_unknown", `attester must be one of ${ATTESTERS.join("|")}`);
      if (H.laneBase(attester) === H.laneBase(lane.executor)) refuse("assign_lane_attest.same_vendor", `attester ${attester} is the same vendor as executor ${lane.executor} — a different vendor must attest`);
      const exe = H.resolveCompanion(H.laneBase(attester));
      if (!exe) refuse("assign_lane_attest.no_companion", `no ${attester} companion found (REVIEW_TRACKER_COMPANION_ROOT)`);
      const wave = s.waves.find((w) => w.n === lane.wave) ?? C.needWave(s);
      const lr = C.laneRepo(s, lane);
      const wb = C.waveBase(s, wave, lr);
      // Read the recorded iteration's result.json for check exit summaries (only if it matches this iteration & head;
      // attestBase itself is computed purely from server-recorded wave base and lane head below).
      const recEntry = lane.history.findLast((row) => row.iter === lane.iterations && row.head_sha === lane.last_head_sha);
      let result = null;
      try {
        const parsed = JSON.parse(fs.readFileSync(recEntry?.result_path ?? path.join(lane.out_dir, "result.json"), "utf8"));
        if (parsed?.iter === lane.iterations && parsed?.head_sha === lane.last_head_sha && Array.isArray(parsed?.checks)) result = parsed;
      } catch {}
      const prev = lane.attest;
      // Compute the effective diff base directly from server-recorded wave base and lane head (never from unverified result.json).
      const staleIssue = C.divergentLaneIssue(s, lane);
      if (staleIssue) refuse("assign_lane_attest.stale_base", staleIssue.reason);
      const attestBase = C.effectiveDiffBase(C.repoPath(s, lr), wb, lane.last_head_sha);
      const flags = attestFlags(lane, task);
      const reattest = prev?.needs_reattest && prev.snapshot === lane.last_head_sha ? prev.needs_reattest : null;
      const planAdherence = s.plan_adherence === true;
      const planReattest = planAdherence && prev?.missing_plan_line === true && prev.snapshot === lane.last_head_sha;
      const n = (lane.attest_count = (lane.attest_count ?? 0) + 1);
      const dir = C.od(s, "lanes", lane.id);
      const promptFile = path.join(dir, `attest-${n}.prompt.md`);
      const outFile = path.join(dir, `attest-${n}.out.md`);
      const errFile = path.join(dir, `attest-${n}.err`);
      const propAcs = C.taskPropertyAcs(s, task);
      const contract = C.reproOn(s) ? C.citeContract(s, task) : null;
      const listedParts = [
        contract?.some((x) => x.kind === "pin") && "pins",
        contract?.some((x) => x.kind === "ac") && "criteria",
        (contract ? contract.some((x) => x.kind === "stakes") : (C.reproOn(s) && C.reproCiteOn(s) && planStakes(s).length > 0)) && "Stakes",
      ].filter(Boolean);
      const listedText = listedParts.length === 1
        ? listedParts[0]
        : listedParts.length === 2
          ? `${listedParts[0]} and ${listedParts[1]}`
          : listedParts.length === 3
            ? `${listedParts[0]}, ${listedParts[1]}, and ${listedParts[2]}`
            : "";
      const auditScope = task.review_rule
        ? "the agreed review rule, the ENTIRE diff, and every changed file and sibling code path for regressions"
        : `the ENTIRE diff, every changed file and sibling helper, and every requirement and acceptance check of this plan step${propAcs.length ? " and its property pins" : ""}${listedText ? `, plus the ${listedText} listed below` : ""}`;
      // the task's earlier findings from every lane, and a PRIOR line asked for each (never required)
      const priorSec = OR.attesterSection(s, task, C.laneDirOf(s));
      const body = [
        `# spec-ralph attestation for ${task.id}: ${task.title}`,
        "",
        "You are an independent reviewer from a different vendor than the implementer. Do NOT modify, create, or delete any file; do not commit; do not push.",
        `Your current directory is the lane worktree. Review the change with \`git diff ${attestBase}..${lane.last_head_sha}\` and read the surrounding code.${attestBase !== wb ? ` (This lane's effective merge-base is \`${attestBase}\` rather than wave ${wave.n}'s base \`${wb}\`; diff against \`${attestBase}\` so unrelated commits on \`${wb}\` are not misread as deletions.)` : ""}`,
        "",
        "## Plan step",
        task.step_text || task.title,
        "",
        task.local_checks.length ? "## Acceptance checks and what the harness recorded for this head" : "## Acceptance",
        ...(task.local_checks.length
          ? task.local_checks.map((c) => {
              const hit = result?.checks?.find((x) => x.cmd === c.cmd);
              return `- ${c.ac ?? "check"}: \`${c.cmd}\` -> exit ${hit ? hit.exit : "?"}${hit?.delta_ok ? ` (passes by delta: it already failed on the run's base and shows no failure line beyond the ${hit.baseline_count} baseline one(s))` : ""}`;
            })
          : ["No automated check exists; judge the diff against the plan step."]),
        ...propAcs.flatMap((a) => {
          const hit = result?.checks?.find((x) => x.ac === a.ac && x.property);
          return [
            "",
            `## Property pins of ${a.ac} (a model checker decides the rule; judge whether the model matches this code)`,
            ...a.pins.filter((p) => p.property).map((p) => `- ${p.id}: ${p.text}\n  - outcome on this head: ${hit ? `\`${p.id}: ${hit.property.outcomes?.[p.id] ?? "NOT CHECKED"}\`${hit.property.binding?.ok === false ? ` (bound files differ: ${hit.property.binding.problems.join("; ")})` : ""}` : "not run by this lane (a merge check: it runs once every step that delivers it has landed)"}\n  - model files: ${p.property.files.map((f) => `\`${f.path}\`${f.sha256 ? "" : " (body, unbound)"}`).join(", ")}${p.property.covers?.length ? `; covers ${p.property.covers.map((f) => `\`${f}\``).join(", ")}` : ""}`),
            "Read the model body's actions next to the code in the diff. Does each step of the model do what the lane's code does (the same calls, keys, retries and orderings), and does the code do what the model's guard assumes? A model that no longer describes the code, or a pin this lane ran that does not hold, means the task is not FIXED; a check this lane does not run is judged at the merge, not here.",
          ];
        }),
        "",
        `QA receipts the implementer saved (screenshots/logs of the real run) are in ${lane.qa_dir}. Receipts are required only for a change to a UI a person sees or clicks (a web page, an app screen); for such a change, missing receipts mean NOT-FIXED. A library API, CLI output, config or docs change needs none, so do not count their absence against it.`,
        "",
        ...(s.runtime ? [`OrbStack evidence for this lane head: ${JSON.stringify(lane.history.findLast((r) => r.head_sha === lane.last_head_sha)?.runtime_evidence ?? {})}. Inspect whether the assertions demonstrate each claim. Treat additional untested behavioral findings as hypotheses.`] : []),
        ...harnessFacts(task, lane, { monotonicGate: s.monotonic_gate === true }),
        ...(flags.length
          ? [
              "## Test-integrity flags (answer each one)",
              "Review these test edits against the plan.",
              ...flags.map((f) => (f.repro ? reproFlagLine(f) : `- ${f.id}: ${f.kind === "test_disabled" ? "test likely skipped or disabled" : "assertion likely weakened or removed"} in \`${f.file}\` (${f.why})`)),
              "For every flag, write one line before the ATTEST line:",
              "`FLAG <id>: OK — <why the edit is legitimate (the step asks for it, the assertion is equivalent or stricter)>` or `FLAG <id>: PROBLEM — <what got weaker or switched off>`.",
              "A PROBLEM flag means the task is not FIXED.",
              ...(reattest ? [`Your previous attestation left ${reattest.join(", ")} unanswered: answer every flag this time.`] : []),
              "",
            ]
          : []),
        ...(task.protected_edits ?? []).filter((edit) => edit.base_sha === wb)
          .map((edit) => `Protected edit approved for ${edit.path} under ${edit.decision_ref}: ${edit.reason}. Review the actual diff and the integrity of any changed check.`),
        "## Test integrity (judge it yourself)",
        `- Run \`git diff --stat ${attestBase}..${lane.last_head_sha}\` and read every changed test file in full.`,
        "- A weakened assertion (exact value -> 'is not None' / 'toBeDefined' / wider tolerance / wildcard), a deleted assertion, or a skipped/disabled test that the plan step does not ask for: NOT-FIXED.",
        "- Distinguish checks proving new behaviour from regression checks protecting existing behaviour. A regression, static assertion or absence check may legitimately pass on base. New behaviour needs evidence that would fail without it.",
        "- A test whose expected value is copied from the implementation (a mirror test), or that only restates the change (a constant, a string, that a call happened), is not coverage.",
        `- ${SUPPRESSION_DEFECT} Name the directive, the check and the wrong behaviour it now accepts: NOT-FIXED. A suppression that is itself the assertion (a negative type test), or that silences a faulty or style-only rule, is not a defect.`,
        "- A comment is not a defect by itself and needs no answer here. A comment that is the only evidence for an acceptance check means the behaviour is missing.",
        ...(task.local_checks.length ? [] : ["- This task has no automated check: if the diff adds no test and gives no reason none is possible, PARTIAL."]),
        "",
        ...priorSec.lines,
        "## Exhaustive single-pass audit (do not stop at the first defect)",
        `- Finish auditing ${auditScope} before deciding your verdict — NEVER stop investigating after finding the first bug.`,
        ...(task.review_rule
          ? ["- Report EVERY regression caused by this patch (with file, line, and root cause) in your review body and in the final ATTEST line; put independent out-of-scope discoveries on separate DISCOVERY lines so they are recorded separately without blocking this repair."]
          : ["- Report EVERY independent defect you find in this single attestation: list each defect (with file, line, and root cause) in your review body before the final structured lines, and summarize every blocking defect in the final ATTEST line so the next implementer fixes them all in one iteration instead of surfacing them one per round."]),
        ...(C.reproOn(s) ? ["- When multiple failing inputs, edge shapes, or sibling code paths violate the SAME underlying rule or pin, combine all of those failing cases into ONE parameterized `REPRO` test (multiple subtests or table cases in that one file) rather than dribbling one variant per round."] : []),
        ...(C.reproOn(s) && C.reproCiteOn(s) ? [`- Follow the \`CITES\` and \`REALISM\` rules in the Reproductions section below: audit thoroughly for real blocking defects, and do not attach note-only \`REPRO\` blocks on a \`PARTIAL\` or \`NOT-FIXED\` verdict unless you also attach a blocking \`REPRO\` block (a \`PARTIAL\` or \`NOT-FIXED\` verdict whose only \`REPRO\` blocks are filed as notes closes the task as done; describe non-blocking notes in prose instead${contract ? ", or file note blocks on a `FIXED` verdict" : ""}).`] : []),
        "",
        ...(task.review_rule ? [
          `Attest this agreed rule: ${task.review_rule.rule}`,
          `Check: ${task.review_rule.command}. It must now emit: ${task.review_rule.passes_with}`,
          "Judge this repair and regressions caused by its patch. Put independent discoveries on separate DISCOVERY lines before the verdict.",
          "Use DISCOVERY: <trigger> | <consequence> | <evidence>.",
        ] : ["Decide whether the task is FIXED (fully implemented, every acceptance check meaningfully covered, nothing out of scope broken), PARTIAL, or NOT-FIXED. Run the checks or read the code yourself; do not trust the summary above."]),
        // the finding-to-test handoff: the REPRO blocks come first, the ATTEST line stays last
        ...(C.reproOn(s) ? ["", ...(C.citeContract(s, task) ? reproCitePrompt(C.citeContract(s, task), { monotonicGate: s.monotonic_gate === true, planAdherence: s.plan_adherence === true }) : C.reproCiteOn(s) ? reproStakesPrompt(planStakes(s), { monotonicGate: s.monotonic_gate === true, planAdherence: s.plan_adherence === true }) : s.plan_adherence === true ? reproRealismPrompt({ monotonicGate: s.monotonic_gate === true }) : reproPrompt({ monotonicGate: s.monotonic_gate === true }))] : []),
        ...(planAdherence ? ["", ...planAdherencePrompt({ reattest: planReattest, holdPolicy: holdPolicyOf(s) })] : []),
        C.reproOn(s)
          ? `Finish with any REPRO blocks, any PRIOR lines asked for above, ${flags.length ? `the ${flags.length} FLAG line(s), ` : ""}${planAdherence ? "the PLAN line, " : ""}then exactly one ATTEST line, nothing after it:`
          : flags.length || planAdherence
            ? `Finish with ${[flags.length ? `the ${flags.length} FLAG line(s)` : "", planAdherence ? "the PLAN line" : ""].filter(Boolean).join(", ")}, then exactly one ATTEST line, nothing after it:`
            : "Finish with exactly one line, nothing after it:",
        `ATTEST ${task.id}: FIXED|PARTIAL|NOT-FIXED — <concise summary covering every blocking defect and concrete evidence: commands run, files, lines>`,
        "",
      ].join("\n");
      fs.writeFileSync(promptFile, body);
      const attBase = H.laneBase(attester);
      const ownSettings = attester === s.attester && !useVisualModel;
      const fixedAtt = useVisualModel && s.visual_model
        ? { model: s.visual_model, effort: buildEffortFor(attBase) }
        : ownSettings
          ? { model: s.attester_model ?? null, effort: s.attester_effort ?? null }
          : { model: null, effort: buildEffortFor(attBase) };
      // effort-only routing: one decision per assignment, before the command is built (see assign_lane_iteration)
      const routeMode = C.routingModeNow(s);
      const hasSavedDefault = Boolean(s.model_defaults && Object.hasOwn(s.model_defaults, attBase));
      const rawAttModel = fixedAtt.model !== null
        ? fixedAtt.model
        : hasSavedDefault
          ? s.model_defaults[attBase]
          : (attester !== s.attester ? (modelDefaults()[attBase] ?? null) : null);
      const syncedAtt = resolveModelForEffort(attBase, rawAttModel, fixedAtt.effort);
      let model = syncedAtt.model;
      let effort = syncedAtt.effort ?? fixedAtt.effort;
      // the tier this attestation launches at (step 5's lock stamp): null when it runs the fixed settings
      let attestTier = null;
      if (routeMode !== "off") {
        const fixedReason = C.routingFixedReason(s, "attester", routeMode, task);
        const minTier = C.routingMinTier(s, task, "attester");
        const decision = C.routeAssignment(s, {
          point: "attester", role: "attester", task, lane, iteration: lane.iterations, mode: routeMode, fixedReason, minTier,
          fixed: { vendor: H.laneBase(attester), model, effort: fixedAtt.effort, tier: null },
          inputs: () => {
            // PD-5: everything the lane changed that no attestation has covered, from the lane head at its last attested
            // iteration (else the wave base) to the lane head now
            const lastAttested = lane.history.findLast((h) => h?.attest !== undefined && typeof h.snapshot === "string");
            const from = lastAttested?.snapshot ?? attestBase;
            const rows = C.numstatOf(lane.worktree, `${from}..${lane.last_head_sha}`);
            const size = C.sizeOfDiff(s, lane, rows);
            const facts = { ...C.buildFacts(s, task, lane, { iteration: lane.iterations, rows, minTier, fixedReason }), ...size };
            const review = OR.reviewStatus(s, task, C.laneDirOf(s));
            const state = ROUTER.buildLaneState({
              task_id: task.id, title: task.title, step_text: task.step_text, files: taskPaths(task), stakes: s.stakes_lines ?? [], role: "attester",
              iteration: lane.iterations, reviews: review.records.length, streak: review.streak, integrity_flags: C.flagCount(lane),
              diffstat: rows, tests_docs_only: size.tests_docs_only,
            }, "attester");
            return { state, facts };
          },
        });
        if (decision?.ran?.vendor === H.laneBase(attester)) {
          model = decision.ran.model ?? null;
          effort = decision.ran.effort ?? null;
        }
        if (ROUTER.TIERS.includes(decision?.ran?.tier)) attestTier = decision.ran.tier;
      }
      const rexPrefix = REX.laneMetaPrefix({
        outputFile: outFile, tabsRoot: C.od(s, "rex"), tab: `attest ${s.slug} w${lane.wave}`, label: `${lane.id} attest (${attester})`,
        key: lane.id, run_id: s.run_id, lane: lane.id, kind: "attest",
      });
      const command = `cd ${H.shq(lane.worktree)} && ${rexPrefix}node ${H.shq(exe)} task --read-only${model ? ` --model ${H.shq(model)}` : ""}${effort ? ` --effort ${effort}` : ""} "$(cat ${H.shq(promptFile)})" > ${H.shq(outFile)} 2> ${H.shq(errFile)}`;
      lane.attest = {
        attempt_id: crypto.randomUUID(),
        lane: attester,
        stance: null,
        evidence: null,
        snapshot: lane.last_head_sha,
        diff_base: attestBase,
        output_file: outFile,
        prompt_file: promptFile,
        err_file: errFile,
        command,
        assigned_at: H.nowIso(),
        iteration: lane.iterations,
        // how this attestation launches (step 5's lock reads it at record time): the tier, null for the fixed settings
        routing: { tier: attestTier },
        execution: launchConfiguration({ vendor: H.laneBase(attester), model, effort }),
        flags,
        // one re-attestation per snapshot for unanswered flags (record_lane_attest)
        flag_misses: reattest ? prev.flag_misses ?? 1 : planReattest ? prev.flag_misses ?? 0 : 0,
        ...(planAdherence ? { plan_misses: planReattest ? prev.plan_misses ?? 1 : 0 } : {}),
      };
      H.pushEvent(s, `lane ${lane.id} attest assigned to ${attester} on ${lane.last_head_sha.slice(0, 10)}`);
      H.saveRun(s);
      return {
        lane_id: lane.id,
        attester,
        snapshot: lane.last_head_sha,
        prompt_file: promptFile,
        output_file: outFile,
        command,
        ...(flags.length ? { flags: flags.map((f) => `${f.id} ${f.kind} ${f.file}`) } : {}),
        note: "launch as a background Bash task; on completion call record_lane_attest",
      };
    },
  };

  tools.record_lane_attest = {
    description:
      "Record the attester's output: the task's attestation, parsed from it (`ATTEST T-n: FIXED|PARTIAL|NOT-FIXED — evidence`, plus a `FLAG J-n: OK|PROBLEM — reason` line per test-integrity flag the prompt listed). Refuses a same-vendor attester or a stale snapshot (an iteration was recorded since the assignment). For flags, the first time one is unanswered nothing is recorded, the lane stays 'attesting' and the result says needs_reattest (assign_lane_attest again); the second time on the same head the verdict is accepted and the flags are recorded as unanswered (listed in the report). On a run with monotonic_gate: true, a FIXED verdict that leaves a flag unanswered the second time is recorded as PARTIAL (contradiction), whether or not the task has an agreed review rule. A FIXED verdict with a flag answered PROBLEM is recorded as PARTIAL (contradiction). FIXED -> lane and task done; otherwise below lane_iter_cap the next iteration is allowed ('checking'), at the cap the lane is 'returned'. Finding-to-test handoff (run setting repro_handoff, default true): the REPRO blocks of a PARTIAL or NOT-FIXED output (`REPRO R-1: <behaviour>`, `FILE:`, `CMD:`, one fenced code block with the whole test file) are parsed tolerantly and stored on the TASK, not the lane, so they outlive a returned lane: task.repros[] {id (unique per task, renumbered on collision), from_lane, from_iter, reviewed_sha, by, behaviour, file, cmd, content_sha256, content_file (the file's text is kept beside the run's output, never in tracker.json), status 'proposed'}. At most 5 per attestation and 100 KB per file; a block whose FILE is not a new relative test path inside the repo (it must match the run's test paths, not be protected, not exist at the reviewed commit) or whose CMD does not name it is dropped with a note. The answer's repros {stored: [{id, behaviour, file}], notes, then} says what was kept; a verdict without blocks, with malformed ones, or FIXED is recorded all the same, and nothing is parsed with repro_handoff false.",
    schema: { type: "object", required: ["run_id", "lane_id"], properties: { run_id: { type: "string" }, lane_id: { type: "string" } } },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      const lane = C.laneOf(s, params.lane_id);
      if (lane.status !== "attesting" || !lane.attest) refuse("record_lane_attest.none_in_flight", `lane ${lane.id} has no attestation in flight (status ${lane.status})`);
      if (lane.attest.needs_reattest) refuse("record_lane_attest.flags_unanswered", `lane ${lane.id}: the last attestation left flag(s) ${lane.attest.needs_reattest.join(", ")} unanswered and was not recorded — assign_lane_attest again, then record that one`);
      if (lane.attest.missing_plan_line) refuse("record_lane_attest.plan_line_missing", `lane ${lane.id}: the last attestation gave no PLAN line and was not recorded — assign_lane_attest again, then record that one`);
      if (H.laneBase(lane.attest.lane) === H.laneBase(lane.executor)) refuse("record_lane_attest.same_vendor", `attester ${lane.attest.lane} is the same vendor as executor ${lane.executor}`);
      if (lane.attest.snapshot !== lane.last_head_sha) refuse("record_lane_attest.stale_head", `stale attestation: assigned on ${lane.attest.snapshot}, lane head is ${lane.last_head_sha} — re-assign`);
      const staleIssue = C.divergentLaneIssue(s, lane, { checkAttest: true });
      if (staleIssue) refuse("record_lane_attest.stale_base", staleIssue.reason);
      let text;
      try {
        text = fs.readFileSync(lane.attest.output_file, "utf8");
      } catch (err) {
        refuse("record_lane_attest.output_missing", `attester output not found: ${lane.attest.output_file} (${err.code ?? err.message})`);
      }
      const finishedAt = C.fileFinishedAt(lane.attest.output_file);
      const attestRex = REX.readRexSidecar(lane.attest.output_file);
      if (attestRex) lane.attest.rex = attestRex;
      const task = C.taskOf(s, lane.task_id);
      // the verdict, FLAG and PRIOR lines are read outside the test files of REPRO blocks: a test may quote such a line
      const { fenced } = scanRepros(text);
      const scan = text.split(/\r\n|\r|\n/).filter((_, i) => !fenced.has(i)).join("\n");
      let hit = null;
      for (const raw of scan.split("\n")) {
        const m = raw.trim().match(ATTEST_RE);
        if (m && m[1].toUpperCase() === task.id) hit = m;
      }
      if (!hit) refuse("record_lane_attest.no_verdict", `no \`ATTEST ${task.id}: FIXED|PARTIAL|NOT-FIXED — evidence\` line in ${lane.attest.output_file} — re-assign the attestation`);
      // one answer per test-integrity flag; the last line for an id wins
      const said = new Map();
      for (const raw of scan.split("\n")) {
        const m = raw.trim().match(FLAG_RE);
        if (m) said.set(m[1].toUpperCase(), { answer: m[2].toUpperCase(), reason: (m[3] ?? "").trim() || null });
      }
      const flags = (lane.attest.flags ?? []).map((f) => ({ ...f, answer: said.get(f.id)?.answer ?? null, reason: said.get(f.id)?.reason ?? null }));
      const unanswered = flags.filter((f) => !f.answer).map((f) => f.id);
      const planAdherence = s.plan_adherence === true;
      let planHit = null;
      if (planAdherence) {
        for (const raw of scan.split("\n")) {
          const m = raw.trim().match(PLAN_RE);
          if (m) planHit = m;
        }
      }
      // hold_policy auto_policy: one fail-safe rule for the attester's spelling (autoPlanReading)
      let planRated = null;
      let unclear = null;
      if (planAdherence && holdPolicyOf(s) === "auto_policy") ({ planHit, planRated, unclear } = autoPlanReading(text, planHit));
      const flagReattest = unanswered.length > 0 && !(lane.attest.flag_misses >= 1);
      const planReattest = planAdherence && !planHit && !(lane.attest.plan_misses >= 1);
      if (flagReattest || planReattest) {
        if (flagReattest) {
          lane.attest.flag_misses = 1;
          lane.attest.needs_reattest = unanswered;
        }
        if (planReattest) {
          lane.attest.plan_misses = 1;
          lane.attest.missing_plan_line = true;
        }
        const missing = [...(flagReattest ? [`flag(s) ${unanswered.join(", ")} unanswered`] : []), ...(planReattest ? ["no PLAN line"] : [])].join("; ");
        // the verdict is not recorded on the lane, but the attestation ran and returned it: stamp the task's lock
        // record, so a fixed-settings PARTIAL/NOT-FIXED holds the re-attestation too (step 5's lock, P-7.7)
        const attestTs = H.nowIso();
        (task.attest_runs ??= []).push({ ts: attestTs, verdict: hit[2].toUpperCase(), ran_tier: lane.attest.routing?.tier ?? null });
        lane.history.push({ attest_unrecorded: hit[2].toUpperCase(), by: lane.attest.lane, ts: attestTs, snapshot: lane.attest.snapshot, ...(flagReattest ? { unanswered_flags: unanswered } : {}), ...(planReattest ? { missing_plan_line: true } : {}), ...(finishedAt ? { finished_at: finishedAt } : {}) });
        H.pushEvent(s, `lane ${lane.id} attestation not recorded: ${missing} — re-attest`);
        H.saveRun(s);
        const asks = [...(flagReattest ? [`answer ${unanswered.join(", ")} with FLAG lines`] : []), ...(planReattest ? ["give a PLAN line"] : [])].join(" and ");
        return {
          lane_id: lane.id,
          task_id: task.id,
          needs_reattest: true,
          ...(flagReattest ? { unanswered_flags: unanswered } : {}),
          ...(planReattest ? { missing_plan_line: true } : {}),
          lane_status: lane.status,
          next: `assign_lane_attest ${lane.id} again: the attester must ${asks}`,
        };
      }
      const plan = !planAdherence
        ? null
        : planHit
          ? { verdict: planHit[1].toUpperCase(), ...(planHit[1].toUpperCase() === "DEVIATES" ? (planRated
            ? { text: (planRated[2] ?? "").trim() || "no detail given", severity: /CLOSED/i.test(planRated[1]) ? "FAILS-CLOSED" : "FAILS-OPEN" }
            : { text: planHit[2].trim() || "no detail given" }) : {}) }
          : { verdict: "MISSING" };
      const holdReason = plan?.verdict === "DEVIATES" ? plan.text : plan?.verdict === "MISSING" ? `the attester gave no PLAN line twice on ${lane.attest.snapshot}` : null;
      let stance = hit[2].toUpperCase();
      let evidence = (hit[3] ?? "").trim() || null;
      const problems = flags.filter((f) => f.answer === "PROBLEM");
      let contradiction = null;
      if (stance === "FIXED" && unanswered.length && (task.review_rule || s.monotonic_gate === true)) {
        stance = "PARTIAL";
        contradiction = task.review_rule
          ? `agreed review has unanswered integrity flags: ${unanswered.join(", ")}`
          : `recorded as PARTIAL: the verdict says FIXED but flag(s) ${unanswered.join(", ")} were left unanswered on the second attestation of this head`;
        evidence = `${contradiction}${evidence ? ` | attester: ${evidence}` : ""}`;
      }
      if (stance === "FIXED" && problems.length) {
        // the attester's own flag answer says a test got weaker: that is not FIXED, whatever the verdict line says
        contradiction = `recorded as PARTIAL: the verdict says FIXED but ${problems.map((f) => `FLAG ${f.id} (${f.file}) was answered PROBLEM${f.reason ? ` — ${f.reason}` : ""}`).join("; ")}`;
        stance = "PARTIAL";
        evidence = `${contradiction}${evidence ? ` | attester: ${evidence}` : ""}`;
      }
      if (s.repro_container?.on && stance === "FIXED") {
        const target = C.implRuntimeTarget(s, lane.id);
        const iter = lane.history.findLast((entry) => entry.head_sha === lane.last_head_sha && Number.isInteger(entry.iter))?.iter;
        for (const rep of C.verifiedRepros(task)) {
          const reason = C.reproCredit(s, task, rep, target, "fix", C.fixAttempt(lane, iter));
          if (!reason) continue;
          contradiction = `reproduction ${rep.id} has no credited container pass on ${lane.last_head_sha}: ${reason}`;
          evidence = `${contradiction}${evidence ? ` | ${evidence}` : ""}`;
          stance = "PARTIAL";
          break;
        }
      }
      // the receipts a closing verdict rests on (container_claims_verified)
      const closing = { claims: s.runtime ? C.recordedRowClaims(s, lane, task) : [], receipts: null };
      if (s.runtime && stance === "FIXED") {
        const { claims } = closing;
        if (claims.length) closing.receipts = C.requireRuntimeClaims(s, C.implRuntimeTarget(s, lane.id), claims);
      }
      // what a later prompt or the replan signal needs from this verdict (the history keeps no full text): the iteration it
      // reviewed, the verdict line, the output file, when the file was written, and the PRIOR lines it answered
      const prior = OR.parsePrior(scan);
      const attestExtra = {
        reviewed_iter: lane.history.findLast((h) => Number.isInteger(h.iter) && h.attest === undefined && h.attest_unrecorded === undefined)?.iter ?? lane.attest.iteration,
        summary: OR.capSummary(evidence),
        output_file: lane.attest.output_file,
        ...(lane.attest.execution ? { execution: lane.attest.execution } : {}),
        ...(finishedAt ? { finished_at: finishedAt } : {}),
        ...(prior.length ? { prior } : {}),
      };
      if (task.review_rule) {
        const discoveries = OR.parseDiscoveries(scan);
        const stored = task.review_discoveries ??= [];
        for (const discovery of discoveries) {
          const id = sha256(JSON.stringify([task.id, discovery])).slice(0, 16);
          if (!stored.some((entry) => entry.id === id)) stored.push({ id, ...discovery, head: lane.last_head_sha, wave: lane.wave });
        }
      }
      lane.attest.prior = prior;
      if (finishedAt) lane.attest.finished_at = finishedAt;
      lane.attest.stance = stance;
      lane.attest.evidence = evidence;
      lane.attest.flags = flags;
      if (plan) lane.attest.plan = plan;
      if (unanswered.length) lane.attest.unanswered_flags = unanswered;
      lane.attest.recorded_at = H.nowIso();
      // the task's attestation stamps (step 5's lock): the verdict and the tier this attestation launched at
      // (null for the fixed settings), so attestationLocked(task, mode) reads the task record alone
      (task.attest_runs ??= []).push({ ts: lane.attest.recorded_at, verdict: stance, ran_tier: lane.attest.routing?.tier ?? null });
      lane.history.push({
        attest: stance,
        by: lane.attest.lane,
        ts: lane.attest.recorded_at,
        snapshot: lane.attest.snapshot,
        ...attestExtra,
        ...(flags.length ? { flags: flags.map((f) => ({ id: f.id, kind: f.kind, file: f.file, answer: f.answer, reason: f.reason })) } : {}),
        ...(unanswered.length ? { unanswered_flags: unanswered } : {}),
        ...(contradiction ? { contradiction } : {}),
        ...(plan ? { plan } : {}),
      });
      // The finding-to-test handoff. On unflagged runs every reproduction flag this attestation was asked is marked answered
      // now; on flagged runs (monotonic_gate) only flags answered OK or PROBLEM are, so unanswered ones are asked again. The
      // REPRO blocks of a PARTIAL / NOT-FIXED verdict are stored on the task (none for FIXED); a block that cannot be kept
      // becomes a note, and nothing here refuses the verdict.
      for (const f of flags.filter((x) => x.repro && (s.monotonic_gate !== true || x.answer === "OK" || x.answer === "PROBLEM")))
        for (const e of (task.repros ?? []).find((q) => q.id === f.repro)?.edits ?? []) if (e.key === f.key) e.answered = true;
      const finish = (ro) => {
        let reproAnswer = null;
        if (ro) {
          lane.attest.repros = { stored: ro.stored.map((r) => r.id), notes: ro.notes, ...(ro.filed.length ? { filed: ro.filed.map((n) => n.id) } : {}), ...(ro.malformed.length ? { malformed: ro.malformed } : {}), ...(ro.blocked_convergence?.length ? { blocked_convergence: ro.blocked_convergence } : {}) };
          if (ro.stored.length || ro.notes.length || ro.filed.length || ro.malformed.length) lane.history[lane.history.length - 1].repros = lane.attest.repros;
          reproAnswer = {
            stored: ro.stored.map((r) => ({ id: r.id, behaviour: r.behaviour, file: r.file, ...(s.repro_container?.on ? { status: r.status, class: r.runs?.at(-1)?.class } : {}) })),
            notes: stance !== "FIXED" && !ro.stored.length && !ro.notes.length && !ro.filed.length ? ["no reproduction came with the verdict"] : ro.notes,
            ...(ro.filed.length ? { filed: ro.filed.map((n) => ({ id: n.id, behaviour: n.behaviour, why: n.why, ...(n.cites_stakes ? { cites_stakes: true } : {}) })), filed_means: "not checks: each cites no pin, acceptance criterion or Stakes line of this task, or was rated EDGE by the attester, so no executor receives it; the report lists them for the operator to weigh as known issues" } : {}),
            ...(ro.stored.length ? { then: s.repro_container?.on ? "only container-confirmed reproductions are handed to the next executor" : "the next iteration of this task verifies each on its starting commit before the executor runs; one that fails there because a test failed becomes a check the executor must make pass" } : {}),
          };
        }
        // Notes alone never block a task. A PARTIAL / NOT-FIXED verdict whose every reproduction block was filed as a note (it
        // cites no pin, criterion or Stakes line of the task), that kept no reproduction as a check, dropped no block as
        // malformed and raised no test-integrity problem, names no requirement the lane fails: the lane passed every check, so
        // the task is done like a FIXED one. The verdict stays as the attester gave it; the notes stay filed for the operator.
        const monotonicContainer = s.monotonic_gate === true && Boolean(s.repro_container?.on);
        const priorHist = monotonicContainer ? OR.priorHistoryStatus(s, task, C.laneDirOf(s), OR.reviewStatus(s, task, C.laneDirOf(s))) : null;
        const fresh = new Set(ro?.stored ?? []);
        const allVerifiedPass = monotonicContainer && C.priorVerifiedPass(s, lane, task, fresh);
        const runtimeReady = monotonicContainer && C.runtimeClaimsReady(s, lane, task);
        const blockedConvergence = ro?.blocked_convergence ?? [];
        const carriedReady = monotonicContainer && C.carriedConvergeable(task, fresh);
        const notesOnly = lane.attest.stance !== "FIXED" && !contradiction && !problems.length && !unanswered.length &&
          (lane.attest.repros?.filed ?? []).length > 0 && !(lane.attest.repros?.stored ?? []).length && !(lane.attest.repros?.notes ?? []).length &&
          !(lane.attest.repros?.malformed ?? []).length &&
          (!monotonicContainer || (lane.attest.stance === "PARTIAL" && allVerifiedPass && runtimeReady && carriedReady && !blockedConvergence.length &&
            (priorHist.earlier_count === 0 || priorHist.all_fixed)));
        if (notesOnly && s.runtime && !monotonicContainer) {
          const { claims } = closing;
          if (claims.length) closing.receipts = C.requireRuntimeClaims(s, C.implRuntimeTarget(s, lane.id), claims);
        }
        const { fileNote, fileRepro } = C.convergedNoteFiler(lane, task, H.nowIso());
        const carriedRepros = () => (task.repros ?? []).filter((rep) => !fresh.has(rep) && !rep.converged_note_id && C.isConvergeableUnconfirmed(rep) && rep.status === "unresolved");
        const fileCarried = () => carriedRepros().map(fileRepro);
        const stored = ro?.stored ?? [];
        const unconfirmedPartial = !notesOnly && monotonicContainer && lane.attest.stance === "PARTIAL" && !contradiction && !problems.length &&
          !unanswered.length && !(lane.attest.repros?.malformed ?? []).length && !blockedConvergence.length && priorHist.all_fixed &&
          allVerifiedPass && runtimeReady && carriedReady && !stored.some((r) => r.status === "verified") && stored.every(C.isConvergeableUnconfirmed);
        if (holdReason) {
          const closes = lane.attest.stance === "FIXED" || notesOnly || unconfirmedPartial;
          const plan_hold = {
            reason: holdReason,
            by: lane.attest.lane,
            head: lane.attest.snapshot,
            stance: lane.attest.stance,
            would: closes ? "done" : lane.iterations >= s.lane_iter_cap ? "returned" : "checking",
            at: H.nowIso(),
            ...(plan?.severity ? { severity: plan.severity } : {}),
            // what makes the attester's FAILS-CLOSED untrustworthy, read by hold_policy auto_policy (rule 3 when any)
            ...(holdPolicyOf(s) === "auto_policy" && unsafeHold({ plan, problems, unanswered, contradiction, unclear }).length ? { unsafe: unsafeHold({ plan, problems, unanswered, contradiction, unclear }) } : {}),
            ...(notesOnly || unconfirmedPartial
              ? {
                  pending_close: {
                    kind: notesOnly ? "notes_only" : "unconfirmed_partial",
                    ...(notesOnly ? { filed: [...lane.attest.repros.filed] } : { current: stored.filter((rep) => rep.status === "unresolved").map((rep) => rep.id) }),
                    carried: monotonicContainer ? carriedRepros().map((rep) => rep.id) : [],
                  },
                }
              : {}),
          };
          fire("plan_hold", lane, "opened", { write() { lane.plan_hold = plan_hold; } });
          lane.history[lane.history.length - 1].plan_hold = { reason: holdReason, would: lane.plan_hold.would };
        }
        if (notesOnly && !holdReason) {
          const accepted = [...lane.attest.repros.filed, ...(monotonicContainer ? fileCarried() : [])];
          lane.attest.accepted_on_notes = accepted;
          lane.history[lane.history.length - 1].accepted_on_notes = accepted;
        }
        if (unconfirmedPartial && !holdReason)
          C.closeOnUnconfirmed(s, lane, task, lane.history.length - 1, stored.filter((rep) => rep.status === "unresolved"), carriedRepros(), { fileNote, fileRepro });
        let next;
        let autoAnswer = null;
        if (holdReason) {
          fire("lane", lane, "attested_held", { hold: lane.plan_hold });
          if (holdAsks(s)) C.note(task, s.wave, `${lane.id} held for an operator decision after ${lane.attest.stance} by ${lane.attest.lane}: ${holdReason}`);
          next = `answer_plan_hold ${lane.id} (operator decision${holdTimeoutHint(s)})`;
          if (!holdAsks(s)) {
            autoAnswer = C.answerHoldByPolicy(s, lane, task);
            next = autoAnswer.next;
          }
        } else if (lane.attest.stance === "FIXED" || notesOnly || unconfirmedPartial) {
          if (runtimeReady && !closing.receipts && closing.claims.length) closing.receipts = C.requireRuntimeClaims(s, C.implRuntimeTarget(s, lane.id), closing.claims);
          const facts = { s, lane, task, ...closing, closes: notesOnly ? "notes_only" : unconfirmedPartial ? "unconfirmed_partial" : "fixed" };
          fire("lane", lane, "attested_done", facts);
          fire("task", task, "attested_done", facts);
          C.note(task, s.wave, notesOnly
            ? `${lane.id} attested ${lane.attest.stance} by ${lane.attest.lane} with notes only (${lane.attest.repros.filed.join(", ")}): notes do not block, task done`
            : unconfirmedPartial
              ? `${lane.id} attested ${lane.attest.stance} by ${lane.attest.lane} with no confirmed reproduction and every earlier finding answered FIXED: filed as notes (${lane.attest.accepted_on_notes.join(", ")}), task done`
              : `${lane.id} attested FIXED by ${lane.attest.lane}`);
          C.addRegressionChecks(s, task, s.wave);
          next = "done";
        } else if (lane.iterations >= s.lane_iter_cap) {
          fire("lane", lane, "attested_capped", { s });
          fire("task", task, "attested_capped", { s, lane });
          task.last_branch = lane.branch;
          C.note(task, s.wave, `${lane.id} ${lane.attest.stance} at the iteration cap: ${lane.attest.evidence ?? ""}`);
          next = "returned to routing";
        } else {
          fire("lane", lane, "attested_open");
          next = "assign_lane_iteration";
        }
        // the replan signal: reviews in a row that found defects on this task, across lanes (the event goes before the
        // attested event, so the lane's own event stays last)
        const streak = OR.reviewStatus(s, task, C.laneDirOf(s));
        const replan = OR.replanFor(s, task, C.laneDirOf(s));
        if (replan) H.pushEvent(s, OR.replanEvent(task, streak));
        H.pushEvent(s, `lane ${lane.id} attested ${lane.attest.stance} by ${lane.attest.lane} -> ${lane.status}`);
        H.saveRun(s);
        return {
          lane_id: lane.id,
          task_id: task.id,
          stance: lane.attest.stance,
          evidence: lane.attest.evidence,
          ...(notesOnly && !holdReason ? { accepted_on_notes: lane.attest.accepted_on_notes } : {}),
          ...(unconfirmedPartial && !holdReason ? { accepted_on_unconfirmed: true, accepted_on_notes: lane.attest.accepted_on_notes } : {}),
          ...(plan ? { plan } : {}),
          ...(holdReason && !autoAnswer ? { plan_hold: lane.plan_hold } : {}),
          ...(holdReason && holdTimeoutOf(s) !== null ? { hold_timeout: C.holdTimeoutSteps(s, lane) } : {}),
          ...(autoAnswer ? { plan_hold_answer: autoAnswer.answered } : {}),
          ...(streak.streak ? { review_streak: streak.streak } : {}),
          ...(replan ? { replan: [replan] } : {}),
          ...(prior.length ? { prior } : {}),
          ...(flags.length ? { flags: flags.map((f) => `${f.id} ${f.answer ?? "UNANSWERED"}${f.reason ? ` — ${f.reason}` : ""}`) } : {}),
          ...(unanswered.length ? { unanswered_flags: unanswered } : {}),
          ...(contradiction ? { contradiction } : {}),
          ...(reproAnswer ? { repros: reproAnswer } : {}),
          lane_status: lane.status,
          task_status: task.status,
          next,
        };
      };
      const ro = C.reproOn(s) ? C.storeRepros(s, lane, task, text, { notesOnly: stance === "FIXED" }) : null;
      if (!s.repro_container?.on || !ro?.stored.length) return finish(ro);
      const target = C.implRuntimeTarget(s, lane.id, lane.attest.snapshot);
      const attempt = { lane: lane.id, iter: lane.attest.iteration, attest_id: lane.attest.attempt_id, kind: "validate" };
      return C.runRepros(s, task, target, ro.stored, "validate", attempt, lane.out_dir).then((runs) => {
        if (C.loadImpl(params.run_id).revision !== s.revision)
          refuse("record_lane_attest.lane_changed", "lane changed while recording; retry record_lane_attest");
        for (const rep of ro.stored) {
          const run = runs.find((item) => item.id === rep.id);
          C.appendReproRun(rep, run);
          const reason = C.reproCredit(s, task, rep, target, "validate", attempt, false);
          if (!reason && run.class === "confirmed") {
            fire("repro", rep, "confirmed", { outcome: run.class });
            rep.verified_on = { sha: lane.attest.snapshot, kind: "container", evidence_id: run.evidence_id };
          } else if (!reason && run.class === "refuted") {
            fire("repro", rep, "refuted", { outcome: run.class });
            rep.reject_reason = "reproduction passed on the reviewed head";
          } else {
            fire("repro", rep, "unclassified", { outcome: reason ? "uncredited" : String(run.class) });
            rep.unresolved_reason = reason ?? run.reason ?? "the reproduction could not be classified";
            if (s.monotonic_gate === true) rep.unresolved_kind = reason ? "infra" : run.unresolved_kind ?? "infra";
          }
        }
        return finish(ro);
      });
    },
  };

  Object.assign(C, {
    firstCaptures, foundCounterexamples, uniqueDrops, counterexampleDrops, executorRunFailure, baseLists,
    executionContext,
  });
}
