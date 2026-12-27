import GateProof.Events
/-! The invariant that ties every record of the ledger to the event that made it, and the theorems. -/
namespace Gate

/-! ### What an entry of the log says -/

def Entry.reports (e : Entry) (sev : Sev) : Prop :=
  (∃ lane out k c, e.ev = .report lane sev out k c) ∨ (∃ t lane out k, e.ev = .rereport t lane sev out k)

def Entry.adjudicates (e : Entry) (d : Disp) (fix : Option Int) : Prop := ∃ t, e.ev = .adjudicate t d fix

/-- `adjudicate ADOPTED cycle_fixed=c`: the event that lands a fix. -/
def Entry.landsFix (e : Entry) : Prop := ∃ c, e.adjudicates .adopted (some c)

def Entry.dismisses (e : Entry) : Prop := ∃ d c, d.dismissal = true ∧ e.adjudicates d c

/-- An attestation; the operator's `accept_fix` is a FIXED of lane 0. -/
def Entry.attests (e : Entry) (lane : Nat) (st : Stance) : Prop :=
  (∃ t sn, e.ev = .attest t lane st sn) ∨ ((∃ t, e.ev = .acceptFix t) ∧ lane = 0 ∧ st = .fixed)

/-- An event that fixes what a review is pointed at. -/
def Entry.declares (e : Entry) : Prop :=
  (∃ c l d s, e.ev = .createRun c l d s) ∨ (∃ s d, e.ev = .nextCycle s d) ∨ (∃ v s, e.ev = .newVariant v s) ∨
  (∃ s, e.ev = .gateSnapshot s true) ∨ (∃ l, e.ev = .assign l)

/-- A review of `lane` that came back alive and in contract, pointed at the revision declared at stamp `t`. -/
def Entry.returnsReview (e : Entry) (lane : Nat) (t : Int) : Prop :=
  (∃ v m, e.ev = .returned lane false false v m) ∧ e.target = some t

def Entry.merges (e : Entry) : Prop := ∃ t i, e.ev = .merge t i

def Entry.isReturn (e : Entry) : Prop := ∃ l d f v m, e.ev = .returned l d f v m

/-! ### The invariant -/

structure FOK (log : List Entry) (f : Finding) : Prop where
  adj : ∀ d, f.disposition = some d → ∃ e ∈ log, e.on = f.id ∧ e.seq = f.adjudicatedSeq + 1 ∧ ∃ c, e.adjudicates d c
  fixNone : f.disposition = none → f.fixLog = []
  fixLast : f.disposition ≠ none → ∃ y ∈ f.fixLog, y.seq = f.adjudicatedSeq + 1
  fix : ∀ x ∈ f.fixLog, x.seq ≤ f.adjudicatedSeq + 1 ∧ ∃ e ∈ log, e.on = f.id ∧ e.seq = x.seq ∧
    ∃ d c, e.adjudicates d c ∧ (x.cycle.isSome → c.isSome) ∧ (x.seq = f.adjudicatedSeq + 1 → f.disposition = some d)
  att : ∀ a ∈ f.atts, a.stance.aboutFix = true → ∃ e ∈ log, e.on = f.id ∧ e.seq = a.seq ∧ e.attests a.lane a.stance
  mrg : ∀ p, f.mergedInto = some p → ∃ e ∈ log, e.on = f.id ∧ e.seq = f.mergedSeq ∧ e.merges

def Decl (log : List Entry) (t : Int) : Prop := ∃ e ∈ log, e.declares ∧ e.seq = t

def Ord (a b : Entry) : Prop := a.seq ≤ b.seq ∧ (a.seq = b.seq → b.isReturn)

structure Inv (r : Run) : Prop where
  ord : r.log.Pairwise Ord
  bound : ∀ e ∈ r.log, e.seq ≤ r.st.eventSeq
  fok : ∀ f ∈ r.st.findings, FOK r.log f
  rep : ∀ e ∈ r.log, ∀ sev, e.reports sev → ∃ f ∈ r.st.findings, f.id = e.on ∧ ∃ x ∈ f.reports, x.seq = e.seq ∧ x.sev = sev
  tgt : ∀ p ∈ r.st.targets, Decl r.log p.2
  task : ∀ l ∈ r.st.lanes, ∀ t, l.task = some t → Decl r.log t
  res : ∀ l ∈ r.st.lanes, ∀ x ∈ l.results, (x.dead || x.abandoned || x.failed) = false → ∀ t, x.targetSeq = some t →
    Decl r.log t ∧ ∃ e ∈ r.log, e.returnsReview l.name t ∧ t ≤ e.seq

/-! ### Small lemmas -/

theorem FOK.mono {log log' : List Entry} {f : Finding} (h : FOK log f) (sub : ∀ e ∈ log, e ∈ log') : FOK log' f where
  adj d hd := let ⟨e, he, r⟩ := h.adj d hd; ⟨e, sub e he, r⟩
  fixNone := h.fixNone
  fixLast := h.fixLast
  fix x hx := let ⟨a, e, he, r⟩ := h.fix x hx; ⟨a, e, sub e he, r⟩
  att a ha hs := let ⟨e, he, r⟩ := h.att a ha hs; ⟨e, sub e he, r⟩
  mrg p hp := let ⟨e, he, r⟩ := h.mrg p hp; ⟨e, sub e he, r⟩

theorem Decl.mono {log log' : List Entry} {t : Int} (h : Decl log t) (sub : ∀ e ∈ log, e ∈ log') : Decl log' t :=
  let ⟨e, he, r⟩ := h; ⟨e, sub e he, r⟩

theorem sub_app (log : List Entry) (e : Entry) : ∀ x ∈ log, x ∈ log ++ [e] := fun _ h => List.mem_append_left _ h

theorem mem_upd {fs : List Finding} {id : Nat} {g : Finding → Finding} {f' : Finding} (h : f' ∈ upd fs id g) :
    ∃ f ∈ fs, (f.id = id ∧ f' = g f) ∨ f' = f := by
  simp only [upd, List.mem_map] at h
  obtain ⟨f, hf, he⟩ := h
  by_cases c : f.id = id
  · exact ⟨f, hf, .inl ⟨c, by simpa [c] using he.symm⟩⟩
  · exact ⟨f, hf, .inr (by simpa [c] using he.symm)⟩

/-- A change of the findings that keeps ids and loses no report. -/
def Keeps (g : Finding → Finding) : Prop := ∀ f, (g f).id = f.id ∧ ∀ x ∈ f.reports, x ∈ (g f).reports

theorem keeps_ite {g : Finding → Finding} (hg : Keeps g) (id : Nat) : Keeps fun f => if f.id == id then g f else f := by
  intro f
  by_cases c : (f.id == id) = true
  · simpa [c] using hg f
  · simp [c]

/-- `rep` survives a report-keeping change of the findings plus one entry that is no report. -/
theorem rep_keep {fs : List Finding} {log : List Entry} {g : Finding → Finding} (hg : Keeps g)
    (h : ∀ e ∈ log, ∀ sev, e.reports sev → ∃ f ∈ fs, f.id = e.on ∧ ∃ x ∈ f.reports, x.seq = e.seq ∧ x.sev = sev) :
    ∀ e ∈ log, ∀ sev, e.reports sev → ∃ f ∈ fs.map g, f.id = e.on ∧ ∃ x ∈ f.reports, x.seq = e.seq ∧ x.sev = sev := by
  intro e he sev hs
  obtain ⟨f, hf, hid, x, hx, hr⟩ := h e he sev hs
  exact ⟨g f, List.mem_map_of_mem hf, (hg f).1.trans hid, x, (hg f).2 x hx, hr⟩

theorem rep_app {fs : List Finding} {log : List Entry} {n : Entry} (hn : ∀ sev, ¬ n.reports sev)
    (h : ∀ e ∈ log, ∀ sev, e.reports sev → ∃ f ∈ fs, f.id = e.on ∧ ∃ x ∈ f.reports, x.seq = e.seq ∧ x.sev = sev) :
    ∀ e ∈ log ++ [n], ∀ sev, e.reports sev → ∃ f ∈ fs, f.id = e.on ∧ ∃ x ∈ f.reports, x.seq = e.seq ∧ x.sev = sev := by
  intro e he sev hs
  rcases List.mem_append.1 he with he | he
  · exact h e he sev hs
  · simp only [List.mem_singleton] at he; subst he; exact absurd hs (hn sev)

theorem ord_app {log : List Entry} {n : Entry} {k : Int} (h : log.Pairwise Ord) (hb : ∀ e ∈ log, e.seq ≤ k)
    (hn : k < n.seq ∨ (k ≤ n.seq ∧ n.isReturn)) : (log ++ [n]).Pairwise Ord := by
  rw [List.pairwise_append]
  refine ⟨h, List.pairwise_singleton _ _, ?_⟩
  intro a ha b hb'
  simp only [List.mem_singleton] at hb'; subst hb'
  have := hb a ha
  rcases hn with hn | ⟨hn, hr⟩
  · exact ⟨by omega, fun h => by omega⟩
  · exact ⟨by omega, fun _ => hr⟩

theorem bound_app {log : List Entry} {n : Entry} {k k' : Int} (hb : ∀ e ∈ log, e.seq ≤ k) (hk : k ≤ k') (hn : n.seq ≤ k') :
    ∀ e ∈ log ++ [n], e.seq ≤ k' := by
  intro e he
  rcases List.mem_append.1 he with he | he
  · have := hb e he; omega
  · simp only [List.mem_singleton] at he; subst he; exact hn

theorem ancestors_mem {fs : List Finding} : ∀ fuel seen x, ∀ y ∈ ancestors fs fuel seen x, y ∈ fs := by
  intro fuel
  induction fuel with
  | zero => intro seen x y hy; simp [ancestors] at hy
  | succ n ih =>
    intro seen x y hy
    simp only [ancestors] at hy
    split at hy
    · rename_i p hp
      split at hy
      · simp at hy
      · rcases List.mem_cons.1 hy with rfl | hy
        · obtain ⟨i, _, hi⟩ := Option.bind_eq_some_iff.1 hp
          exact List.mem_of_find?_eq_some hi
        · exact ih _ _ y hy
    · simp at hy

theorem chain_mem {fs : List Finding} {f : Finding} (hf : f ∈ fs) : ∀ y ∈ chainOf fs f, y ∈ fs := by
  intro y hy
  rcases List.mem_cons.1 hy with rfl | hy
  · exact hf
  · exact ancestors_mem _ _ _ y hy

theorem root_mem {fs : List Finding} {f : Finding} (hf : f ∈ fs) : rootOf fs f ∈ fs :=
  chain_mem hf _ (List.getLast_mem _)

theorem liveRoot_mem {s : State} {id : Nat} {f : Finding} (h : liveRoot s id = some f) : f ∈ s.findings := by
  simp only [liveRoot, Option.map_eq_some_iff] at h
  obtain ⟨g, hg, rfl⟩ := h
  exact root_mem (List.mem_of_find?_eq_some hg)

theorem mem_supersede {lane : Nat} {c : Int} {xs : List Att} {a : Att} (h : a ∈ supersede lane c xs) :
    ∃ b ∈ xs, b.lane = a.lane ∧ b.stance = a.stance ∧ b.seq = a.seq := by
  induction xs with
  | nil => simp [supersede] at h
  | cons x xs ih =>
    simp only [supersede] at h
    split at h
    · rcases List.mem_cons.1 h with rfl | h
      · exact ⟨x, by simp, rfl, rfl, rfl⟩
      · exact ⟨a, by simp [h], rfl, rfl, rfl⟩
    · rcases List.mem_cons.1 h with rfl | h
      · exact ⟨a, by simp, rfl, rfl, rfl⟩
      · obtain ⟨b, hb, r⟩ := ih h; exact ⟨b, by simp [hb], r⟩

theorem mem_copyAtts {o : Option Nat} {xs onto : List Att} {a : Att} (h : a ∈ copyAtts o xs onto) :
    a ∈ onto ∨ a.stance.aboutFix = false := by
  unfold copyAtts at h
  induction xs generalizing onto with
  | nil => exact .inl h
  | cons x xs ih =>
    simp only [List.foldl_cons] at h
    split at h
    · exact ih h
    · rename_i hc
      rcases ih h with h | h
      · rcases List.mem_append.1 h with h | h
        · exact .inl h
        · simp only [List.mem_singleton] at h; subst h
          right
          simp only [Bool.or_eq_true, not_or, Bool.not_eq_true] at hc
          have := hc.1.1.2
          revert this; cases a.stance <;> simp [Stance.aboutFix]
      · exact .inr h

/-! ### Carrying a ledger into a new run -/

theorem FOK.carry {log : List Entry} {f : Finding} (h : FOK log f) (dc ds : Int) : FOK (log.map (·.carry ds)) (f.carry dc ds) where
  adj d hd := by
    obtain ⟨e, he, h1, h2, h3⟩ := h.adj d hd
    exact ⟨e.carry ds, List.mem_map_of_mem he, h1, by simp only [Entry.carry, Finding.carry]; omega, h3⟩
  fixNone hd := by simp [Finding.carry, h.fixNone hd]
  fixLast hd := by
    obtain ⟨y, hy, he⟩ := h.fixLast hd
    exact ⟨_, List.mem_map_of_mem hy, by simp only [Finding.carry]; omega⟩
  fix x hx := by
    obtain ⟨y, hy, rfl⟩ := List.mem_map.1 hx
    obtain ⟨h0, e, he, h1, h2, d, c, h3, h4, h5⟩ := h.fix y hy
    refine ⟨by simp only [Finding.carry]; omega, e.carry ds, List.mem_map_of_mem he, h1, by simp only [Entry.carry]; omega, d, c, h3, ?_, ?_⟩
    · intro hs; exact h4 (by simpa using hs)
    · intro hs; exact h5 (by simp only [Finding.carry] at hs; omega)
  att a ha hs := by
    obtain ⟨b, hb, rfl⟩ := List.mem_map.1 ha
    obtain ⟨e, he, h1, h2, h3⟩ := h.att b hb hs
    exact ⟨e.carry ds, List.mem_map_of_mem he, h1, by simp only [Entry.carry]; omega, h3⟩
  mrg p hp := by
    obtain ⟨e, he, h1, h2, h3⟩ := h.mrg p hp
    exact ⟨e.carry ds, List.mem_map_of_mem he, h1, by simp only [Entry.carry, Finding.carry]; omega, h3⟩

/-! ### Every step keeps the invariant -/

/-- Changing nothing the invariant reads of a finding. -/
theorem FOK.same {log : List Entry} {f g : Finding} (h : FOK log f) (h1 : g.id = f.id) (h2 : g.disposition = f.disposition)
    (h3 : g.adjudicatedSeq = f.adjudicatedSeq) (h4 : g.fixLog = f.fixLog) (h5 : g.atts = f.atts)
    (h6 : g.mergedInto = f.mergedInto) (h7 : g.mergedSeq = f.mergedSeq) : FOK log g := by
  obtain ⟨a, b, c, d, e, m⟩ := h
  constructor
  · rw [h1, h2, h3]; exact a
  · rw [h2, h4]; exact b
  · rw [h2, h3, h4]; exact c
  · rw [h1, h2, h3, h4]; exact d
  · rw [h1, h5]; exact e
  · rw [h1, h6, h7]; exact m

theorem settle_keeps (s : State) (f : Finding) : ∃ st, settleOne s f = { f with settled := st } := by
  simp only [settleOne]
  split
  · split
    · exact ⟨f.settled, rfl⟩
    · split
      · exact ⟨f.settled, rfl⟩
      · split
        · exact ⟨f.settled, rfl⟩
        · exact ⟨_, rfl⟩
  · exact ⟨f.settled, rfl⟩

theorem inv_empty : Inv empty := by constructor <;> simp [empty]

/-- An event that changes findings only (through `g`) and appends one entry. -/
theorem inv_findings {r : Run} (h : Inv r) {g : Finding → Finding} (hg : Keeps g) {k : Int} {e : Entry} {vs : Nat}
    (hk : r.st.eventSeq < e.seq) (hk' : e.seq = k) (hne : ∀ sev, ¬ e.reports sev)
    (hf : ∀ f ∈ r.st.findings, FOK (r.log ++ [e]) (g f)) :
    Inv { st := { r.st with eventSeq := k, findings := r.st.findings.map g, findingSeq := vs }, log := r.log ++ [e] } where
  ord := ord_app h.ord h.bound (.inl hk)
  bound := bound_app h.bound (by dsimp only; omega) (by dsimp only; omega)
  fok f' hf' := by obtain ⟨f, hm, rfl⟩ := List.mem_map.1 hf'; exact hf f hm
  rep := rep_app hne (rep_keep hg h.rep)
  tgt p hp := (h.tgt p hp).mono (sub_app _ _)
  task l hl t ht := (h.task l hl t ht).mono (sub_app _ _)
  res l hl x hx hd t ht :=
    let ⟨a, e', he', b⟩ := h.res l hl x hx hd t ht
    ⟨a.mono (sub_app _ _), e', sub_app _ _ e' he', b⟩

/-- An event that changes findings only and logs nothing. -/
theorem inv_quiet {r : Run} (h : Inv r) {g : Finding → Finding} (hg : Keeps g) (hf : ∀ f ∈ r.st.findings, FOK r.log (g f))
    {s' : State} (h1 : s'.eventSeq = r.st.eventSeq) (h2 : s'.findings = r.st.findings.map g) (h3 : s'.targets = r.st.targets)
    (h4 : s'.lanes = r.st.lanes) : Inv { st := s', log := r.log } where
  ord := h.ord
  bound := by simpa [h1] using h.bound
  fok f' hf' := by simp only [h2] at hf'; obtain ⟨f, hm, rfl⟩ := List.mem_map.1 hf'; exact hf f hm
  rep := by simp only [h2]; exact rep_keep hg h.rep
  tgt := by simpa [h3] using h.tgt
  task := by simpa [h4] using h.task
  res := by simpa [h4] using h.res

theorem keeps_id : Keeps id := fun _ => ⟨rfl, fun _ h => h⟩

theorem mem_setTarget {ts : List (Int × Int)} {c k : Int} {p : Int × Int} (h : p ∈ setTarget ts c k) : p = (c, k) ∨ p ∈ ts := by
  simp only [setTarget, List.mem_cons, List.mem_filter] at h
  rcases h with h | h
  · exact .inl h
  · exact .inr h.1

/-- An event that opens a fresh cycle: lanes reset, target declared. -/
theorem inv_cycle {r : Run} (h : Inv r) {e : Entry} (hk : r.st.eventSeq < e.seq) (hd : e.declares) (hne : ∀ sev, ¬ e.reports sev)
    {s' : State} {c : Int} (h1 : s'.eventSeq = e.seq) (h2 : s'.findings = r.st.findings) (h3 : s'.targets = setTarget r.st.targets c e.seq)
    (h4 : s'.lanes = resetLanes r.st.lanes ∨ s'.lanes = r.st.lanes) : Inv { st := s', log := r.log ++ [e] } where
  ord := ord_app h.ord h.bound (.inl hk)
  bound := by simp only [h1]; exact bound_app h.bound (by omega) (by omega)
  fok := by simp only [h2]; exact fun f hf => (h.fok f hf).mono (sub_app _ _)
  rep := by simp only [h2]; exact rep_app hne h.rep
  tgt p hp := by
    simp only [h3] at hp
    rcases mem_setTarget hp with rfl | hp
    · exact ⟨e, by simp, hd, rfl⟩
    · exact (h.tgt p hp).mono (sub_app _ _)
  task l hl t ht := by
    rcases h4 with h4 | h4 <;> simp only [h4] at hl
    · obtain ⟨l0, _, rfl⟩ := List.mem_map.1 hl; simp at ht
    · exact (h.task l hl t ht).mono (sub_app _ _)
  res l hl x hx hr t ht := by
    have : ∃ l0 ∈ r.st.lanes, l0.name = l.name ∧ x ∈ l0.results := by
      rcases h4 with h4 | h4 <;> simp only [h4] at hl
      · obtain ⟨l0, h0, rfl⟩ := List.mem_map.1 hl; exact ⟨l0, h0, rfl, hx⟩
      · exact ⟨l, hl, rfl, hx⟩
    obtain ⟨l0, h0, hn, hx0⟩ := this
    obtain ⟨a, e', he', b⟩ := h.res l0 h0 x hx0 hr t ht
    exact ⟨a.mono (sub_app _ _), e', sub_app _ _ e' he', hn ▸ b⟩

theorem mem_updLane {ls : List Lane} {n : Nat} {g : Lane → Lane} {l' : Lane} (h : l' ∈ updLane ls n g) :
    ∃ l ∈ ls, (l.name = n ∧ l' = g l) ∨ l' = l := by
  simp only [updLane, List.mem_map] at h
  obtain ⟨l, hl, he⟩ := h
  by_cases c : l.name = n
  · exact ⟨l, hl, .inl ⟨c, by simpa [c] using he.symm⟩⟩
  · exact ⟨l, hl, .inr (by simpa [c] using he.symm)⟩

theorem step_inv {r : Run} (h : Inv r) (ev : Event) : Inv (step r ev) := by
  have lt1 : r.st.eventSeq < r.st.eventSeq + 1 := by omega
  cases ev with
  | createRun cfg lanes diff snapshot =>
    simp only [step]
    refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
    · refine ord_app (k := -1) ?_ ?_ (.inl (by simp))
      · rw [List.pairwise_map]
        refine h.ord.imp ?_
        intro a b hab
        exact ⟨by have := hab.1; simp only [Entry.carry]; omega, fun he => hab.2 (by simp only [Entry.carry] at he; omega)⟩
      · intro e he
        obtain ⟨e0, h0, rfl⟩ := List.mem_map.1 he
        have := h.bound e0 h0
        simp only [Entry.carry]; omega
    · refine bound_app (k := -1) ?_ (by simp) (by simp)
      intro e he
      obtain ⟨e0, h0, rfl⟩ := List.mem_map.1 he
      have := h.bound e0 h0
      simp only [Entry.carry]; omega
    · intro f' hf'
      obtain ⟨f, hf, rfl⟩ := List.mem_map.1 hf'
      exact ((h.fok f hf).carry _ _).mono (sub_app _ _)
    · refine rep_app (by simp [Entry.reports]) ?_
      intro e he sev hs
      obtain ⟨e0, h0, rfl⟩ := List.mem_map.1 he
      obtain ⟨f, hf, hid, x, hx, hq, hv⟩ := h.rep e0 h0 sev hs
      refine ⟨_, List.mem_map_of_mem hf, hid, x.carry (r.st.cycle + 1) (r.st.eventSeq + 1), ?_, ?_, hv⟩
      · simp only [Finding.reports, Finding.carry, List.mem_cons, List.mem_map] at hx ⊢
        rcases hx with rfl | hx
        · exact .inl rfl
        · exact .inr ⟨x, hx, rfl⟩
      · simp only [Report.carry, Entry.carry]; omega
    · intro p hp
      simp only [List.mem_singleton] at hp; subst hp
      exact ⟨_, List.mem_append_right _ (List.mem_singleton.2 rfl), .inl ⟨_, _, _, _, rfl⟩, rfl⟩
    · intro l hl t ht
      obtain ⟨p, _, rfl⟩ := List.mem_map.1 hl; simp at ht
    · intro l hl x hx
      obtain ⟨p, _, rfl⟩ := List.mem_map.1 hl; simp at hx
  | report lane sev outside kinds cycle =>
    simp only [step]
    refine ⟨ord_app h.ord h.bound (.inl lt1), bound_app h.bound (by dsimp only; omega) (by dsimp only; omega), ?_, ?_, ?_, ?_, ?_⟩
    · intro f hf
      rcases List.mem_append.1 hf with hf | hf
      · exact (h.fok f hf).mono (sub_app _ _)
      · simp only [List.mem_singleton] at hf; subst hf
        constructor <;> simp
    · intro e he sev' hs
      rcases List.mem_append.1 he with he | he
      · obtain ⟨f, hf, rest⟩ := h.rep e he sev' hs
        exact ⟨f, List.mem_append_left _ hf, rest⟩
      · simp only [List.mem_singleton] at he; subst he
        refine ⟨_, List.mem_append_right _ (List.mem_singleton.2 rfl), rfl, _, List.mem_cons_self, rfl, ?_⟩
        rcases hs with ⟨_, _, _, _, hs⟩ | ⟨_, _, _, _, hs⟩ <;> simp at hs
        exact hs.2.1
    · exact fun p hp => (h.tgt p hp).mono (sub_app _ _)
    · exact fun l hl t ht => (h.task l hl t ht).mono (sub_app _ _)
    · intro l hl x hx hd t ht
      obtain ⟨a, e', he', b⟩ := h.res l hl x hx hd t ht
      exact ⟨a.mono (sub_app _ _), e', sub_app _ _ e' he', b⟩
  | rereport target lane sev outside kinds =>
    simp only [step]
    split
    · exact h
    · rename_i f0 h0
      have hm := liveRoot_mem h0
      have hk : Keeps fun f => { f with rereports := f.rereports ++
          [{ lane := some lane, sev, outsideTag := outside, cycle := r.st.cycle, seq := r.st.eventSeq + 1, kinds, variant := r.st.variant }] } := by
        intro f; refine ⟨rfl, fun x hx => ?_⟩
        simp only [Finding.reports, List.mem_cons, List.mem_append] at hx ⊢
        rcases hx with hx | hx
        · exact .inl hx
        · exact .inr (.inl hx)
      refine ⟨ord_app h.ord h.bound (.inl lt1), bound_app h.bound (by dsimp only; omega) (by dsimp only; omega), ?_, ?_, ?_, ?_, ?_⟩
      · intro f' hf'
        obtain ⟨f, hf, hc⟩ := mem_upd hf'
        have := (h.fok f hf).mono (sub_app r.log { seq := r.st.eventSeq + 1, ev := .rereport target lane sev outside kinds, on := f0.id })
        rcases hc with ⟨_, rfl⟩ | rfl
        · exact this.same rfl rfl rfl rfl rfl rfl rfl
        · exact this
      · intro e he sev' hs
        rcases List.mem_append.1 he with he | he
        · exact rep_keep (keeps_ite hk _) h.rep e he sev' hs
        · simp only [List.mem_singleton] at he; subst he
          refine ⟨_, List.mem_map_of_mem hm, ?_, ?_⟩
          · simp
          · refine ⟨{ lane := some lane, sev, outsideTag := outside, cycle := r.st.cycle, seq := r.st.eventSeq + 1, kinds, variant := r.st.variant }, by simp [Finding.reports], rfl, ?_⟩
            rcases hs with ⟨_, _, _, _, hs⟩ | ⟨_, _, _, _, hs⟩ <;> simp at hs
            exact hs.2.2.1
      · exact fun p hp => (h.tgt p hp).mono (sub_app _ _)
      · exact fun l hl t ht => (h.task l hl t ht).mono (sub_app _ _)
      · intro l hl x hx hd t ht
        obtain ⟨a, e', he', b⟩ := h.res l hl x hx hd t ht
        exact ⟨a.mono (sub_app _ _), e', sub_app _ _ e' he', b⟩
  | merge target into =>
    simp only [step]
    split
    · rename_i f o hf ho
      split
      · exact h
      · simp only [upd, List.map_map]
        refine inv_findings h (e := { seq := r.st.eventSeq + 1, ev := .merge target into, on := f.id }) (vs := r.st.findingSeq) ?_ lt1 rfl (by simp [Entry.reports]) ?_
        · intro x
          have k1 := keeps_ite (g := fun o => { o with atts := copyAtts o.own.lane f.atts o.atts }) (fun _ => ⟨rfl, fun _ h => h⟩) o.id x
          have k2 := keeps_ite (g := fun f => { f with mergedInto := some o.id, mergedSeq := r.st.eventSeq + 1 }) (fun _ => ⟨rfl, fun _ h => h⟩) f.id
            (if x.id == o.id then { x with atts := copyAtts x.own.lane f.atts x.atts } else x)
          exact ⟨k2.1.trans k1.1, fun y hy => k2.2 y (k1.2 y hy)⟩
        · intro x hx
          have h1 := (h.fok x hx).mono (sub_app r.log { seq := r.st.eventSeq + 1, ev := .merge target into, on := f.id })
          have h2 : FOK (r.log ++ [{ seq := r.st.eventSeq + 1, ev := .merge target into, on := f.id }])
              (if x.id == o.id then { x with atts := copyAtts x.own.lane f.atts x.atts } else x) := by
            split
            · refine ⟨h1.adj, h1.fixNone, h1.fixLast, h1.fix, ?_, h1.mrg⟩
              intro a ha hs
              rcases mem_copyAtts ha with ha | ha
              · exact h1.att a ha hs
              · simp [ha] at hs
            · exact h1
          simp only [Function.comp]
          generalize (if x.id == o.id then { x with atts := copyAtts x.own.lane f.atts x.atts } else x) = y at h2 ⊢
          split
          · rename_i hy
            refine ⟨h2.adj, h2.fixNone, h2.fixLast, h2.fix, h2.att, ?_⟩
            intro p _
            exact ⟨_, List.mem_append_right _ (List.mem_singleton.2 rfl), by simpa using (beq_iff_eq.1 hy).symm, rfl, _, _, rfl⟩
          · exact h2
    · exact h
  | adjudicate target d cycleFixed =>
    simp only [step]
    split
    · exact h
    · rename_i f0 h0
      refine inv_findings h (e := { seq := r.st.eventSeq + 2, ev := .adjudicate target d cycleFixed, on := f0.id }) (vs := r.st.findingSeq) (keeps_ite ?_ _) (by simp only; omega) rfl (by simp [Entry.reports]) ?_
      · exact fun _ => ⟨rfl, fun _ h => h⟩
      intro x hx
      have h1 := (h.fok x hx).mono (sub_app r.log { seq := r.st.eventSeq + 2, ev := .adjudicate target d cycleFixed, on := f0.id })
      split
      · rename_i hid
        have hid := beq_iff_eq.1 hid
        have me : ({ seq := r.st.eventSeq + 2, ev := .adjudicate target d cycleFixed, on := f0.id } : Entry) ∈
            r.log ++ [{ seq := r.st.eventSeq + 2, ev := .adjudicate target d cycleFixed, on := f0.id }] := by simp
        refine ⟨?_, by simp, ?_, ?_, h1.att, h1.mrg⟩
        · intro d' hd'
          simp only [Option.some.injEq] at hd'; subst hd'
          exact ⟨_, me, hid.symm, by simp only; omega, cycleFixed, target, rfl⟩
        · intro _
          exact ⟨{ seq := r.st.eventSeq + 2, cycle := cycleFixed, recorded := some r.st.cycle }, by simp, by simp only; omega⟩
        · intro y hy
          rcases List.mem_append.1 hy with hy | hy
          · obtain ⟨_, e0, he0, _, hq, _⟩ := (h.fok x hx).fix y hy
            have hb := h.bound e0 he0
            obtain ⟨_, e, he, h2, h3, d', c, h4, h5, _⟩ := h1.fix y hy
            exact ⟨by simp only; omega, e, he, h2, h3, d', c, h4, h5, fun hh => by simp only at hh; omega⟩
          · simp only [List.mem_singleton] at hy; subst hy
            exact ⟨by simp only; omega, _, me, hid.symm, rfl, d, cycleFixed, ⟨target, rfl⟩, fun h => h, fun _ => rfl⟩
      · exact h1
  | attest target lane st snapshot =>
    simp only [step]
    split
    · exact h
    · rename_i f0 h0
      refine inv_findings h (e := { seq := r.st.eventSeq + 1, ev := .attest target lane st snapshot, on := f0.id }) (vs := r.st.findingSeq) (keeps_ite ?_ _) lt1 rfl (by simp [Entry.reports]) ?_
      · exact fun _ => ⟨rfl, fun _ h => h⟩
      intro x hx
      have h1 := (h.fok x hx).mono (sub_app r.log { seq := r.st.eventSeq + 1, ev := .attest target lane st snapshot, on := f0.id })
      split
      · rename_i hid
        have hid := beq_iff_eq.1 hid
        refine ⟨h1.adj, h1.fixNone, h1.fixLast, h1.fix, ?_, h1.mrg⟩
        intro a ha hs
        rcases List.mem_append.1 ha with ha | ha
        · obtain ⟨b, hb, e1, e2, e3⟩ := mem_supersede ha
          obtain ⟨e, he, q⟩ := h1.att b hb (e2 ▸ hs)
          exact ⟨e, he, by rw [e1, e2, e3] at q; exact q⟩
        · simp only [List.mem_singleton] at ha; subst ha
          exact ⟨_, List.mem_append_right _ (List.mem_singleton.2 rfl), hid.symm, rfl, .inl ⟨_, _, rfl⟩⟩
      · exact h1
  | acceptFix target =>
    simp only [step]
    split
    · exact h
    · rename_i f0 h0
      refine inv_findings h (e := { seq := r.st.eventSeq + 1, ev := .acceptFix target, on := f0.id }) (vs := r.st.findingSeq) (keeps_ite ?_ _) lt1 rfl (by simp [Entry.reports]) ?_
      · exact fun _ => ⟨rfl, fun _ h => h⟩
      intro x hx
      have h1 := (h.fok x hx).mono (sub_app r.log { seq := r.st.eventSeq + 1, ev := .acceptFix target, on := f0.id })
      split
      · rename_i hid
        have hid := beq_iff_eq.1 hid
        refine ⟨h1.adj, h1.fixNone, h1.fixLast, h1.fix, ?_, h1.mrg⟩
        intro a ha hs
        rcases List.mem_append.1 ha with ha | ha
        · exact h1.att a ha hs
        · simp only [List.mem_singleton] at ha; subst ha
          exact ⟨_, List.mem_append_right _ (List.mem_singleton.2 rfl), hid.symm, rfl, .inr ⟨⟨_, rfl⟩, rfl, rfl⟩⟩
      · exact h1
  | propose target lane =>
    simp only [step]
    split
    · exact h
    · refine inv_quiet h (keeps_ite ?_ _) ?_ rfl rfl rfl rfl
      · exact fun _ => ⟨rfl, fun _ h => h⟩
      intro x hx
      split
      · exact (h.fok x hx).same rfl rfl rfl rfl rfl rfl rfl
      · exact h.fok x hx
  | proposal target lane =>
    simp only [step]
    split
    · exact h
    · rename_i f0 h0
      refine inv_findings h (e := { seq := r.st.eventSeq + 1, ev := .proposal target lane, on := f0.id }) (vs := r.st.findingSeq) (keeps_ite ?_ _) lt1 rfl (by simp [Entry.reports]) ?_
      · exact fun _ => ⟨rfl, fun _ h => h⟩
      intro x hx
      have h1 := (h.fok x hx).mono (sub_app r.log { seq := r.st.eventSeq + 1, ev := .proposal target lane, on := f0.id })
      split
      · exact h1.same rfl rfl rfl rfl rfl rfl rfl
      · exact h1
  | nextCycle snapshot diff =>
    simp only [step]
    exact inv_cycle h (e := { seq := if diff then r.st.eventSeq + 2 else r.st.eventSeq + 1, ev := .nextCycle snapshot diff })
      (by simp only; split <;> omega) (.inr (.inl ⟨_, _, rfl⟩)) (by simp [Entry.reports]) rfl rfl rfl (.inl rfl)
  | newVariant v snapshot =>
    simp only [step]
    split
    · refine inv_quiet h (g := fun f => if f.variant.isNone && f.own.cycle == r.st.cycle then { f with variant := some v } else f) ?_ ?_ rfl rfl rfl rfl
      · intro f; dsimp only; split
        · exact ⟨rfl, fun _ h => h⟩
        · exact ⟨rfl, fun _ h => h⟩
      · intro x hx
        dsimp only; split
        · exact (h.fok x hx).same rfl rfl rfl rfl rfl rfl rfl
        · exact h.fok x hx
    · exact inv_cycle h (e := { seq := r.st.eventSeq + 1, ev := .newVariant v snapshot }) lt1 (.inr (.inr (.inl ⟨_, _, rfl⟩)))
        (by simp [Entry.reports]) rfl rfl rfl (.inl rfl)
  | gateSnapshot snap redeclare =>
    simp only [step]
    split
    · rename_i hr; subst hr
      exact inv_cycle h (e := { seq := r.st.eventSeq + 1, ev := .gateSnapshot snap true }) lt1 (.inr (.inr (.inr (.inl ⟨_, rfl⟩))))
        (by simp [Entry.reports]) rfl rfl rfl (.inr rfl)
    · exact inv_quiet h keeps_id h.fok rfl (by simp) rfl rfl
  | assign lane =>
    simp only [step]
    refine ⟨ord_app h.ord h.bound (.inl lt1), bound_app h.bound (by dsimp only; omega) (by dsimp only; omega), fun f hf => (h.fok f hf).mono (sub_app _ _),
      rep_app (by simp [Entry.reports]) h.rep, fun p hp => (h.tgt p hp).mono (sub_app _ _), ?_, ?_⟩
    · intro l hl t ht
      obtain ⟨l0, hl0, ⟨_, rfl⟩ | rfl⟩ := mem_updLane hl
      · simp only [Option.some.injEq] at ht; subst ht
        have own : Decl (r.log ++ [{ seq := r.st.eventSeq + 1, ev := .assign lane }]) (r.st.eventSeq + 1) :=
          ⟨_, List.mem_append_right _ (List.mem_singleton.2 rfl), .inr (.inr (.inr (.inr ⟨_, rfl⟩))), rfl⟩
        split
        · cases ht : targetOf r.st r.st.cycle with
          | none => exact own
          | some t =>
            simp only [targetOf, Option.map_eq_some_iff] at ht
            obtain ⟨p, hp, rfl⟩ := ht
            exact (h.tgt p (List.mem_of_find?_eq_some hp)).mono (sub_app _ _)
        · exact own
      · exact (h.task l hl0 t ht).mono (sub_app _ _)
    · intro l hl x hx hd t ht
      have : ∃ l0 ∈ r.st.lanes, l0.name = l.name ∧ x ∈ l0.results := by
        obtain ⟨l0, hl0, ⟨_, rfl⟩ | rfl⟩ := mem_updLane hl
        · refine ⟨l0, hl0, rfl, ?_⟩
          simp only at hx
          split at hx
          · rcases List.mem_append.1 hx with hx | hx
            · exact hx
            · simp only [List.mem_singleton] at hx; subst hx; simp [abandonedResult] at hd
          · exact hx
        · exact ⟨l, hl0, rfl, hx⟩
      obtain ⟨l0, hl0, hn, hx0⟩ := this
      obtain ⟨a, e', he', b⟩ := h.res l0 hl0 x hx0 hd t ht
      exact ⟨a.mono (sub_app _ _), e', sub_app _ _ e' he', hn ▸ b⟩
  | returned lane dead failed verdict mustFix =>
    simp only [step]
    split
    · exact h
    · rename_i l1 h1
      have hl1 := List.mem_of_find?_eq_some h1
      refine ⟨ord_app h.ord h.bound (.inr ⟨by simp, _, _, _, _, _, rfl⟩), bound_app h.bound (by dsimp only; omega) (by dsimp only; omega), fun f hf => (h.fok f hf).mono (sub_app _ _),
        rep_app (by simp [Entry.reports]) h.rep, fun p hp => (h.tgt p hp).mono (sub_app _ _), ?_, ?_⟩
      · intro l hl t ht
        obtain ⟨l0, hl0, ⟨_, rfl⟩ | rfl⟩ := mem_updLane hl
        · exact (h.task l0 hl0 t ht).mono (sub_app _ _)
        · exact (h.task l hl0 t ht).mono (sub_app _ _)
      · intro l hl x hx hd t ht
        have old : ∀ l0 ∈ r.st.lanes, x ∈ l0.results → l0.name = l.name → _ := fun l0 hl0 hx0 hn =>
          let ⟨a, e', he', b⟩ := h.res l0 hl0 x hx0 hd t ht
          show Decl (r.log ++ [({ seq := r.st.eventSeq, ev := .returned lane dead failed verdict mustFix, target := l1.task } : Entry)]) t ∧
            ∃ e ∈ r.log ++ [({ seq := r.st.eventSeq, ev := .returned lane dead failed verdict mustFix, target := l1.task } : Entry)], e.returnsReview l.name t ∧ t ≤ e.seq
          from ⟨a.mono (sub_app _ _), e', sub_app _ _ e' he', hn ▸ b⟩
        obtain ⟨l0, hl0, ⟨hn, rfl⟩ | rfl⟩ := mem_updLane hl
        · rcases List.mem_append.1 hx with hx | hx
          · exact old l0 hl0 hx rfl
          · simp only [List.mem_singleton] at hx; subst hx
            simp only [Bool.or_false, Bool.or_eq_false_iff] at hd
            have hd1 : dead = false := hd.1
            have hd2 : failed = false := hd.2.2
            subst hd1 hd2
            have dcl := h.task l1 hl1 t ht
            obtain ⟨e, he, _, hq⟩ := dcl
            have := h.bound e he
            exact ⟨(h.task l1 hl1 t ht).mono (sub_app _ _), _, List.mem_append_right _ (List.mem_singleton.2 rfl),
              ⟨⟨verdict, mustFix, by dsimp only; rw [hn]⟩, ht⟩, by simp only; omega⟩
        · exact old l hl0 hx rfl
  | retire lane =>
    refine ⟨h.ord, h.bound, h.fok, h.rep, h.tgt, ?_, ?_⟩
    · intro l hl t ht
      obtain ⟨l0, hl0, ⟨_, rfl⟩ | rfl⟩ := mem_updLane hl
      · simp at ht
      · exact h.task l hl0 t ht
    · intro l hl x hx hd t ht
      obtain ⟨l0, hl0, ⟨_, rfl⟩ | rfl⟩ := mem_updLane hl
      · rcases List.mem_append.1 hx with hx | hx
        · exact h.res l0 hl0 x hx hd t ht
        · simp only [List.mem_singleton] at hx; subst hx; simp [abandonedResult] at hd
      · exact h.res l hl0 x hx hd t ht
  | addLane name voting =>
    refine ⟨h.ord, h.bound, h.fok, h.rep, h.tgt, ?_, ?_⟩
    · intro l hl t ht
      rcases List.mem_append.1 hl with hl | hl
      · exact h.task l hl t ht
      · simp only [List.mem_singleton] at hl; subst hl; simp at ht
    · intro l hl x hx hd t ht
      rcases List.mem_append.1 hl with hl | hl
      · exact h.res l hl x hx hd t ht
      · simp only [List.mem_singleton] at hl; subst hl; simp at hx
  | fixLock on => exact inv_quiet h keeps_id h.fok rfl (by simp) rfl rfl
  | settle =>
    refine inv_quiet h (g := settleOne r.st) ?_ ?_ rfl rfl rfl rfl
    · intro f; obtain ⟨st, hs⟩ := settle_keeps r.st f; rw [hs]; exact ⟨rfl, fun _ h => h⟩
    · intro x hx; obtain ⟨st, hs⟩ := settle_keeps r.st x; rw [hs]; exact (h.fok x hx).same rfl rfl rfl rfl rfl rfl rfl

theorem run_inv (es : List Event) : Inv (run es) := by
  unfold run
  have : ∀ (es : List Event) (r : Run), Inv r → Inv (es.foldl step r) := by
    intro es
    induction es with
    | nil => exact fun r h => h
    | cons e es ih => exact fun r h => ih _ (step_inv h e)
  exact this es _ inv_empty

end Gate
