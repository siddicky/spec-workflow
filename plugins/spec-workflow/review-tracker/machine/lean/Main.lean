import Lean.Data.Json
import GateProof.Events
/-! JSON lines in, JSON lines out: the functions the theorems are about, for comparison with the JavaScript.
`{"state": {...}}` evaluates the gate on that state. `{"events": [...]}` runs the event model and answers after each event. -/
open Lean Gate

abbrev E := Except String

def opt {α} (f : Json → E α) (j : Json) (k : String) : E (Option α) :=
  match j.getObjVal? k with
  | .error _ | .ok .null => pure none
  | .ok v => some <$> f v
def int (j : Json) (k : String) : E Int := do (← j.getObjVal? k).getInt?
def nat (j : Json) (k : String) : E Nat := do (← j.getObjVal? k).getNat?
def flag (j : Json) (k : String) : Bool := match j.getObjVal? k with | .ok (.bool b) => b | _ => false
def arr {α} (f : Json → E α) (j : Json) (k : String) : E (List α) := do
  match j.getObjVal? k with
  | .error _ => pure []
  | .ok v => (← v.getArr?).toList.mapM f
def str (j : Json) (k : String) : E String := do (← j.getObjVal? k).getStr?

def sevOf : String → E Sev
  | "CRITICAL" => pure .critical | "MAJOR" => pure .major | "MINOR" => pure .minor | "NOTE" => pure .note | s => throw s!"severity {s}"
def dispOf : String → E Disp
  | "ADOPTED" => pure .adopted | "ADJUDICATED-INVALID" => pure .invalid | "STALE" => pure .stale | s => throw s!"disposition {s}"
def stanceOf : String → E Stance
  | "FIXED" => pure .fixed | "PARTIAL" => pure .partly | "NOT-FIXED" => pure .notFixed | "CONFIRM" => pure .confirm
  | "REFUTE" => pure .refute | "CANNOT-VERIFY" => pure .cannotVerify | s => throw s!"stance {s}"
def verdictOf : String → E Verdict
  | "SHIP" => pure .ship | "FIX-FIRST" => pure .fixFirst | s => throw s!"verdict {s}"
def statusOf : String → E LaneStatus
  | "unassigned" => pure .unassigned | "assigned" => pure .assigned | "returned" => pure .returned | "dead" => pure .dead
  | "violated" => pure .violated | s => throw s!"status {s}"
def reasonOf : String → E CapReason
  | "fix_lock" => pure .fixLock | "test_hardening" => pure .testHardening | s => throw s!"reason {s}"

def kindsOf (j : Json) : Kinds :=
  { gateDefect := flag j "gate_defect", coverage := flag j "coverage", testHardening := flag j "test_hardening", stakes := flag j "stakes" }
def reportOf (j : Json) : E Report := do
  pure { lane := ← opt Json.getNat? j "lane", sev := ← sevOf (← str j "severity"), outsideTag := flag j "outside"
         cycle := ← int j "cycle", seq := ← int j "seq", kinds := kindsOf j, variant := ← opt Json.getNat? j "variant" }
def attOf (j : Json) : E Att := do
  pure { lane := ← nat j "lane", stance := ← stanceOf (← str j "stance"), seq := ← int j "seq", cycle := ← int j "cycle"
         snapshot := ← opt Json.getNat? j "snapshot", superseded := flag j "superseded" }
def fixOf (j : Json) : E FixEv := do pure { seq := ← int j "seq", cycle := ← opt Json.getInt? j "cycle", recorded := ← opt Json.getInt? j "recorded" }
def keyOf (j : Json) : E ReportKey := do
  pure (← int j "cycle", ← opt Json.getNat? j "lane", ← int j "seq", ← sevOf (← str j "severity"))
def settledOf (j : Json) : E Settlement := do
  pure { cycle := ← int j "cycle", reason := ← reasonOf (← str j "reason"), keys := ← arr keyOf j "keys" }
def findingOf (j : Json) : E Finding := do
  pure { id := ← nat j "id", variant := ← opt Json.getNat? j "variant", own := ← reportOf (← j.getObjVal? "own")
         rereports := ← arr reportOf j "rereports", disposition := ← opt (·.getStr? >>= dispOf) j "disposition"
         adjudicatedSeq := (← opt Json.getInt? j "adjudicated_seq").getD 0, fixLog := ← arr fixOf j "fix_log", atts := ← arr attOf j "atts"
         mergedInto := ← opt Json.getNat? j "merged_into", mergedSeq := (← opt Json.getInt? j "merged_seq").getD 0
         proposedBy := ← opt Json.getNat? j "proposed_by", hasProposal := flag j "has_proposal", settled := ← opt settledOf j "settled" }
def resultOf (j : Json) : E Result := do
  pure { cycle := ← int j "cycle", dead := flag j "dead", abandoned := flag j "abandoned", failed := flag j "failed"
         verdict := ← opt (·.getStr? >>= verdictOf) j "verdict", mustFix := ← opt Json.getNat? j "must_fix", targetSeq := ← opt Json.getInt? j "target_seq" }
def laneOf (j : Json) : E Lane := do
  pure { name := ← nat j "name", voting := flag j "voting", status := ← statusOf (← str j "status"), task := ← opt Json.getInt? j "task", results := ← arr resultOf j "results" }
def cfgOf (j : Json) : E Config := do
  pure { consensus := flag j "consensus", advisory := flag j "advisory", monotonic := flag j "monotonic", convergence := flag j "convergence"
         diff := flag j "diff", variantScope := flag j "variant_scope", cycleCap := ← int j "cycle_cap" }
def pairOf (j : Json) : E (Int × Int) := do pure (← int j "cycle", ← int j "seq")
def stateOf (j : Json) : E State := do
  pure { cfg := ← cfgOf (← j.getObjVal? "cfg"), cycle := ← int j "cycle", variantRound := ← int j "variant_round", variant := ← opt Json.getNat? j "variant"
         eventSeq := ← int j "event_seq", findingSeq := ← nat j "finding_seq", findings := ← arr findingOf j "findings", lanes := ← arr laneOf j "lanes"
         targets := ← arr pairOf j "targets", cycleDiff := flag j "cycle_diff", fixLock := flag j "fix_lock"
         snapshot := ← opt Json.getNat? j "snapshot", gatedSnapshot := ← opt Json.getNat? j "gated_snapshot" }

def eventOf (j : Json) : E Event := do
  let lane := nat j "lane"
  let target := nat j "target"
  let snapshot := opt Json.getNat? j "snapshot"
  match ← str j "ev" with
  | "create" => pure (.createRun (← cfgOf (← j.getObjVal? "cfg")) (← arr (fun l => do pure (← nat l "name", flag l "voting")) j "lanes") (flag j "diff") (← snapshot))
  | "report" => pure (.report (← opt Json.getNat? j "lane") (← sevOf (← str j "severity")) (flag j "outside") (kindsOf j) (← int j "cycle"))
  | "rereport" => pure (.rereport (← target) (← lane) (← sevOf (← str j "severity")) (flag j "outside") (kindsOf j))
  | "merge" => pure (.merge (← target) (← nat j "into"))
  | "adjudicate" => pure (.adjudicate (← target) (← dispOf (← str j "disposition")) (← opt Json.getInt? j "cycle_fixed"))
  | "attest" => pure (.attest (← target) (← lane) (← stanceOf (← str j "stance")) (← snapshot))
  | "accept_fix" => pure (.acceptFix (← target))
  | "propose" => pure (.propose (← target) (← lane))
  | "proposal" => pure (.proposal (← target) (← lane))
  | "next_cycle" => pure (.nextCycle (← snapshot) (flag j "diff"))
  | "new_variant" => pure (.newVariant (← nat j "variant") (← snapshot))
  | "gate_snapshot" => pure (.gateSnapshot (← nat j "snapshot") (flag j "redeclare"))
  | "assign" => pure (.assign (← lane))
  | "returned" => pure (.returned (← lane) (flag j "dead") (flag j "failed") (← opt (·.getStr? >>= verdictOf) j "verdict") (← opt Json.getNat? j "must_fix"))
  | "retire" => pure (.retire (← lane))
  | "add_lane" => pure (.addLane (← lane) (flag j "voting"))
  | "fix_lock" => pure (.fixLock (flag j "on"))
  | "settle" => pure .settle
  | e => throw s!"event {e}"

def sevJ : Sev → Json | .critical => "CRITICAL" | .major => "MAJOR" | .minor => "MINOR" | .note => "NOTE"
def optJ {α} (f : α → Json) : Option α → Json | none => .null | some x => f x
def intJ (i : Int) : Json := toJson i
def natJ (i : Nat) : Json := toJson i
def holdJ : Hold → Json
  | .pending => "pending" | .noLane => "no_lane" | .shipRule => "ship_rule" | .unadjudicated => "unadjudicated"
  | .unresolved => "unresolved" | .holding => "holding" | .uncovered => "uncovered" | .extra => "extra"
def viewJ (d : View) : Json := .mkObj [
  ("id", natJ d.root.id), ("severity", optJ sevJ d.severity), ("uncapped", optJ sevJ d.severityUncapped),
  ("capped", optJ (fun | .fixLock => "fix_lock" | .testHardening => "test_hardening") d.capped),
  ("state", if d.adopted then "adopted" else if d.dismissed then "dismissed" else "open"),
  ("fix", optJ (intJ ·.seq) d.fix), ("rereported", .arr (d.rereported.map (intJ ·.r.seq)).toArray), ("att", optJ (intJ ·.seq) d.fixAttestation),
  ("resolved", d.resolved), ("late", d.late), ("confirmed", d.confirmed), ("new", d.newNow)]
def outJ (s : State) : Json := .mkObj [
  ("open", gateOpen s), ("holds", if s.cfg.advisory then .null else .arr ((holds s false).map holdJ).toArray),
  ("event_seq", intJ s.eventSeq), ("views", .arr ((views s).map viewJ).toArray)]

def answer (line : String) : E Json := do
  let j ← Json.parse line
  match j.getObjVal? "state" with
  | .ok s => outJ <$> stateOf s
  | .error _ =>
    let evs ← arr eventOf j "events"
    let (_, outs) := evs.foldl (fun (r, outs) ev => let r := step r ev; (r, outs.push (outJ r.st))) (Gate.empty, #[])
    pure (.arr outs)

partial def loop (i o : IO.FS.Stream) : IO Unit := do
  let line ← i.getLine
  if line.trim.isEmpty then return
  match answer line with
  | .ok j => o.putStrLn j.compress
  | .error e => throw (IO.userError e)
  loop i o

def main : IO Unit := do loop (← IO.getStdin) (← IO.getStdout)
