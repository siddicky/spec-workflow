import GateProof.Model
/-!
The event model: what each accepted tool call does to the ledger (the recording functions of `gate-model.mjs` as the
tools of `review-tracker.mjs` call them). Preconditions that a tool enforces and the proof does not need are left out,
so the model accepts at least every sequence the tools accept.

Next to the state, `run` keeps a log: one entry per event that did something, holding the event itself, the finding it
landed on and its stamp in the ledger's one order. The log is what the theorem speaks about.
-/
namespace Gate

inductive Event
  | createRun (cfg : Config) (lanes : List (Nat × Bool)) (diff : Bool) (snapshot : Option Nat) -- carries the ledger so far
  | report (lane : Option Nat) (sev : Sev) (outside : Bool) (kinds : Kinds) (cycle : Int)      -- ledger_add
  | rereport (target : Nat) (lane : Nat) (sev : Sev) (outside : Bool) (kinds : Kinds)          -- ledger_add duplicate_of
  | merge (target into : Nat)                                                                  -- link_duplicate
  | adjudicate (target : Nat) (d : Disp) (cycleFixed : Option Int)
  | attest (target lane : Nat) (st : Stance) (snapshot : Option Nat)
  | acceptFix (target : Nat)
  | propose (target lane : Nat)
  | proposal (target lane : Nat)
  | nextCycle (snapshot : Option Nat) (diff : Bool)
  | newVariant (v : Nat) (snapshot : Option Nat)
  | gateSnapshot (snap : Nat) (redeclare : Bool)                                               -- gate_status snapshot
  | assign (lane : Nat)
  | returned (lane : Nat) (dead failed : Bool) (verdict : Option Verdict) (mustFix : Option Nat)
  | retire (lane : Nat)                                                                         -- abandon_lane, a lane sat out
  | addLane (lane : Nat) (voting : Bool)
  | fixLock (on : Bool)                                                                        -- open_wave_gate
  | settle                                                                                     -- record_wave_gate settleCapped
deriving Repr

structure Entry where
  seq : Int
  ev : Event
  on : Nat := 0
  target : Option Int := none   -- a returned review: the stamp of the revision it was pointed at
deriving Repr

structure Run where
  st : State
  log : List Entry

def empty : Run where
  log := []
  st := { cfg := {}, cycle := 1, variantRound := 0, variant := none, eventSeq := 0, findingSeq := 0, findings := []
          lanes := [], targets := [], cycleDiff := false, fixLock := false, snapshot := none, gatedSnapshot := none }

def upd (fs : List Finding) (id : Nat) (g : Finding → Finding) : List Finding :=
  fs.map fun f => if f.id == id then g f else f

def liveRoot (s : State) (id : Nat) : Option Finding := (lookup s.findings id).map (rootOf s.findings)

def setTarget (ts : List (Int × Int)) (c seq : Int) : List (Int × Int) := (c, seq) :: ts.filter (·.1 != c)

/-- `rebaseCarried`: cycles and stamps move below the new run's first, order kept. -/
def Report.carry (dc ds : Int) (r : Report) : Report := { r with cycle := r.cycle - dc, seq := r.seq - ds }

def Finding.carry (dc ds : Int) (f : Finding) : Finding :=
  { f with
    own := f.own.carry dc ds
    rereports := f.rereports.map (·.carry dc ds)
    adjudicatedSeq := f.adjudicatedSeq - ds
    mergedSeq := f.mergedSeq - ds
    fixLog := f.fixLog.map fun x => { seq := x.seq - ds, cycle := x.cycle.map (· - dc), recorded := x.recorded.map (· - dc) }
    atts := f.atts.map fun a => { a with cycle := a.cycle - dc, seq := a.seq - ds }
    proposedBy := if f.hasProposal then f.proposedBy else none }

def Entry.carry (ds : Int) (e : Entry) : Entry := { e with seq := e.seq - ds, target := e.target.map (· - ds) }

/-- Mark the standing attestation of `lane` in `cycle` as superseded (as `applyAttestation` does). -/
def supersede (lane : Nat) (cycle : Int) : List Att → List Att
  | [] => []
  | a :: rest => if a.lane == lane && a.cycle == cycle && !a.superseded then { a with superseded := true } :: rest else a :: supersede lane cycle rest

/-- CONFIRM/REFUTE attestations a merge copies onto the surviving finding. -/
def copyAtts (owner : Option Nat) (from_ : List Att) (onto : List Att) : List Att :=
  from_.foldl (fun acc a =>
    if a.superseded || !(a.stance == .confirm || a.stance == .refute) || owner == some a.lane ||
       acc.any (fun x => x.lane == a.lane && x.cycle == a.cycle && !x.superseded)
    then acc else acc ++ [a]) onto

def updLane (ls : List Lane) (n : Nat) (g : Lane → Lane) : List Lane := ls.map fun l => if l.name == n then g l else l

def resetLanes (ls : List Lane) : List Lane := ls.map fun l => { l with status := .unassigned, task := none }

def abandonedResult (c : Int) : Result :=
  { cycle := c, dead := true, abandoned := true, failed := false, verdict := none, mustFix := none, targetSeq := none }

def settleOne (s : State) (f : Finding) : Finding :=
  if s.findings.any (fun m => (rootOf s.findings m).id == f.id) then
    let d := view s f
    match d.capped with
    | none => f
    | some reason => if d.dismissed then f else
      let reps := (membersOf s f).flatMap (repsOf s)
      if (settlementsOf f (membersOf s f)).any (·.covers reps) then f
      else { f with settled := some { cycle := s.cycle, reason, keys := reps.map (fun x => reportKey x.r) } }
  else f

def step (r : Run) (ev : Event) : Run :=
  let s := r.st
  let n := s.eventSeq
  match ev with
  | .createRun cfg lanes diff snapshot =>
    { st := { cfg, cycle := 1, variantRound := 0, variant := none, eventSeq := 1, findingSeq := s.findingSeq
              findings := s.findings.map (·.carry (s.cycle + 1) (n + 1))
              lanes := lanes.map fun (name, voting) => { name, voting, status := .unassigned, task := none, results := [] }
              targets := [(1, 1)], cycleDiff := diff, fixLock := false, snapshot, gatedSnapshot := none }
      log := r.log.map (·.carry (n + 1)) ++ [{ seq := 1, ev }] }
  | .report lane sev outside kinds cycle =>
    let id := s.findingSeq + 1
    let f : Finding := { id, variant := s.variant, own := { lane, sev, outsideTag := outside, cycle, seq := n + 1, kinds }, rereports := [],
                         disposition := none, adjudicatedSeq := 0, fixLog := [], atts := [], mergedInto := none, mergedSeq := 0,
                         proposedBy := none, hasProposal := false, settled := none }
    { st := { s with eventSeq := n + 1, findingSeq := id, findings := s.findings ++ [f] }, log := r.log ++ [{ seq := n + 1, ev, on := id }] }
  | .rereport target lane sev outside kinds =>
    match liveRoot s target with
    | none => r
    | some f =>
      let rep : Report := { lane := some lane, sev, outsideTag := outside, cycle := s.cycle, seq := n + 1, kinds, variant := s.variant }
      { st := { s with eventSeq := n + 1, findings := upd s.findings f.id fun f => { f with rereports := f.rereports ++ [rep] } }
        log := r.log ++ [{ seq := n + 1, ev, on := f.id }] }
  | .merge target into =>
    match lookup s.findings target, liveRoot s into with
    | some f, some o =>
      if o.id == f.id || f.mergedInto.isSome then r else
      let fs := upd s.findings o.id fun o => { o with atts := copyAtts o.own.lane f.atts o.atts }
      { st := { s with eventSeq := n + 1, findings := upd fs f.id fun f => { f with mergedInto := some o.id, mergedSeq := n + 1 } }
        log := r.log ++ [{ seq := n + 1, ev, on := f.id }] }
    | _, _ => r
  | .adjudicate target d cycleFixed =>
    match liveRoot s target with
    | none => r
    | some f =>
      { st := { s with eventSeq := n + 2
                       findings := upd s.findings f.id fun f =>
                         { f with disposition := some d, adjudicatedSeq := n + 1, fixLog := f.fixLog ++ [{ seq := n + 2, cycle := cycleFixed, recorded := some s.cycle }] } }
        log := r.log ++ [{ seq := n + 2, ev, on := f.id }] }
  | .attest target lane st snapshot =>
    match liveRoot s target with
    | none => r
    | some f =>
      let a : Att := { lane, stance := st, seq := n + 1, cycle := s.cycle, snapshot := snapshot <|> gatedOf s, superseded := false }
      { st := { s with eventSeq := n + 1, findings := upd s.findings f.id fun f => { f with atts := supersede lane s.cycle f.atts ++ [a] } }
        log := r.log ++ [{ seq := n + 1, ev, on := f.id }] }
  | .acceptFix target =>
    match liveRoot s target with
    | none => r
    | some f =>
      let a : Att := { lane := 0, stance := .fixed, seq := n + 1, cycle := s.cycle, snapshot := gatedOf s, superseded := false }
      { st := { s with eventSeq := n + 1, findings := upd s.findings f.id fun f => { f with atts := f.atts ++ [a] } }
        log := r.log ++ [{ seq := n + 1, ev, on := f.id }] }
  | .propose target lane =>
    match liveRoot s target with
    | none => r
    | some f => { r with st := { s with findings := upd s.findings f.id fun f => { f with proposedBy := some lane, hasProposal := false } } }
  | .proposal target _ =>
    match liveRoot s target with
    | none => r
    | some f =>
      { st := { s with eventSeq := n + 1, findings := upd s.findings f.id fun f => { f with hasProposal := true } }
        log := r.log ++ [{ seq := n + 1, ev, on := f.id }] }
  | .nextCycle snapshot diff =>
    let k := if diff then n + 2 else n + 1   -- a diff-scoped cycle declares its target twice
    { st := { s with eventSeq := k, cycle := s.cycle + 1, variantRound := s.variantRound + 1, lanes := resetLanes s.lanes
                     targets := setTarget s.targets (s.cycle + 1) k, cycleDiff := diff, fixLock := false, snapshot, gatedSnapshot := none }
      log := r.log ++ [{ seq := k, ev }] }
  | .newVariant v snapshot =>
    match s.variant with
    | none =>
      { r with st := { s with variant := some v, variantRound := 1, snapshot := snapshot <|> s.snapshot
                              findings := s.findings.map fun f => if f.variant.isNone && f.own.cycle == s.cycle then { f with variant := some v } else f } }
    | some _ =>
      { st := { s with eventSeq := n + 1, cycle := s.cycle + 1, variant := some v, variantRound := 1, lanes := resetLanes s.lanes
                       targets := setTarget s.targets (s.cycle + 1) (n + 1), cycleDiff := false, fixLock := false, snapshot, gatedSnapshot := none }
        log := r.log ++ [{ seq := n + 1, ev }] }
  | .gateSnapshot snap redeclare =>
    if redeclare then
      { st := { s with eventSeq := n + 1, gatedSnapshot := some snap, snapshot := some snap, cycleDiff := true
                       targets := setTarget s.targets s.cycle (n + 1) }
        log := r.log ++ [{ seq := n + 1, ev }] }
    else { r with st := { s with gatedSnapshot := some snap } }
  | .assign lane =>
    let t := if s.cycleDiff then (targetOf s s.cycle).getD (n + 1) else n + 1
    { st := { s with eventSeq := n + 1
                     lanes := updLane s.lanes lane fun l =>
                       { l with status := .assigned, task := some t
                                results := if l.status == .assigned then l.results ++ [abandonedResult s.cycle] else l.results } }
      log := r.log ++ [{ seq := n + 1, ev }] }
  | .returned lane dead failed verdict mustFix =>
    match s.lanes.find? (·.name == lane) with
    | none => r
    | some l =>
      { st := { s with lanes := updLane s.lanes lane fun x =>
                         { x with status := if dead then .dead else if failed then .violated else .returned
                                  results := x.results ++ [{ cycle := s.cycle, dead, abandoned := false, failed := dead || failed, verdict, mustFix, targetSeq := l.task }] } }
        log := r.log ++ [{ seq := n, ev, target := l.task }] }
  | .retire lane =>
    { r with st := { s with lanes := updLane s.lanes lane fun l =>
        { l with status := .dead, task := none, results := l.results ++ [abandonedResult s.cycle] } } }
  | .addLane name voting => { r with st := { s with lanes := s.lanes ++ [{ name, voting, status := .unassigned, task := none, results := [] }] } }
  | .fixLock on => { r with st := { s with fixLock := on } }
  | .settle => { r with st := { s with findings := s.findings.map (settleOne s) } }

def run (es : List Event) : Run := es.foldl step empty

end Gate
