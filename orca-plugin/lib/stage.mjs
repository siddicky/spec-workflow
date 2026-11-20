// Pure: what one slug's artifacts say about where it stands, and the command that moves it on.
// Encodes the stage table of plugins/spec-workflow/skills/spec-flow/SKILL.md section 2. Each run's own tracker is the
// truth (never an index), and the gate shown is the one the tracker stored: nothing here recomputes a gate.

export const STAGES = ["trace", "spec", "plan", "review", "build"];

// Line 2 of a stage file: `> Status: <text>`.
export function parseStatus(text) {
  const line = (text ?? "").split(/\r?\n/)[1] ?? "";
  const m = line.match(/^>\s*Status:\s*(.*)$/);
  if (!m) return null;
  const raw = m[1].trim();
  const approved = /^APPROVED by user/i.test(raw);
  const override = approved ? (raw.match(/\(override:\s*([^)]*)\)?/)?.[1]?.trim() ?? null) : null;
  return { raw, approved, draft: /^DRAFT/i.test(raw), traced: /^TRACED/i.test(raw), override };
}

// `| KI | From | Trigger | Signal in production | Fix if it happens | Status |` rows (spec-deep-dive section 6).
export function parseKnownIssues(text) {
  if (!text) return [];
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    if (!/^KI-\d+$/.test(cells[0] ?? "") || cells.length < 6) continue;
    const status = cells[cells.length - 1];
    const kind = /^hit\b/i.test(status)
      ? "hit"
      : /^fixing in\b/i.test(status)
        ? "fixing"
        : /^fixed by\b/i.test(status)
          ? "fixed"
          : /^dropped\b/i.test(status)
            ? "dropped"
            : "open";
    rows.push({ id: cells[0], from: cells[1], trigger: cells[2], signal: cells[3], fix: cells[4], status, kind });
  }
  return rows;
}

const isEdge = (f) => /^\s*\[EDGE\]/.test(f.description ?? "");
const lastStance = (f) => (f.attestations ?? []).at(-1)?.stance ?? null;

// The review run as the panel shows it.
export function summarizeReview(t) {
  if (!t) return null;
  const lanes = Object.entries(t.lanes && typeof t.lanes === "object" && !Array.isArray(t.lanes) ? t.lanes : {}).map(
    ([id, l]) => ({ id, role: l.role ?? null, effort: l.effort ?? null, status: l.status ?? null, verdict: l.results?.at(-1)?.verdict ?? null }),
  );
  const findings = (t.findings ?? [])
    .filter((f) => !f.merged_into)
    .map((f) => ({
      id: f.id,
      severity: f.severity ?? null,
      disposition: f.disposition ?? null,
      edge: isEdge(f),
      stance: lastStance(f),
      lane: f.lane ?? null,
      cycle: f.cycle_added ?? null,
      description: (f.description ?? "").replace(/^\s*\[EDGE\]\s*/, ""),
      ref: f.ref ?? null,
    }));
  const lastGate = (t.gate_evaluations ?? []).at(-1) ?? null;
  return {
    kind: "review",
    run_id: t.run_id,
    name: t.name ?? null,
    mode: t.mode ?? null,
    status: t.status ?? null,
    cycle: t.cycle ?? null,
    cycle_cap: t.cycle_cap ?? null,
    revision: t.revision ?? null,
    artifact_path: t.artifact_path ?? null,
    lanes,
    findings,
    gate: lastGate ? { gate: lastGate.gate, cycle: lastGate.cycle, reasons: lastGate.reasons ?? [], warnings: lastGate.warnings ?? [], ts: lastGate.ts ?? null } : null,
    gate_count: (t.gate_evaluations ?? []).length,
    close_reason: t.close_reason ?? null,
  };
}

// The build as the panel shows it.
export function summarizeBuild(t) {
  if (!t) return null;
  const waves = (t.waves ?? []).map((w) => ({
    n: w.n,
    task_ids: w.task_ids ?? [],
    lanes: w.lanes ?? [],
    merge: w.merge
      ? {
          head_sha: w.merge.head_sha ?? null,
          all_checks_passed: w.merge.all_checks_passed ?? null,
          conflicts: (w.merge.conflicts ?? []).length,
          checks: [...(w.merge.verification ?? []), ...(w.merge.merge_checks ?? []), ...(w.merge.local_checks ?? [])]
            .filter((c) => c && typeof c === "object")
            .map((c) => ({ cmd: c.cmd ?? c.command ?? "", exit: c.exit ?? c.exit_code ?? null, preexisting: Boolean(c.preexisting) })),
        }
      : null,
    gate: w.gate ? { status: w.gate.status ?? null, reasons: w.gate.reasons ?? [], recorded_at: w.gate.recorded_at ?? null } : null,
  }));
  return {
    kind: "build",
    run_id: t.run_id,
    slug: t.slug ?? null,
    status: t.status ?? null,
    outcome: t.outcome ?? null,
    wave: t.wave ?? 0,
    wave_cap: t.wave_cap ?? null,
    revision: t.revision ?? null,
    integration_branch: t.integration_branch ?? null,
    repos: t.repos && typeof t.repos === "object" ? Object.keys(t.repos) : null,
    tasks: (t.tasks ?? []).map((x) => ({ id: x.id, title: x.title ?? "", status: x.status ?? null, plan_step: x.plan_step ?? null })),
    lanes: (t.lanes ?? []).map((l) => ({
      id: l.id,
      task_id: l.task_id ?? null,
      wave: l.wave ?? null,
      status: l.status ?? null,
      iter: l.current_iter ?? null,
      phase: l.phase === "red" ? "red" : "green",
    })),
    waves,
    close_reason: t.close_reason ?? null,
  };
}

const cmd = (stage, args) => `/spec-workflow:${stage} ${args}`.trim();

// files: {trace, spec, plan, knownIssues} (text or null) + paths; review, build: summaries or null;
// workspace: true when the plan should build across repos. Returns the slug's row.
export function deriveStage({ slug, paths = {}, files = {}, review = null, build = null, workspaceRoot = null }) {
  const trace = files.trace != null ? parseStatus(files.trace) ?? { raw: "", traced: true } : null;
  const spec = files.spec != null ? parseStatus(files.spec) ?? { raw: "(no status line)" } : null;
  const plan = files.plan != null ? parseStatus(files.plan) ?? { raw: "(no status line)" } : null;
  const issues = parseKnownIssues(files.knownIssues);
  const planMulti = files.plan != null && /^## Repos\b/m.test(files.plan);
  const light = review?.mode === "light";

  const stages = Object.fromEntries(STAGES.map((s) => [s, "none"]));
  if (trace) stages.trace = "done";
  if (spec) stages.spec = spec.approved ? "done" : "active";
  if (plan) stages.plan = plan.approved ? "done" : "active";
  if (review) stages.review = review.status === "open" ? "active" : review.gate?.gate === "HELD" ? "held" : "done";
  if (build) stages.build = build.status === "open" ? "active" : build.outcome === "complete" ? "done" : "held";

  const residue = [];
  if (plan?.override) residue.push({ kind: "override", text: `approved over a held gate: ${plan.override}` });
  for (const f of review?.findings ?? []) {
    if (f.stance === "PARTIAL" || f.stance === "NOT-FIXED") residue.push({ kind: "finding", text: `${f.id} ${f.severity ?? ""} fix ${f.stance}` });
  }
  const openIssues = issues.filter((i) => i.kind === "open" || i.kind === "hit" || i.kind === "fixing");
  if (openIssues.length) residue.push({ kind: "known-issues", text: `${openIssues.length} known issue${openIssues.length === 1 ? "" : "s"}, shipping with them` });

  const specPath = paths.spec ?? `.claude/specs/${slug}.md`;
  const planPath = paths.plan ?? `.claude/specs/${slug}.plan.md`;
  let state;
  const hit = issues.find((i) => i.kind === "hit");
  const fixing = issues.find((i) => i.kind === "fixing");

  if (hit) {
    state = { stage: 0, label: `Known issue fired: ${hit.id}`, next: cmd("spec-deep-dive", `${hit.id} of ${slug}: ${hit.status}`), paid: false, go: true };
  } else if (!spec && trace) {
    state = { stage: 0, label: "Deep dive paused", next: cmd("spec-deep-dive", `--resume ${paths.trace}`), paid: false, go: true };
  } else if (!spec) {
    state = { stage: 1, label: "Not started", next: null, paid: false, go: false };
  } else if (!spec.approved) {
    state = { stage: 1, label: "Interview paused (spec DRAFT)", next: cmd("spec-interview", `--resume ${specPath}`), paid: false, go: true };
  } else if (!plan && review?.status !== "open") {
    state = { stage: 2, label: "Ready to plan", next: cmd("spec-ralplan", specPath), paid: true, go: true };
  } else if (build?.status === "open") {
    state = {
      stage: 3,
      label: `Build in progress · wave ${build.wave}${build.wave_cap ? `/${build.wave_cap}` : ""}${build.waves.at(-1)?.gate?.status ? ` · gate ${build.waves.at(-1).gate.status}` : ""}`,
      next: cmd("spec-ralph", `${planPath}${planMulti && workspaceRoot ? ` --workspace ${workspaceRoot}` : ""}${light ? " --light" : ""}`),
      paid: true,
      go: true,
    };
  } else if (build && build.status !== "open") {
    state = { stage: 3, label: `Build finished: ${build.outcome ?? "closed"}`, next: null, paid: false, go: false, done: build.outcome === "complete" };
  } else if (review?.status === "open") {
    state = {
      stage: 2,
      label: `Review in progress · cycle ${review.cycle ?? "?"}/${review.cycle_cap ?? "?"}${review.gate ? ` · gate ${review.gate.gate}` : ""}`,
      next: cmd("spec-ralplan", `${specPath} --resume ${review.run_id}`),
      paid: true,
      go: true,
    };
  } else if (!plan.approved) {
    state = { stage: 2, label: "Review ended without approval", next: cmd("spec-ralplan", specPath), paid: true, go: true };
  } else {
    state = {
      stage: 3,
      label: plan.override ? "Ready to build (approved over a held gate)" : "Ready to build",
      next: cmd("spec-ralph", `${planPath}${planMulti && workspaceRoot ? ` --workspace ${workspaceRoot}` : ""}${light ? " --light" : ""}`),
      paid: true,
      go: true,
    };
  }
  if (fixing && !hit) residue.push({ kind: "fixing", text: `${fixing.id}: ${fixing.status}` });

  return {
    slug,
    ...state,
    // spec-flow is the entry the button uses: it runs the preflight and asks for the go-ahead itself.
    flow: cmd("spec-flow", slug),
    status: { trace: trace?.raw ?? null, spec: spec?.raw ?? null, plan: plan?.raw ?? null },
    stages,
    residue,
    known_issues: issues,
    multi_repo: planMulti,
    review: review
      ? { run_id: review.run_id, status: review.status, mode: review.mode, cycle: review.cycle, cycle_cap: review.cycle_cap, gate: review.gate?.gate ?? null, gate_count: review.gate_count }
      : null,
    build: build
      ? {
          run_id: build.run_id,
          status: build.status,
          outcome: build.outcome,
          wave: build.wave,
          wave_cap: build.wave_cap,
          gate: build.waves.at(-1)?.gate?.status ?? null,
          gate_at: build.waves.at(-1)?.gate?.recorded_at ?? null,
        }
      : null,
  };
}
