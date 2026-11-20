// Pure decisions the worker makes: what changed between two boards (notifications), what the status bar says,
// which agent gets the command, and the command itself.

const key = (r) => `${r.scope}:${r.slug}`;
const GO_LABELS = /^(Ready to plan|Ready to build|Review ended without approval|Known issue fired)/;

// Notifications for what changed from `prev` to `next` (same project root).
export function diffBoards(prev, next) {
  const before = new Map((prev?.rows ?? []).map((r) => [key(r), r]));
  const out = [];
  for (const r of next?.rows ?? []) {
    const p = before.get(key(r));
    if (!p) continue;
    let said = false;
    if (r.review && (r.review.gate_count ?? 0) > (p.review?.gate_count ?? 0) && r.review.run_id === (p.review?.run_id ?? r.review.run_id)) {
      out.push({ title: `${r.slug}: review gate ${r.review.gate}`, body: `Cycle ${r.review.cycle}/${r.review.cycle_cap}` });
      said = true;
    }
    if (r.build?.gate_at && r.build.gate_at !== p.build?.gate_at) {
      out.push({ title: `${r.slug}: wave ${r.build.wave} gate ${r.build.gate}`, body: r.build.wave_cap ? `Wave ${r.build.wave}/${r.build.wave_cap}` : undefined });
      said = true;
    }
    if (p.build?.status === "open" && r.build && r.build.status !== "open") {
      out.push({ title: `${r.slug}: build closed`, body: `Outcome: ${r.build.outcome ?? "closed"}` });
      said = true;
    }
    if (!said && r.label !== p.label && r.go && GO_LABELS.test(r.label)) {
      out.push({ title: `${r.slug}: ${r.label}`, body: r.next ? `Next: ${r.next}` : undefined });
    }
  }
  return out.map((e) => (e.body === undefined ? { title: e.title } : e));
}

// The one status bar item: the open build, else the open review, else a count.
export function pickStatus(board) {
  if (!board) return { text: "spec-workflow", icon: "layers", tone: "neutral", tooltip: "No pipeline state for the focused workspace", visible: true };
  const rows = board.rows ?? [];
  const build = rows.find((r) => r.build?.status === "open");
  if (build) {
    const b = build.build;
    const gate = b.gate ? ` · gate ${b.gate}` : "";
    return {
      text: `${build.slug} · wave ${b.wave}${b.wave_cap ? `/${b.wave_cap}` : ""}${gate}`,
      icon: "hammer",
      tone: b.gate === "HELD" ? "warning" : b.gate === "OPEN" ? "success" : "accent",
      tooltip: `spec-ralph build ${b.run_id}`,
      visible: true,
    };
  }
  const review = rows.find((r) => r.review?.status === "open");
  if (review) {
    const v = review.review;
    const gate = v.gate ? ` · gate ${v.gate}` : "";
    return {
      text: `${review.slug} · cycle ${v.cycle}/${v.cycle_cap}${gate}`,
      icon: "search",
      tone: v.gate === "HELD" ? "warning" : v.gate === "OPEN" ? "success" : "accent",
      tooltip: `spec-ralplan review ${v.run_id}`,
      visible: true,
    };
  }
  const waiting = rows.filter((r) => r.go).length;
  return {
    text: rows.length ? `specs ${rows.length}${waiting ? ` · ${waiting} ready` : ""}` : "spec-workflow",
    icon: "layers",
    tone: "neutral",
    tooltip: rows.length ? `${waiting} spec${waiting === 1 ? "" : "s"} waiting for a go-ahead` : "No specs in this project",
    visible: true,
  };
}

// An idle Claude agent in the focused workspace: at its prompt, not working or blocked on a permission.
export function chooseAgent(agents) {
  const idle = (agents ?? []).filter((a) => a.terminalId && /claude/i.test(a.agent ?? "") && (a.state === "waiting" || a.state === "done"));
  idle.sort((a, b) => (b.stateStartedAt ?? 0) - (a.stateStartedAt ?? 0));
  return idle[0] ?? null;
}

// spec-flow is the entry point: it re-derives the stage, runs the preflight and shows the brief before it starts
// a stage, so the button never bypasses its checkpoint. The spec's path disambiguates a workspace slug from a repo one.
export function commandFor(row) {
  // A trace path would read as a spec path to spec-flow (section 1), so a slug with no spec goes by its bare slug.
  const target = row.status?.spec != null && row.paths?.spec ? row.paths.spec : row.slug;
  return `/spec-workflow:spec-flow ${target}`;
}
