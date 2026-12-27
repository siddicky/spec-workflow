/-!
The plan-review gate, transcribed from `server/gate-model.mjs` (treeOf, answerOf, reportsOfMember, capOf, reviewsOf,
newIn, buildDefect, defectViews, gateHolds) and `computeGate` in `server/review-tracker.mjs`.

Names of lanes, snapshots, findings and variants are numbers here; lane 0 is the operator. Event stamps (`seq`) and
cycles are integers, because `create_run carry_from` moves the carried ones below zero.
-/
namespace Gate

inductive Sev | critical | major | minor | note
deriving DecidableEq, Repr

def Sev.rank : Sev → Nat
  | .critical => 3 | .major => 2 | .minor => 1 | .note => 0

def Sev.mustFix : Sev → Bool
  | .critical | .major => true
  | _ => false

inductive Disp | adopted | invalid | stale
deriving DecidableEq, Repr

def Disp.dismissal : Disp → Bool
  | .adopted => false
  | _ => true

inductive Stance | fixed | partly | notFixed | confirm | refute | cannotVerify
deriving DecidableEq, Repr

/-- `FIX_STANCES` -/
def Stance.aboutFix : Stance → Bool
  | .fixed | .partly | .notFixed => true
  | _ => false

inductive CapReason | fixLock | testHardening
deriving DecidableEq, Repr

/-- The tags of a report that only a `monotonic_gate` run reads. -/
structure Kinds where
  gateDefect : Bool := false
  coverage : Bool := false
  testHardening : Bool := false
  stakes : Bool := false
deriving DecidableEq, Repr

/-- One report as recorded: a finding's own, or an `independent_reports` entry without `from_finding`. -/
structure Report where
  lane : Option Nat
  sev : Sev
  outsideTag : Bool
  cycle : Int
  seq : Int
  kinds : Kinds
  variant : Option Nat := none   -- the variant a re-report was made on; none: its finding's
deriving Repr

structure FixEv where
  seq : Int
  cycle : Option Int               -- the caller's cycle_fixed
  recorded : Option Int := cycle   -- the cycle the event was put on record in
deriving Repr

structure Att where
  lane : Nat
  stance : Stance
  seq : Int
  cycle : Int
  snapshot : Option Nat
  superseded : Bool
deriving Repr

abbrev ReportKey := Int × Option Nat × Int × Sev

structure Settlement where
  cycle : Int
  reason : CapReason
  keys : List ReportKey
deriving Repr

structure Finding where
  id : Nat
  variant : Option Nat
  own : Report
  rereports : List Report
  disposition : Option Disp
  adjudicatedSeq : Int
  fixLog : List FixEv
  atts : List Att
  mergedInto : Option Nat
  mergedSeq : Int
  proposedBy : Option Nat
  hasProposal : Bool
  settled : Option Settlement
deriving Repr

def Finding.reports (f : Finding) : List Report := f.own :: f.rereports

inductive Verdict | ship | fixFirst
deriving DecidableEq, Repr

inductive LaneStatus | unassigned | assigned | returned | dead | violated
deriving DecidableEq, Repr

structure Result where
  cycle : Int
  dead : Bool
  abandoned : Bool
  failed : Bool
  verdict : Option Verdict
  mustFix : Option Nat
  targetSeq : Option Int
deriving Repr

structure Lane where
  name : Nat
  voting : Bool
  status : LaneStatus
  task : Option Int       -- stamp of the review target of the assignment in flight
  results : List Result
deriving Repr

structure Config where
  consensus : Bool := true
  advisory : Bool := false
  monotonic : Bool := false
  convergence : Bool := true
  diff : Bool := true
  variantScope : Bool := false
  cycleCap : Int := 3
deriving Repr

structure State where
  cfg : Config
  cycle : Int
  variantRound : Int
  variant : Option Nat
  eventSeq : Int
  findingSeq : Nat
  findings : List Finding
  lanes : List Lane
  targets : List (Int × Int)   -- cycle -> stamp of its latest declared review target
  cycleDiff : Bool             -- the current cycle reviews a plan diff
  fixLock : Bool               -- fix_lock_cycles[cycle]
  snapshot : Option Nat        -- snapshots[cycle]
  gatedSnapshot : Option Nat   -- gated_snapshots[cycle]
deriving Repr

/-! ### The merge tree -/

def lookup (fs : List Finding) (id : Nat) : Option Finding := fs.find? (·.id == id)

def ancestors (fs : List Finding) : Nat → List Nat → Finding → List Finding
  | 0, _, _ => []
  | fuel + 1, seen, x =>
    match x.mergedInto.bind (lookup fs) with
    | some p => if seen.contains p.id then [] else p :: ancestors fs fuel (p.id :: seen) p
    | none => []

/-- `[member, parent, ..., live root]` -/
def chainOf (fs : List Finding) (f : Finding) : List Finding := f :: ancestors fs fs.length [f.id] f

def rootOf (fs : List Finding) (f : Finding) : Finding := (chainOf fs f).getLast (by simp [chainOf])

/-! ### Reports and their answers -/

/-- `answerOf`: the latest adjudication that speaks for a report stamped `seq` on the head of the chain.
`joined` is the stamp from which the report belongs to the current link (`none` on the member itself). -/
def answerGo (seq : Int) (joined : Option Int) (best : Option (Disp × Int)) : List Finding → Option (Disp × Int)
  | [] => best
  | m :: rest =>
    let best' :=
      match m.disposition with
      | none => best
      | some d =>
        if m.adjudicatedSeq > seq && joined.all (· < m.adjudicatedSeq) && best.all (fun b => m.adjudicatedSeq ≥ b.2)
        then some (d, m.adjudicatedSeq) else best
    let joined' := match joined with | none => m.mergedSeq | some j => max j m.mergedSeq
    answerGo seq (some joined') best' rest

def answerOf (seq : Int) (chain : List Finding) : Option Disp := (answerGo seq none none chain).map (·.1)

structure Rep where
  on : Nat
  r : Report
  answer : Option Disp
  live : Bool
  carried : Bool
  outside : Bool
deriving Repr

def targetOf (s : State) (c : Int) : Option Int := (s.targets.find? (·.1 == c)).map (·.2)

def mkRep (s : State) (chain : List Finding) (on : Nat) (r : Report) : Rep :=
  let ans := answerOf r.seq chain
  let carried := !(decide (r.cycle ≥ 1))
  { on, r, answer := ans
    live := !(ans.any Disp.dismissal)
    carried
    outside := r.outsideTag && !carried && !((targetOf s r.cycle).any (fun t => r.seq < t)) }

def repsOf (s : State) (m : Finding) : List Rep := m.reports.map (mkRep s (chainOf s.findings m) m.id)

/-- `maxSev` -/
def maxSev (rs : List Rep) : Option Sev :=
  rs.foldl (fun best x => match best with
    | none => some x.r.sev
    | some b => if x.r.sev.rank > b.rank then some x.r.sev else some b) none

/-! ### Caps (`monotonic_gate` runs only) -/

def reportKey (r : Report) : ReportKey := (r.cycle, r.lane, r.seq, r.sev)

def cappable (r : Report) : Bool := r.kinds.testHardening || r.sev == .minor || r.sev == .note

def Settlement.covers (st : Settlement) (reps : List Rep) : Bool :=
  reps.all fun x => if x.r.cycle ≤ st.cycle then st.keys.contains (reportKey x.r) else cappable x.r

def settlementsOf (root : Finding) (members : List Finding) : List Settlement :=
  (root :: members.filter (·.id != root.id)).filterMap (·.settled)

/-- `capOf(...).reason` -/
def capReason (s : State) (root : Finding) (members : List Finding) (reps live : List Rep) : Option CapReason :=
  let gateDefect := live.any (·.r.kinds.gateDefect) || members.any (·.own.kinds.gateDefect)
  let stakes := live.any (·.r.kinds.stakes) || members.any (·.own.kinds.stakes)
  if !s.cfg.monotonic || live.isEmpty || gateDefect || stakes || reps.any (·.carried) || maxSev live == some .critical then none
  else if s.fixLock && maxSev live == some .major && reps.all (·.r.cycle == s.cycle) &&
      live.all (fun x => x.r.kinds.coverage || x.r.kinds.testHardening || x.outside) then some .fixLock
  else if live.all (·.r.kinds.testHardening) then some .testHardening
  else ((settlementsOf root members).find? (·.covers reps)).map (·.reason)

/-! ### Fixes, attestations, reviews -/

/-- The last element by stamp of a list (ties: the later one), as `sort(...).at(-1)`. -/
def latest {α : Type} (seq : α → Int) (xs : List α) : Option α :=
  xs.foldl (fun best x => match best with
    | none => some x
    | some b => if seq b ≤ seq x then some x else some b) none

def Finding.accepted (m : Finding) : Bool := !(m.disposition.any Disp.dismissal)

/-- Every returned review of a voting lane, as the stamp of the revision it was pointed at (`reviewsOf`). -/
def reviewTargets (s : State) : List Int :=
  (s.lanes.filter (·.voting)).flatMap fun l =>
    (l.results.filter (fun r => !(r.dead || r.abandoned || r.failed))).filterMap (·.targetSeq)

def newIn (live : List Rep) (firstFix : Option Int) (c : Int) : Bool :=
  (live.any (·.r.cycle == c) && live.all (fun x => decide (c ≤ x.r.cycle))) ||
  firstFix.any (fun f => live.any (fun x => x.r.cycle == c && decide (x.r.seq > f)))

/-! ### The view of one defect (`buildDefect`) -/

structure View where
  root : Finding
  liveVariants : List (Option Nat)
  severity : Option Sev
  severityUncapped : Option Sev
  capped : Option CapReason
  adopted : Bool
  dismissed : Bool
  fix : Option FixEv
  rereported : List Rep
  fixAttestation : Option Att
  resolved : Bool
  late : Bool
  confirmed : Bool
  newNow : Bool

def View.mustFix (d : View) : Bool := d.severity.any Sev.mustFix
def View.unadjudicated (d : View) : Bool := !d.adopted && !d.dismissed
def View.fixLanded (d : View) : Bool := d.fix.isSome && d.rereported.isEmpty

def membersOf (s : State) (root : Finding) : List Finding :=
  s.findings.filter fun m => (rootOf s.findings m).id == root.id

def authorsOf (members : List Finding) : List Nat := members.filterMap (·.proposedBy)

def fixEvents (members : List Finding) : List FixEv := (members.filter (·.accepted)).flatMap (·.fixLog)

/-- Attestations that may speak for a fix: of every accepted member, and of a dismissed root since its dismissal.
(Written over membership, as the code is: in a merge cycle, which no tool can build, a root need not be a member.) -/
def attEvents (root : Finding) (members : List Finding) : List Att :=
  (members.filter (·.accepted)).flatMap (·.atts) ++
    (if (members.filter (·.accepted)).any (·.id == root.id) || root.disposition.isNone then []
     else root.atts.filter (fun a => decide (a.seq > root.adjudicatedSeq)))

def view (s : State) (root : Finding) : View :=
  let members := membersOf s root
  let reps := members.flatMap (repsOf s)
  let live := reps.filter (·.live)
  let adopted := live.any (·.answer == some .adopted)
  let uncapped := maxSev live
  let capped := capReason s root members reps live
  let severity := if capped.isSome && uncapped == some .major then some .minor else uncapped
  let fixes := fixEvents members
  let fix := if adopted then (latest (·.seq) fixes).filter (·.cycle.isSome) else none
  let firstFix := ((fixes.filter (·.cycle.isSome)).map (·.seq)).min?
  let rereported := match fix with
    | some f => live.filter (fun x => decide (x.r.seq > f.seq))
    | none => []
  let att := match fix with
    | some f => latest (·.seq) ((attEvents root members).filter fun a =>
        a.stance.aboutFix && !a.superseded && !(authorsOf members).contains a.lane && decide (a.seq > f.seq))
    | none => none
  let resolved := adopted && fix.isSome && rereported.isEmpty && att.any (·.stance == .fixed)
  let scopeReps := if live.isEmpty then reps else live
  { root, liveVariants := members.flatMap fun m => ((repsOf s m).filter (·.live)).map (·.r.variant <|> m.variant)
    severity, severityUncapped := uncapped, capped, adopted, dismissed := live.isEmpty, fix, rereported
    fixAttestation := att, resolved
    late := s.cfg.diff && severity == some .major && resolved && scopeReps.all (·.outside)
    confirmed := fix.any (fun f => (reviewTargets s).any (fun t => decide (t > f.seq)))
    newNow := newIn live firstFix s.cycle }

def views (s : State) : List View :=
  (s.findings.filter fun r => s.findings.any fun m => (rootOf s.findings m).id == r.id).map (view s)

/-! ### The gate -/

def inScope (s : State) (d : View) : Bool := !s.cfg.variantScope || d.root.variant == s.variant || d.liveVariants.contains s.variant

def gatedOf (s : State) : Option Nat := s.gatedSnapshot <|> s.snapshot

def counter (s : State) : Int := if s.cfg.variantScope && s.variant.isSome then s.variantRound else s.cycle

/-- The last cycle the cap allows of a diff-scoped review: no further blind review can run. -/
def endsOpen (s : State) : Bool :=
  s.cfg.diff && s.cfg.convergence && decide (s.cycle ≥ 2) && decide (counter s ≥ s.cfg.cycleCap)

def releasable (s : State) (d : View) : Bool := endsOpen s && d.newNow && d.resolved

def staleCritical (s : State) (d : View) : Bool :=
  d.resolved && d.severity == some .critical && (gatedOf s).isSome &&
    d.fix.any (·.recorded == some s.cycle) && !(d.fixAttestation.any (·.snapshot == gatedOf s))

/-- An ADOPTED must-fix that is not verified fixed (not_fixed, not_attested, fix_rejected, stale_critical). -/
def unresolved (s : State) (d : View) : Bool := !d.resolved || staleCritical s d

def holding (s : State) (d : View) : Bool := d.newNow && !d.late && !releasable s d

def uncovered (s : State) (d : View) : Bool := !d.late && d.fixLanded && !d.confirmed && !releasable s d

def latestResult (s : State) (l : Lane) : Option Result := (l.results.filter (·.cycle == s.cycle)).getLast?

inductive Vote | pending | dead | ship | other
deriving DecidableEq, Repr

def vote (s : State) (l : Lane) : Vote :=
  match l.status with
  | .assigned | .unassigned | .violated => .pending
  | .dead => .dead
  | .returned =>
    match latestResult s l with
    | none => .dead
    | some r => if r.dead then .dead else
      match r.verdict with
      | some .ship => .ship
      | some .fixFirst => if r.mustFix == some 0 then .ship else .other
      | none => .other

inductive Hold | pending | noLane | shipRule | unadjudicated | unresolved | holding | uncovered | extra
deriving DecidableEq, Repr

def ifs (b : Bool) (h : Hold) : List Hold := if b then [h] else []

/-- The finding-level reasons of `computeGate`. -/
def findingHolds (s : State) : List Hold :=
  let must := ((views s).filter (inScope s)).filter (·.mustFix)
  let adopted := must.filter (·.adopted)
  ifs (must.any (·.unadjudicated)) .unadjudicated ++
  (if s.cfg.consensus && !s.cfg.advisory then
    ifs (s.cfg.convergence && adopted.any (holding s)) .holding ++
    ifs (s.cfg.convergence && adopted.any (fun d => uncovered s d && !holding s d)) .uncovered ++
    ifs (adopted.any (unresolved s)) .unresolved
  else [])

/-- The lane-level reasons of `computeGate`. -/
def laneHolds (s : State) : List Hold :=
  let votes := (s.lanes.filter (·.voting)).map (vote s)
  let ship := (votes.filter (· == .ship)).length
  let d := ship + (votes.filter (· == .other)).length
  if votes.contains .pending then [.pending]
  else if d == 0 then [.noLane]
  else ifs (!s.cfg.consensus && !decide (ship * 3 ≥ 2 * d)) .shipRule

/-- Every reason of `computeGate`. `extra` stands for the reasons this model leaves out (reviews awaiting
reconciliation, combo attack lanes, runtime evidence): they can only hold the gate, never open it. -/
def holds (s : State) (extra : Bool) : List Hold := laneHolds s ++ findingHolds s ++ ifs extra .extra

/-- `computeGate(state).gate === "OPEN"` -/
def gateOpen (s : State) (extra : Bool := false) : Bool := !s.cfg.advisory && (holds s extra).isEmpty

end Gate
