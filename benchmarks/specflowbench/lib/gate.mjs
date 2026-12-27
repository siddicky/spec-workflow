// Arm E's wave gate: what the orchestrator does with returned reviews, as fixed rules plus one independent judge call.
//   1. Every reported finding goes into the tracker's ledger; MINOR and NOTE are deferred as known issues.
//   2. A judge (fresh session, read-only) tries to reproduce each CRITICAL/MAJOR on the merged head and rules REAL or NOT_REAL.
//   3. REAL is adopted, which makes the tracker open a repair task for the next wave. NOT_REAL is rejected with the judge's evidence.
//      A finding the judge leaves unruled twice stands: silence never clears a finding.
//   4. A landed repair is re-attested on the merged head by a lane that did not report the finding.
import fs from "node:fs";

const MUST = ["CRITICAL", "MAJOR"];
const line = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export function jsonLines(text, tag) {
  return text.split("\n").filter((l) => l.replace(/^[\s`*>-]+/, "").startsWith(`${tag} `)).flatMap((l) => {
    try { return [JSON.parse(l.slice(l.indexOf("{"), l.lastIndexOf("}") + 1))]; } catch { return []; }
  });
}

// Findings of earlier waves whose repair has landed: a different lane answers FIXED or not on this head.
export async function attestCarried(ep, { g, reviewer, cwd, trace }) {
  const { call } = ep, run_id = g.gate_run_id;
  for (const c of g.carried_findings ?? []) {
    await call("adjudicate", { run_id, finding_id: c.finding_id, disposition: "ADOPTED", cycle_fixed: g.cycle, force: true, note: `landed by ${c.task_id}` });
    const state = await call("get_run", { run_id });
    const f = state.findings.find((x) => x.id === c.finding_id);
    const lane = Object.keys(state.lanes).find((l) => l !== f.lane) ?? Object.keys(state.lanes)[0];
    const a = await call("assign_task", { run_id, lane, kind: "attest", finding_ids: [c.finding_id], cwd });
    const prompt = fs.readFileSync(a.prompt_file, "utf8");
    fs.writeFileSync(a.output_file, `${await reviewer(prompt, cwd) || "(no answer)"}\n`);
    const r = await call("record_result", { run_id, lane, kind: "attest", task_id: a.task_id, exit_code: 0 });
    trace(`carried ${c.finding_id} attested by ${lane}: ${JSON.stringify(r.attestations ?? r.recorded ?? r).slice(0, 300)}`);
  }
}

export async function adjudicate(ep, { g, receipts, reviewer, cwd, trace }) {
  const { call } = ep, run_id = g.gate_run_id;
  const rows = [];
  for (const { lane, review } of receipts) for (const f of review?.findings ?? []) rows.push({ key: `K${rows.length + 1}`, lane, f });
  trace(`findings ${rows.map((r) => `${r.key}:${r.lane}:${r.f.severity}:${line(r.f.description).slice(0, 90)}`).join(" || ") || "none"}`);
  const must = rows.filter((r) => MUST.includes(r.f.severity) && r.f.test_hardening !== true);
  let rulings = [];
  if (must.length) {
    const question = `You are an independent judge. You did not write this code or these findings. Your current directory is the merged worktree of a finished change. Do not modify any file in it; write scratch files only under a directory you make with mktemp -d.

For each finding below decide whether it is a real defect of this code against the approved spec: reproduce it by running the code through its public functions. A finding is REAL only when you saw the wrong behaviour and the spec (or existing behaviour the spec protects) says it is wrong. It is NOT_REAL when it cannot happen, when the spec permits the behaviour, or when it is about style, tests or something the spec does not ask for.

# Approved spec

${ep.spec}

# Findings

${must.map((r) => `${r.key} (${r.f.severity}): ${line(r.f.description)}\n  trigger: ${line(r.f.trigger)}\n  consequence: ${line(r.f.consequence)}\n  reporter's evidence: ${line(r.f.evidence)}`).join("\n\n")}

End with one plain line per finding, nothing after them:
RULING {"key":"K1","ruling":"REAL"|"NOT_REAL","duplicate_of":null|"<earlier key that is the same defect>","evidence":"<command you ran and what it printed>"}`;
    const ruled = (r) => rulings.some((x) => x.key === r.key && ["REAL", "NOT_REAL"].includes(x.ruling));
    for (let ask = 0; ask < 2 && !must.every(ruled); ask++) rulings.push(...jsonLines(await reviewer(question, cwd), "RULING"));
  }
  const ids = new Map(), byLane = new Map();
  for (const r of rows) {
    const { f, lane, key } = r, res = byLane.get(lane) ?? []; byLane.set(lane, res);
    if (!must.includes(r)) { res.push({ local_id: f.local_id, disposition: "deferred", evidence: "not blocking: recorded as a known issue" }); continue; }
    const rule = rulings.find((x) => x.key === key);
    const added = await call("ledger_add", { run_id, lane, severity: f.severity, description: line(f.description) || key, scope_kind: f.scope_kind === "stakes" ? "stakes" : "requirement", scope_ref: line(f.scope_ref) || "spec", trigger: line(f.trigger) || "see description", consequence: line(f.consequence) || "see description", evidence: line(f.evidence) || "see review", ...(f.fix ? { fix: line(f.fix) } : {}) });
    const finding_id = added.finding_id ?? added.id;
    ids.set(key, finding_id);
    res.push({ local_id: f.local_id, disposition: "new", finding_id, evidence: `ledger ${finding_id}` });
    r.id = finding_id; r.rule = rule;
  }
  for (const [lane, resolutions] of byLane) await call("reconcile_review", { run_id, lane, resolutions });
  for (const r of must) {
    const ev = line(r.rule?.evidence) || "the judge gave no ruling twice, so the finding stands";
    const dup = r.rule?.duplicate_of && ids.get(r.rule.duplicate_of);
    if (r.rule?.ruling === "REAL" && dup && dup !== r.id) { try { await call("link_duplicate", { run_id, finding_id: r.id, duplicate_of: dup }); continue; } catch (e) { trace(`link ${r.id} to ${dup} refused, adopted on its own: ${e.message}`.slice(0, 300)); } }
    await call("adjudicate", { run_id, finding_id: r.id, disposition: r.rule?.ruling === "NOT_REAL" ? "ADJUDICATED-INVALID" : "ADOPTED", evidence: ev, note: `judge: ${ev}`.slice(0, 1000) });
  }
  trace(`rulings ${must.map((r) => `${r.key}=${r.id}:${r.rule?.ruling ?? "none"}`).join(" ")}`);
}
