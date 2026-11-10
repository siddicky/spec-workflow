// State invariants of a spec-ralph build run, checked from outside the server (test-impl-seq.sh calls this after
// every tool call of every generated sequence; test-impl.sh on a few hand-made states). It reads the tracker as a
// plain object and shares no code with impl.mjs, so a reader the server forgot cannot hide here too.
//
//   s       the run's tracker.json
//   ledger  Map(task id -> [{ac, cmd}]): the acceptance checks each plan or proposed task was created with
//           (record() keeps it up to date; call it with every state you see)
//   opts.completeOffered  true when impl_status.next offers `close_impl_run outcome=complete`, or the close was
//           just accepted on this state: the completion invariant is then checked as well
// Returns the list of violations (empty: the state is sound).

const OPEN = new Set(["pending", "returned", "active"]);
const closed = (t) => t.status === "skipped";
const findingsOf = (t) => (Array.isArray(t.finding_ids) && t.finding_ids.length ? t.finding_ids : t.finding_id ? [t.finding_id] : []);
const passed = (c) => c.exit === 0 || c.delta_ok === true;

export function record(ledger, s) {
  for (const t of s.tasks) if ((t.source === "plan" || t.source === "proposed") && !ledger.has(t.id) && !closed(t)) ledger.set(t.id, (t.local_checks ?? []).map((c) => ({ ac: c.ac ?? null, cmd: c.cmd })));
  return ledger;
}

// the changes no recorded merge has run with: stamped after the latest recorded merge was assigned
export function lateChanges(s) {
  const m = [...(s.waves ?? [])].reverse().find((w) => w.merge);
  return (s.changes ?? []).filter((c) => c.seq > (m ? (m.merge.seq ?? 0) : 0));
}

// What a wave merge is about to run (the manifest assign_wave_merge wrote), against the state it was built from:
// an AC's merge check never runs while an open task delivers the AC (its own, or handed to it), every check a
// done task or the run holds is run, none of an open or closed task is, and no branch of a closed task is merged.
export function checkManifest(s, manifest) {
  const bad = [];
  const byId = new Map(s.tasks.map((t) => [t.id, t]));
  const delivers = (t) => [...(t.source === "plan" || t.source === "proposed" ? (t.ac_refs ?? []) : []), ...(t.delivers_acs ?? [])];
  for (const c of manifest.checks.merge.filter((x) => !x.regression_for)) {
    const waiting = s.tasks.filter((t) => OPEN.has(t.status) && delivers(t).includes(c.ac));
    if (waiting.length) bad.push(`the merge runs ${c.ac}'s check \`${c.cmd}\` while ${waiting.map((t) => t.id).join(", ")} (open) still delivers ${c.ac}`);
  }
  for (const r of manifest.checks.local) {
    const holder = r.held_by ?? r.task_id;
    if (holder !== "run" && byId.get(holder)?.status !== "done") bad.push(`the merge runs \`${r.cmd}\` for ${holder}, which is ${byId.get(holder)?.status ?? "unknown"}`);
  }
  const ran = new Set(manifest.checks.local.map((r) => r.cmd));
  for (const t of s.tasks.filter((x) => x.status === "done")) for (const c of t.local_checks ?? []) if (!ran.has(c.cmd)) bad.push(`the merge does not run \`${c.cmd}\`, held by done task ${t.id}`);
  for (const c of s.run_checks ?? []) if (!ran.has(c.cmd)) bad.push(`the merge does not run \`${c.cmd}\`, held by the run`);
  for (const l of manifest.lanes) if (byId.get(l.task_id) && closed(byId.get(l.task_id))) bad.push(`the merge takes branch ${l.branch} of closed task ${l.task_id}`);
  return bad;
}

export function checkInvariants(s, ledger = new Map(), opts = {}) {
  const bad = [];
  const byId = new Map(s.tasks.map((t) => [t.id, t]));

  // 1. the dependency graph is acyclic
  const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      bad.push(`dependency cycle: ${[...path.slice(path.indexOf(id)), id].join(" -> ")}`);
      return;
    }
    state.set(id, 1);
    for (const d of byId.get(id)?.depends_on ?? []) visit(d, [...path, id]);
    state.set(id, 2);
  };
  for (const t of s.tasks) visit(t.id, []);

  // 2. a finding has one owner at most (so at most one open owner), and never a closed one
  const owners = new Map();
  for (const t of s.tasks) for (const f of findingsOf(t)) owners.set(f, [...(owners.get(f) ?? []), t]);
  for (const [f, ts] of owners) {
    const dead = ts.filter(closed);
    if (dead.length) bad.push(`${f} is still owned by closed task(s) ${dead.map((t) => t.id).join(", ")}`);
    const live = ts.filter((t) => !closed(t));
    if (live.length > 1) bad.push(`${f} has ${live.length} owners: ${live.map((t) => `${t.id} [${t.status}]`).join(", ")}`);
    if (live.length && s.unowned_findings?.[f]) bad.push(`${f} is owned by ${live[0].id} and also recorded as unowned`);
  }

  // 3. a closed task holds nothing; every acceptance check a plan or proposed task was created with is held by an
  //    open task, a done task or the run, or is recorded as waived
  for (const t of s.tasks.filter(closed)) {
    const held = [
      ...(t.local_checks ?? []).map((c) => `check ${c.cmd}`),
      ...(t.ac_refs ?? []).map((a) => `AC ${a}`),
      ...(t.delivers_acs ?? []).map((a) => `AC ${a}`),
      ...(t.regression_check ? ["a regression check"] : []),
      ...(t.regression_checks ?? []).map(() => "a regression check"),
      ...(t.conflict_branch ? [`branch ${t.conflict_branch}`] : []),
    ];
    if (held.length) bad.push(`closed task ${t.id} still holds: ${held.join(", ")}`);
  }
  const live = s.tasks.filter((t) => !closed(t));
  const heldBy = (c) => [
    ...live.filter((t) => (t.local_checks ?? []).some((x) => x.cmd === c.cmd)).map((t) => t.id),
    ...((s.run_checks ?? []).some((x) => x.cmd === c.cmd) ? ["run"] : []),
    ...((s.waived_checks ?? []).some((x) => x.cmd === c.cmd) ? ["waived"] : []),
  ];
  for (const [id, checks] of ledger) for (const c of checks) if (!heldBy(c).length) bad.push(`the acceptance check ${c.ac ?? ""} \`${c.cmd}\` of ${id} is held by no open or done task, not by the run, and is not recorded as waived`);

  // 4. no open (or done) task depends on a closed task
  for (const t of live) for (const d of t.depends_on ?? []) if (byId.get(d) && closed(byId.get(d))) bad.push(`${t.id} [${t.status}] depends on closed task ${d}`);

  // 4b. a done task does not stand on a branch that a resolution retired before it merged (its work would never
  //     land: such a task is closed with the repair that was resolved)
  for (const t of s.tasks.filter((x) => x.status === "done" && !x.gate_closed)) {
    const l = (s.lanes ?? []).filter((x) => x.task_id === t.id && (x.status === "done" || x.status === "superseded")).pop();
    if (l && l.status === "superseded" && !l.merged && String(l.superseded_by ?? "").startsWith("resolve_task")) bad.push(`${t.id} is done on branch ${l.branch}, which ${l.superseded_by} retired before it merged`);
  }

  // 5. the sequence is monotonic, and no merge claims a change that came after it
  const seqs = (s.changes ?? []).map((c) => c.seq);
  if (seqs.some((x, i) => i && x < seqs[i - 1])) bad.push("changes are not in sequence order");
  if (seqs.length && Math.max(...seqs) > (s.seq ?? 0)) bad.push("a change carries a number beyond the run's sequence");
  for (const w of s.waves ?? []) if (w.merge && (w.merge.seq ?? 0) > (s.seq ?? 0)) bad.push(`wave ${w.n} merge carries a number beyond the run's sequence`);

  // 6. complete is offered or accepted only when nothing changed after the latest recorded merge and no obligation
  //    is unmet: no open task, a clean latest merge with nothing deferred and an OPEN gate, and every acceptance
  //    check a done task or the run holds ran in that merge and passed
  if (opts.completeOffered) {
    const w = (s.waves ?? [])[s.waves.length - 1];
    const late = lateChanges(s);
    if (late.length) bad.push(`complete offered or accepted with change(s) newer than the latest merge: ${late.map((c) => c.what).join("; ")}`);
    const open = s.tasks.filter((t) => OPEN.has(t.status));
    if (open.length) bad.push(`complete offered or accepted with open task(s): ${open.map((t) => t.id).join(", ")}`);
    if (!w?.merge || !w?.gate) bad.push("complete offered or accepted without a recorded merge and gate on the latest wave");
    else {
      if (!w.merge.all_checks_passed) bad.push("complete offered or accepted with failing checks in the latest merge");
      if ((w.merge.deferred_merge_checks ?? []).length) bad.push("complete offered or accepted with deferred merge checks");
      if (w.merge.conflicts.length || (w.merge.errors ?? []).length) bad.push("complete offered or accepted after a merge with conflicts or errors");
      if (w.gate.status !== "OPEN") bad.push(`complete offered or accepted with the gate ${w.gate.status}`);
      const ran = new Set((w.merge.local_checks ?? []).filter(passed).map((c) => c.cmd));
      const owed = [...s.tasks.filter((t) => t.status === "done").flatMap((t) => (t.local_checks ?? []).map((c) => [t.id, c])), ...(s.run_checks ?? []).map((c) => ["run", c])];
      for (const [who, c] of owed) if (!ran.has(c.cmd)) bad.push(`complete offered or accepted, but \`${c.cmd}\` (held by ${who}) did not run and pass in the latest merge`);
      const mran = new Set((w.merge.merge_checks ?? []).filter(passed).map((c) => c.cmd));
      for (const c of s.merge_checks ?? []) if (!mran.has(c.cmd)) bad.push(`complete offered or accepted, but the merge check \`${c.cmd}\` did not run and pass in the latest merge`);
    }
  }
  return bad;
}
