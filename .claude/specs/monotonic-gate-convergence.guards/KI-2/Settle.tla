\* bound: 05f1050566acf267f1ba986904c46835e3984836
---- MODULE Settle ----
EXTENDS Naturals, FiniteSets

CONSTANTS NF, MaxSeq, LaterOriginals

Findings == 1..NF

\* The ledger of a flagged run over review cycles 1 and 2. Every report is a MAJOR.
\* findings[f]: ex (recorded), cyc (cycle_added), cls of its original report ("hardening": a
\* test-hardening MAJOR; "production": an in-diff production MAJOR, not test-hardening, coverage or
\* outside-diff), into (merged_into: a finding, or 0 for none), st (its capped_settled settlement:
\* has, c = the cycle settled, keys = the report seqs recorded at settlement).
\* reports: every report of the ledger: seq (unique event order), on (the finding it sits on),
\* kind ("original" or "re-report"), cyc, cls. cycle: the current cycle; gated: its wave gate ran.
\* intoSettled, settledOut: history flags for the two link directions (see Link).
\* LaterOriginals: the settlement covers a report from a later cycle than the settlement only when
\* that report is cappable, whatever its kind (TRUE), or also when it is an original report (FALSE).
VARIABLES findings, reports, seq, cycle, gated, intoSettled, settledOut
vars == <<findings, reports, seq, cycle, gated, intoSettled, settledOut>>

NoSettle == [has |-> FALSE, c |-> 0, keys |-> {}]
Classes == {"hardening", "production"}

RECURSIVE RootOf(_, _)
RootOf(f, n) == IF n = 0 \/ findings[f].into = 0 THEN f ELSE RootOf(findings[f].into, n - 1)
Root(f) == RootOf(f, Cardinality(Findings))

Members(r) == {f \in Findings : findings[f].ex /\ Root(f) = r}
Reps(r) == {x \in reports : x.on \in Members(r)}
Roots == {f \in Findings : findings[f].ex /\ findings[f].into = 0}

\* The derived view of one defect (no dismissals: every report is live).
Cappable(x) == x.cls = "hardening" \/ (~LaterOriginals /\ x.kind = "original")
Covers(st, r) == st.has /\ \A x \in Reps(r) : IF x.cyc <= st.c THEN x.seq \in st.keys ELSE Cappable(x)
SettledCap(r) == \E m \in Members(r) : Covers(findings[m].st, r)
HardeningOnly(r) == \A x \in Reps(r) : x.cls = "hardening"
Capped(r) == HardeningOnly(r) \/ SettledCap(r)
MustFix(r) == Reps(r) # {} /\ ~Capped(r)
\* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:288 "const isCappableReport = (r) => r.test_hardening || r.severity === "MINOR" || r.severity === "NOTE";"
\* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:304 "return reports.every((r) => (r.cycle <= cycle ? keys.includes(reportKey(r)) : isCappableReport(r)));"
\* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:306 "const settlement = settlementsOf(root, members).find(covers) ?? null;"
\* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:344 "const severity = capped && severityUncapped === "MAJOR" ? "MINOR" : severityUncapped;"
\* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:370 "const mustFix = isMustFixSev(severity);"

\* No adjudication is modeled, so a must-fix defect is unadjudicated, and that holds the gate.
Gate == IF \E r \in Roots : MustFix(r) THEN "HELD" ELSE "OPEN"
\* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:572 "const unadjudicated = mustFix.filter((d) => d.disposition === null);"
\* mirrors: plugins/spec-workflow/review-tracker/server/review-tracker.mjs:834 "if (h.unadjudicated.length) {"
\* mirrors: plugins/spec-workflow/review-tracker/server/review-tracker.mjs:966 "out.gate = out.reasons.length === 0 ? "OPEN" : "HELD";"

Init == /\ findings = [f \in Findings |-> [ex |-> FALSE, cyc |-> 0, cls |-> "hardening", into |-> 0, st |-> NoSettle]]
        /\ reports = {}
        /\ seq = 0
        /\ cycle = 1
        /\ gated = FALSE
        /\ intoSettled = FALSE
        /\ settledOut = FALSE

\* ledger_add records a new finding in the current cycle: its original report.
NewFinding(f, k) ==
  /\ ~gated /\ ~findings[f].ex /\ seq < MaxSeq
  /\ \A x \in 1..(f - 1) : findings[x].ex
  /\ findings' = [findings EXCEPT ![f] = [ex |-> TRUE, cyc |-> cycle, cls |-> k, into |-> 0, st |-> NoSettle]]
  /\ reports' = reports \cup {[seq |-> seq + 1, on |-> f, kind |-> "original", cyc |-> cycle, cls |-> k]}
  /\ seq' = seq + 1
  /\ UNCHANGED <<cycle, gated, intoSettled, settledOut>>
  \* mirrors: plugins/spec-workflow/review-tracker/server/review-tracker.mjs:4283 "cycle_added: cycleAdded,"
  \* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:268 "push({ on: m.id, kind: "original", lane: m.lane ?? null, severity: m.severity, scope: m.scope ?? null, cycle: m.cycle_added, seq: num(m.seq), blind: true, ...kinds(m) });"

\* ledger_add as a duplicate of f: an independent re-report on the live root of f, in the current
\* cycle, before or after its wave gate.
ReReport(f, k) ==
  /\ findings[f].ex /\ seq < MaxSeq
  /\ reports' = reports \cup {[seq |-> seq + 1, on |-> Root(f), kind |-> "re-report", cyc |-> cycle, cls |-> k]}
  /\ seq' = seq + 1
  /\ UNCHANGED <<findings, cycle, gated, intoSettled, settledOut>>
  \* mirrors: plugins/spec-workflow/review-tracker/server/review-tracker.mjs:4237 "const orig = liveFinding(state, params.duplicate_of);"
  \* mirrors: plugins/spec-workflow/review-tracker/server/review-tracker.mjs:4247 "G.recordReport(state, orig, {"
  \* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:270 "if (!r.from_finding) push({ on: m.id, kind: "re-report", lane: r.lane ?? null, severity: r.severity, scope: r.scope ?? null, cycle: r.cycle, seq: num(r.seq), blind: r.blind !== false, ...kinds(r) });"

\* link_duplicate f into the live root of g, before or after the cycle's wave gate: f must be unmerged
\* and have no duplicates of its own.
Link(f, g) ==
  LET o == Root(g)
      laterProd(x, st) == findings[x].cls = "production" /\ st.has /\ findings[x].cyc > st.c
  IN /\ findings[f].ex /\ findings[g].ex
     /\ o # f /\ findings[f].into = 0
     /\ ~\E x \in Findings : findings[x].ex /\ findings[x].into = f
     /\ findings' = [findings EXCEPT ![f].into = o]
     /\ intoSettled' = (intoSettled \/ laterProd(f, findings[o].st))
     /\ settledOut' = (settledOut \/ laterProd(o, findings[f].st))
     /\ UNCHANGED <<reports, seq, cycle, gated>>
     \* mirrors: plugins/spec-workflow/review-tracker/server/review-tracker.mjs:5515 "if (f.merged_into) throw new ToolError(`${f.id} is already merged into ${f.merged_into}`);"
     \* mirrors: plugins/spec-workflow/review-tracker/server/gate-model.mjs:183 "f.merged_into = into.id;"

\* record_wave_gate settles every capped defect that no settlement covers: on its root, with the
\* keys of all its reports. The gate of a cycle can be recorded again.
WaveGate ==
  /\ gated' = TRUE
  /\ findings' = [f \in Findings |->
       IF f \in Roots /\ Reps(f) # {} /\ Capped(f) /\ ~SettledCap(f)
       THEN [findings[f] EXCEPT !.st = [has |-> TRUE, c |-> cycle, keys |-> {x.seq : x \in Reps(f)}]]
       ELSE findings[f]]
  /\ UNCHANGED <<reports, seq, cycle, intoSettled, settledOut>>
  \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:11418 "if (!d.capped_settled) d.root.capped_settled = { cycle: gs.cycle, reason: d.capped_reason, settled_at: H.nowIso(), wave: wave.n, settled_report_keys: d.reports.map(GM.reportKey) };"

NextCycle == /\ gated /\ cycle = 1 /\ cycle' = 2 /\ gated' = FALSE
             /\ UNCHANGED <<findings, reports, seq, intoSettled, settledOut>>
             \* mirrors: plugins/spec-workflow/review-tracker/server/review-tracker.mjs:1321 "state.cycle += 1;"

\* The run ends after cycle 2's gate. The stutter is gated on that terminal state.
Done == /\ gated /\ cycle = 2 /\ UNCHANGED vars

Next == \/ \E f \in Findings, k \in Classes : NewFinding(f, k) \/ ReReport(f, k)
        \/ \E f, g \in Findings : Link(f, g)
        \/ WaveGate
        \/ NextCycle
        \/ Done

Spec == Init /\ [][Next]_vars
====
