import GateProof.Theorem
/-! Concrete sequences, checked by the kernel: the theorem is not vacuous, and what it leaves out is visible. -/
namespace Gate

def lanes : List (Nat × Bool) := [(1, true), (2, true)]
def review (l : Nat) : List Event := [.assign l, .returned l false false (some .ship) (some 0)]
def start (cfg : Config) : List Event := [.createRun cfg lanes false (some 1)] ++ review 1 ++ review 2
def full : Config := { diff := false }

/-- report, adopt with a fix, attest: held, because no lane has reviewed the fix. -/
def fixed : List Event := start full ++ [.report (some 1) .critical false {} 1, .adjudicate 1 .adopted (some 1), .attest 1 2 .fixed (some 2)]

example : gateOpen (run (start full)).st = true := by decide
example : gateOpen (run (start full ++ [.report (some 1) .critical false {} 1])).st = false := by decide
example : gateOpen (run fixed).st = false := by decide
/-- One more blind cycle confirms it: the gate opens on a CRITICAL that was fixed, attested and reviewed. -/
example : gateOpen (run (fixed ++ [.nextCycle (some 2) false] ++ review 1 ++ review 2)).st = true := by decide
/-- Reported again after that: held again. -/
example : gateOpen (run (fixed ++ [.nextCycle (some 2) false] ++ review 1 ++ review 2 ++ [.rereport 1 2 .critical false {}])).st = false := by decide

/-- Campaign mode (`cycle_scope=variant`). Finding 1 was reported and dismissed under variant 1. Variant 2 is under
review, a lane reports the same defect as CRITICAL in it, nobody answers: the gate of variant 2 is held, though the
re-report sits on a root that belongs to variant 1. Before the re-report the older finding does not hold it. -/
def campaign : List Event :=
  [.createRun { diff := false, variantScope := true } lanes false none, .newVariant 1 none] ++ review 1 ++ review 2 ++
  [.report (some 1) .critical false {} 1, .adjudicate 1 .invalid none, .newVariant 2 none] ++ review 1 ++ review 2
example : gateOpen (run campaign).st = true := by decide
example : gateOpen (run (campaign ++ [.rereport 1 2 .critical false {}])).st = false := by decide
/-- The same report as a finding of its own holds the gate, as it should. -/
example : gateOpen (run (campaign ++ [.report (some 2) .critical false {} 2])).st = false := by decide

/-- A CRITICAL fixed in cycle 2 and attested on revision 2, while revision 3 is gated: held whatever cycle the caller says
the fix landed in, open once it is attested on revision 3. -/
def late (cycleFixed : Int) : List Event := start full ++ [.report (some 1) .critical false {} 1, .nextCycle (some 2) false,
  .adjudicate 1 .adopted (some cycleFixed), .attest 1 2 .fixed (some 2)] ++ review 1 ++ review 2 ++ [.gateSnapshot 3 false]
example : gateOpen (run (late 2)).st = false := by decide
example : gateOpen (run (late 1)).st = false := by decide
example : gateOpen (run (late 1 ++ [.attest 1 2 .fixed (some 3)])).st = true := by decide

end Gate
