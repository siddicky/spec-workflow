import GateProof.Proof
/-!
# The gate never opens on an unadjudicated or unconfirmed must-fix

`Settled` is what the theorem promises about one CRITICAL/MAJOR report once the gate is OPEN. It is stated over the
log, i.e. over the events that happened and their order, not over the ledger's own flags.
-/
namespace Gate

/-- Finding `i` belongs to the defect whose live root is `root`. -/
def InDefect (s : State) (root : Finding) (i : Nat) : Prop := i = root.id ∨ ∃ y ∈ membersOf s root, y.id = i

/-- After the report `e` (on finding `m`), a dismissal was given on `m`, or on a finding `m` had been merged into by then. -/
def Dismissed (r : Run) (e : Entry) (m : Finding) : Prop :=
  ∃ a ∈ r.log, a.dismisses ∧ e.seq < a.seq ∧ ∃ pre y post, chainOf r.st.findings m = pre ++ y :: post ∧ a.on = y.id ∧
    ∀ z ∈ pre, ∃ g ∈ r.log, g.merges ∧ g.on = z.id ∧ g.seq < a.seq

/-- A returned review, by a voting lane, of a revision declared after stamp `t`. -/
def ReviewedSince (r : Run) (t : Int) : Prop :=
  ∃ l ∈ r.st.lanes, l.voting = true ∧ ∃ dcl ∈ r.log, dcl.declares ∧ t < dcl.seq ∧ ∃ v ∈ r.log, v.returnsReview l.name dcl.seq ∧ dcl.seq ≤ v.seq

/-- The last cycle the cap allows, in a diff-scoped review: no further blind review can run. -/
def LastCycle (s : State) : Prop := s.cfg.diff = true ∧ s.cycle ≥ 2 ∧ counter s ≥ s.cfg.cycleCap

/-- After the report `e`: an adoption that landed a fix in the same defect, then a FIXED attestation by a lane that
wrote no proposal for the defect, and `blind` about the review of that fix. -/
def Confirmed (r : Run) (e : Entry) (root : Finding) (blind : Int → Prop) : Prop :=
  ∃ f ∈ r.log, f.landsFix ∧ InDefect r.st root f.on ∧ e.seq < f.seq ∧
    (∃ a ∈ r.log, ∃ lane, a.attests lane .fixed ∧ InDefect r.st root a.on ∧ f.seq < a.seq ∧ lane ∉ authorsOf (membersOf r.st root)) ∧
    blind f.seq

theorem pairwise_or {α : Type} {R : α → α → Prop} {l : List α} (h : l.Pairwise R) :
    ∀ a ∈ l, ∀ b ∈ l, a = b ∨ R a b ∨ R b a := by
  induction h with
  | nil => intro a ha; simp at ha
  | cons hx _ ih =>
    intro a ha b hb
    rcases List.mem_cons.1 ha with h1 | h1
    · rcases List.mem_cons.1 hb with h2 | h2
      · exact .inl (h1.trans h2.symm)
      · exact .inr (.inl (h1 ▸ hx b h2))
    · rcases List.mem_cons.1 hb with h2 | h2
      · exact .inr (.inr (h2 ▸ hx a h1))
      · exact ih a h1 b h2

theorem Inv.lt_of_le {r : Run} (h : Inv r) {a b : Entry} (ha : a ∈ r.log) (hb : b ∈ r.log) (hle : a.seq ≤ b.seq)
    (hne : a.ev ≠ b.ev) (ra : ¬ a.isReturn) (rb : ¬ b.isReturn) : a.seq < b.seq := by
  rcases pairwise_or h.ord a ha b hb with rfl | h1 | h1
  · exact absurd rfl hne
  · have : a.seq ≠ b.seq := fun he => rb (h1.2 he)
    omega
  · have : b.seq ≠ a.seq := fun he => ra (h1.2 he)
    omega

theorem latest_spec {α : Type} (seq : α → Int) (xs : List α) :
    ∀ a, latest seq xs = some a → a ∈ xs ∧ ∀ y ∈ xs, seq y ≤ seq a := by
  unfold latest
  suffices H : ∀ (xs : List α) (b : Option α) (a : α),
      xs.foldl (fun best x => match best with | none => some x | some b => if seq b ≤ seq x then some x else some b) b = some a →
      (a ∈ xs ∨ b = some a) ∧ (∀ y ∈ xs, seq y ≤ seq a) ∧ (∀ y, b = some y → seq y ≤ seq a) by
    intro a ha
    obtain ⟨h1, h2, _⟩ := H xs none a ha
    exact ⟨h1.resolve_right (by simp), h2⟩
  intro xs
  induction xs with
  | nil => intro b a h; simp only [List.foldl_nil] at h; subst h; simp
  | cons x xs ih =>
    intro b a h
    simp only [List.foldl_cons] at h
    obtain ⟨h1, h2, h3⟩ := ih _ _ h
    cases b with
    | none =>
      simp only at h1 h3
      refine ⟨.inl ?_, ?_, by simp⟩
      · rcases h1 with h1 | h1
        · exact List.mem_cons_of_mem _ h1
        · simp only [Option.some.injEq] at h1; subst h1; simp
      · intro y hy
        rcases List.mem_cons.1 hy with rfl | hy
        · exact h3 _ rfl
        · exact h2 y hy
    | some b =>
      simp only at h1 h3
      by_cases hc : seq b ≤ seq x
      · simp only [hc, if_true] at h1 h3
        have hx := h3 _ rfl
        refine ⟨.inl ?_, ?_, ?_⟩
        · rcases h1 with h1 | h1
          · exact List.mem_cons_of_mem _ h1
          · simp only [Option.some.injEq] at h1; subst h1; simp
        · intro y hy
          rcases List.mem_cons.1 hy with rfl | hy
          · exact hx
          · exact h2 y hy
        · intro y hy; simp only [Option.some.injEq] at hy; subst hy; omega
      · simp only [hc, if_false] at h1 h3
        have hb := h3 _ rfl
        refine ⟨?_, ?_, ?_⟩
        · rcases h1 with h1 | h1
          · exact .inl (List.mem_cons_of_mem _ h1)
          · exact .inr h1
        · intro y hy
          rcases List.mem_cons.1 hy with rfl | hy
          · omega
          · exact h2 y hy
        · intro y hy; simp only [Option.some.injEq] at hy; subst hy; exact hb

theorem maxSev_spec (rs : List Rep) : ∀ x ∈ rs, ∃ v, maxSev rs = some v ∧ x.r.sev.rank ≤ v.rank := by
  unfold maxSev
  suffices H : ∀ (rs : List Rep) (b : Option Sev), (∀ x ∈ rs, ∃ v, rs.foldl (fun best x => match best with
      | none => some x.r.sev | some b => if x.r.sev.rank > b.rank then some x.r.sev else some b) b = some v ∧ x.r.sev.rank ≤ v.rank) ∧
      (∀ y, b = some y → ∃ v, rs.foldl (fun best x => match best with
      | none => some x.r.sev | some b => if x.r.sev.rank > b.rank then some x.r.sev else some b) b = some v ∧ y.rank ≤ v.rank) from (H rs none).1
  intro rs
  induction rs with
  | nil => intro b; refine ⟨by simp, ?_⟩; intro y hy; exact ⟨y, by simpa using hy, Nat.le_refl _⟩
  | cons x rs ih =>
    intro b
    simp only [List.foldl_cons]
    cases b with
    | none =>
      obtain ⟨h1, h2⟩ := ih (some x.r.sev)
      refine ⟨?_, by simp⟩
      intro y hy
      rcases List.mem_cons.1 hy with rfl | hy
      · exact h2 _ rfl
      · exact h1 y hy
    | some b =>
      by_cases hc : x.r.sev.rank > b.rank
      · simp only [hc, if_true]
        obtain ⟨h1, h2⟩ := ih (some x.r.sev)
        obtain ⟨v, hv, hr⟩ := h2 _ rfl
        refine ⟨?_, ?_⟩
        · intro y hy
          rcases List.mem_cons.1 hy with rfl | hy
          · exact ⟨v, hv, hr⟩
          · exact h1 y hy
        · intro y hy; simp only [Option.some.injEq] at hy; subst hy; exact ⟨v, hv, by omega⟩
      · simp only [hc, if_false]
        obtain ⟨h1, h2⟩ := ih (some b)
        obtain ⟨v, hv, hr⟩ := h2 _ rfl
        refine ⟨?_, ?_⟩
        · intro y hy
          rcases List.mem_cons.1 hy with rfl | hy
          · exact ⟨v, hv, by omega⟩
          · exact h1 y hy
        · intro y hy; simp only [Option.some.injEq] at hy; subst hy; exact ⟨v, hv, hr⟩

/-- Where an answer comes from: an adjudication later than the report, on a finding of the chain that the report had
already been merged into. -/
theorem answerGo_spec (seq : Int) : ∀ (chain pre : List Finding) (joined : Option Int) (best : Option (Disp × Int)),
    (joined = none → pre = []) → (∀ j, joined = some j → ∀ z ∈ pre, z.mergedSeq ≤ j) →
    ∀ d t, answerGo seq joined best chain = some (d, t) → best = some (d, t) ∨
      ∃ p y post, chain = p ++ y :: post ∧ y.disposition = some d ∧ y.adjudicatedSeq = t ∧ seq < t ∧ ∀ z ∈ pre ++ p, z.mergedSeq < t := by
  intro chain
  induction chain with
  | nil => intro pre joined best _ _ d t h; exact .inl h
  | cons m rest ih =>
    intro pre joined best h0 h1 d t h
    simp only [answerGo] at h
    have hnew := ih (pre ++ [m]) _ _ (by simp) (by
      intro j hj z hz
      simp only [Option.some.injEq] at hj; subst hj
      rcases List.mem_append.1 hz with hz | hz
      · cases joined with
        | none => simp [h0 rfl] at hz
        | some j => have := h1 j rfl z hz; simp only; omega
      · simp only [List.mem_singleton] at hz; subst hz
        cases joined <;> simp only <;> omega) d t h
    rcases hnew with hb | ⟨p, y, post, rfl, h2, h3, h4, h5⟩
    · split at hb
      · exact .inl hb
      · rename_i d' hd'
        split at hb
        · rename_i hc
          simp only [Option.some.injEq, Prod.mk.injEq] at hb
          obtain ⟨rfl, rfl⟩ := hb
          simp only [Bool.and_eq_true, decide_eq_true_eq] at hc
          refine .inr ⟨[], m, rest, rfl, hd', rfl, hc.1.1, ?_⟩
          intro z hz
          rw [List.append_nil] at hz
          cases joined with
          | none => simp [h0 rfl] at hz
          | some j => have := h1 j rfl z hz; have := hc.1.2; simp at this; omega
        · exact .inl hb
    · exact .inr ⟨m :: p, y, post, rfl, h2, h3, h4, by simpa using h5⟩

/-- Every link of a chain but the last was merged. -/
theorem chain_merged {fs : List Finding} : ∀ fuel seen (x : Finding) (pre : List Finding) (y : Finding) (post : List Finding),
    x :: ancestors fs fuel seen x = pre ++ y :: post → ∀ z ∈ pre, ∃ p, z.mergedInto = some p := by
  intro fuel
  induction fuel with
  | zero =>
    intro seen x pre y post h z hz
    cases pre with
    | nil => simp at hz
    | cons a pre => simp [ancestors] at h
  | succ n ih =>
    intro seen x pre y post h z hz
    cases pre with
    | nil => simp at hz
    | cons a pre =>
      simp only [ancestors, List.cons_append, List.cons.injEq] at h
      obtain ⟨rfl, h⟩ := h
      split at h
      · rename_i p hp
        split at h
        · simp at h
        · rcases List.mem_cons.1 hz with rfl | hz
          · obtain ⟨i, hi, _⟩ := Option.bind_eq_some_iff.1 hp; exact ⟨i, hi⟩
          · exact ih _ _ _ _ _ h z hz
      · simp at h

theorem dismissed_of_answer {r : Run} (hi : Inv r) {e : Entry} {m : Finding} (hm : m ∈ r.st.findings) {q : Int} (hq : q = e.seq)
    (h : (answerOf q (chainOf r.st.findings m)).any Disp.dismissal = true) : Dismissed r e m := by
  obtain ⟨d, hd, hdis⟩ : ∃ d, answerOf q (chainOf r.st.findings m) = some d ∧ d.dismissal = true := by
    cases ho : answerOf q (chainOf r.st.findings m) with
    | none => rw [ho] at h; simp at h
    | some d => rw [ho] at h; exact ⟨d, rfl, by simpa using h⟩
  simp only [answerOf, Option.map_eq_some_iff] at hd
  obtain ⟨⟨d', t⟩, ha, rfl⟩ := hd
  rcases answerGo_spec q _ [] none none (by simp) (by simp) _ _ ha with hb | ⟨p, y, post, hc, h2, h3, h4, h5⟩
  · simp at hb
  · have mem : ∀ z ∈ chainOf r.st.findings m, z ∈ r.st.findings := chain_mem hm
    have hy := mem y (by rw [hc]; simp)
    obtain ⟨a, ha, hon, hs, c, hadj⟩ := (hi.fok y hy).adj _ h2
    refine ⟨a, ha, ⟨_, c, hdis, hadj⟩, by omega, p, y, post, hc, hon, ?_⟩
    intro z hz
    obtain ⟨p', hp'⟩ := chain_merged _ _ _ _ _ _ hc z hz
    obtain ⟨g, hg, h6, h7, h8⟩ := (hi.fok z (mem z (by rw [hc]; simp [hz]))).mrg p' hp'
    have := h5 z (by simpa using hz)
    exact ⟨g, hg, h8, h6, by omega⟩

/-- **State the rule once.** What an OPEN consensus gate means for each CRITICAL/MAJOR report in the log. -/
theorem gate_sound {r : Run} (hi : Inv r) {extra : Bool} (hopen : gateOpen r.st extra = true) (hc : r.st.cfg.consensus = true)
    {e : Entry} (he : e ∈ r.log) {sev : Sev} (hrep : e.reports sev) (hsev : sev.mustFix = true) :
    ∃ m ∈ r.st.findings, m.id = e.on ∧ ∃ x ∈ m.reports, x.seq = e.seq ∧ x.sev = sev ∧
      let root := rootOf r.st.findings m
      Dismissed r e m ∨
      Confirmed r e root (fun t => ReviewedSince r t ∨
        r.st.cfg.convergence = false ∨
        (r.st.cfg.diff = true ∧ sev = .major ∧ x.outsideTag = true) ∨
        (LastCycle r.st ∧ (view r.st root).newNow = true)) ∨
      (r.st.cfg.monotonic = true ∧ sev = .major ∧ (view r.st root).capped.isSome = true) ∨
      (r.st.cfg.variantScope = true ∧ root.variant ≠ r.st.variant ∧ (x.variant <|> m.variant) ≠ r.st.variant) := by
  obtain ⟨m, hm, hid, x, hx, hxs, hxv⟩ := hi.rep e he sev hrep
  refine ⟨m, hm, hid, x, hx, hxs, hxv, ?_⟩
  intro root
  let s := r.st
  let R := mkRep s (chainOf s.findings m) m.id x
  let members := membersOf s root
  let reps := members.flatMap (repsOf s)
  let live := reps.filter (·.live)
  have hmem : m ∈ members := List.mem_filter.2 ⟨hm, by simp [root, s]⟩
  have hR : R ∈ reps := List.mem_flatMap.2 ⟨m, hmem, List.mem_map_of_mem hx⟩
  by_cases hdis : (answerOf x.seq (chainOf s.findings m)).any Disp.dismissal = true
  · exact .inl (dismissed_of_answer hi hm hxs hdis)
  right
  have hlive : R ∈ live := List.mem_filter.2 ⟨hR, by simpa [R, mkRep] using hdis⟩
  by_cases hscope : inScope s (view s root) = true
  case neg =>
    right; right
    simp only [inScope, Bool.or_eq_true, not_or, Bool.not_eq_true'] at hscope
    refine ⟨by simpa using hscope.1.1, fun hh => hscope.1.2 (by simp [view, hh, s]), fun hh => hscope.2 ?_⟩
    have : (x.variant <|> m.variant) ∈ (view s root).liveVariants :=
      List.mem_flatMap.2 ⟨m, hmem, List.mem_map.2 ⟨R, List.mem_filter.2 ⟨List.mem_map_of_mem hx, (List.mem_filter.1 hlive).2⟩, rfl⟩⟩
    rw [hh] at this
    simpa using this
  -- the defect is in the view the gate reads
  have hroot : root ∈ s.findings := root_mem hm
  have hview : view s root ∈ (views s).filter (inScope s) := by
    refine List.mem_filter.2 ⟨List.mem_map_of_mem (List.mem_filter.2 ⟨hroot, ?_⟩), hscope⟩
    exact List.any_eq_true.2 ⟨m, hm, by simp [root, s]⟩
  obtain ⟨v, hv, hrank⟩ := maxSev_spec live R hlive
  have hrank : sev.rank ≤ v.rank := by rw [← hxv]; exact hrank
  have hvm : v.mustFix = true := by revert hrank hsev; cases sev <;> cases v <;> simp [Sev.rank, Sev.mustFix]
  have huncap : (view s root).severityUncapped = some v := hv
  by_cases hcap : (view s root).capped.isSome = true
  · right; left
    have hcr : capReason s root members reps live = (view s root).capped := rfl
    have : s.cfg.monotonic = true ∧ v ≠ .critical := by
      rw [← hcr] at hcap
      unfold capReason at hcap
      simp only at hcap
      split at hcap
      · simp at hcap
      · rename_i hn
        simp only [Bool.or_eq_true, not_or, Bool.not_eq_true'] at hn
        refine ⟨by simpa using hn.1.1.1.1.1, ?_⟩
        intro hvc; subst hvc; exact hn.2 (by simp [hv])
    refine ⟨this.1, ?_, hcap⟩
    revert hrank hsev; have := this.2; revert this; cases sev <;> cases v <;> simp [Sev.rank, Sev.mustFix]
  left
  have hs : (view s root).severity = some v := by
    show (if (view s root).capped.isSome && maxSev live == some .major then some Sev.minor else maxSev live) = some v
    simp [hcap, hv]
  have hmust : (view s root).mustFix = true := by simp [View.mustFix, hs, hvm]
  -- read the open gate
  simp only [gateOpen, Bool.and_eq_true, Bool.not_eq_true', holds, List.isEmpty_iff, List.append_eq_nil_iff, findingHolds] at hopen
  obtain ⟨hadv, ⟨_, h1, h2⟩, _⟩ := hopen
  have ifs_nil : ∀ {b : Bool} {h : Hold}, ifs b h = [] → b = false := by
    intro b h; cases b <;> simp [ifs]
  have hM : view s root ∈ ((views s).filter (inScope s)).filter (·.mustFix) := List.mem_filter.2 ⟨hview, hmust⟩
  have hun : (view s root).unadjudicated = false := by
    have := List.any_eq_false.1 (ifs_nil h1) _ hM; simpa using this
  have hnd : (view s root).dismissed = false := by
    show live.isEmpty = false
    cases hl : live with
    | nil => rw [hl] at hlive; simp at hlive
    | cons _ _ => rfl
  have had : (view s root).adopted = true := by simpa [View.unadjudicated, hnd] using hun
  have hA : view s root ∈ (((views s).filter (inScope s)).filter (·.mustFix)).filter (·.adopted) := List.mem_filter.2 ⟨hM, had⟩
  rw [if_pos (by simp [hc, hadv])] at h2
  simp only [List.append_eq_nil_iff] at h2
  obtain ⟨⟨hhold, hcov⟩, hres⟩ := h2
  have hres := List.any_eq_false.1 (ifs_nil hres) _ hA
  simp only [unresolved, Bool.or_eq_true, not_or, Bool.not_eq_true', Bool.not_eq_false] at hres
  have hres := hres.1
  -- the fix and its attestation
  have hres' : ((view s root).adopted && (view s root).fix.isSome && (view s root).rereported.isEmpty &&
      (view s root).fixAttestation.any (·.stance == .fixed)) = true := hres
  simp only [Bool.and_eq_true] at hres'
  obtain ⟨⟨⟨_, hfix⟩, hrr⟩, hatt⟩ := hres'
  obtain ⟨f, hf⟩ := Option.isSome_iff_exists.1 hfix
  have hfixDef : (view s root).fix = if (view s root).adopted then (latest (·.seq) (fixEvents members)).filter (·.cycle.isSome) else none := rfl
  rw [hf, had, if_pos rfl] at hfixDef
  obtain ⟨hlat, hcyc⟩ := Option.filter_eq_some_iff.1 hfixDef.symm
  obtain ⟨hfm, hmax⟩ := latest_spec _ _ _ hlat
  obtain ⟨y, hy, hfy⟩ := List.mem_flatMap.1 hfm
  obtain ⟨hyM, hyA⟩ := List.mem_filter.1 hy
  have hyS : y ∈ s.findings := (List.mem_filter.1 hyM).1
  have fy := hi.fok y hyS
  obtain ⟨hle, E, hE, hEon, hEq, d, c, hEa, hEc, hEd⟩ := fy.fix f hfy
  have hdn : y.disposition ≠ none := fun hn => by rw [fy.fixNone hn] at hfy; simp at hfy
  obtain ⟨z, hz, hzq⟩ := fy.fixLast hdn
  have hzle := hmax z (List.mem_flatMap.2 ⟨y, hy, hz⟩)
  have hdisp : y.disposition = some d := hEd (by omega)
  have hd : d = .adopted := by
    have : y.accepted = true := hyA
    rw [Finding.accepted, hdisp] at this
    revert this; cases d <;> simp [Disp.dismissal]
  subst hd
  obtain ⟨c', rfl⟩ := Option.isSome_iff_exists.1 (hEc hcyc)
  -- the fix is later than the report
  have hrrDef : (view s root).rereported = match (view s root).fix with
    | some f => live.filter (fun x => decide (x.r.seq > f.seq)) | none => [] := rfl
  rw [hf] at hrrDef
  have hxle : e.seq ≤ E.seq := by
    have h0 : live.filter (fun x => decide (x.r.seq > f.seq)) = [] := hrrDef.symm.trans (List.isEmpty_iff.1 hrr)
    have := List.filter_eq_nil_iff.1 h0 R hlive
    have : ¬ (x.seq > f.seq) := by simpa [R, mkRep] using this
    omega
  have hlt : e.seq < E.seq := by
    obtain ⟨t, ht⟩ := hEa
    refine hi.lt_of_le he hE hxle ?_ ?_ ?_
    · rw [ht]; rcases hrep with ⟨_, _, _, _, h⟩ | ⟨_, _, _, _, h⟩ <;> rw [h] <;> simp
    · rintro ⟨_, _, _, _, _, h'⟩; rcases hrep with ⟨_, _, _, _, h⟩ | ⟨_, _, _, _, h⟩ <;> rw [h] at h' <;> simp at h'
    · rintro ⟨_, _, _, _, _, h'⟩; rw [ht] at h'; simp at h'
  refine ⟨E, hE, ⟨c', hEa⟩, .inr ⟨y, hyM, hEon.symm⟩, hlt, ?_, ?_⟩
  · have hattDef : (view s root).fixAttestation = match (view s root).fix with
      | some f => latest (·.seq) ((attEvents root members).filter fun a =>
          a.stance.aboutFix && !a.superseded && !(authorsOf members).contains a.lane && decide (a.seq > f.seq))
      | none => none := rfl
    rw [hf] at hattDef
    cases ha : (view s root).fixAttestation with
    | none => rw [ha] at hatt; simp at hatt
    | some a =>
      rw [ha] at hatt hattDef
      have hst : a.stance = .fixed := by simpa using hatt
      obtain ⟨ham, _⟩ := latest_spec _ _ _ hattDef.symm
      obtain ⟨ham, hap⟩ := List.mem_filter.1 ham
      simp only [Bool.and_eq_true, Bool.not_eq_true', decide_eq_true_eq] at hap
      have key : ∃ w ∈ s.findings, InDefect s root w.id ∧ a ∈ w.atts := by
        rcases List.mem_append.1 ham with h | h
        · obtain ⟨w, hw, haw⟩ := List.mem_flatMap.1 h
          have hw := (List.mem_filter.1 hw).1
          exact ⟨w, (List.mem_filter.1 hw).1, .inr ⟨w, hw, rfl⟩, haw⟩
        · split at h
          · simp at h
          · exact ⟨root, hroot, .inl rfl, (List.mem_filter.1 h).1⟩
      obtain ⟨w, hw, hdef, haw⟩ := key
      obtain ⟨A, hA, hon, hq, hat⟩ := (hi.fok w hw).att a haw hap.1.1.1
      refine ⟨A, hA, a.lane, hst ▸ hat, hon ▸ hdef, by omega, ?_⟩
      simpa using hap.1.2
  -- the blind review
  · cases hconv : s.cfg.convergence with
    | false => exact .inr (.inl rfl)
    | true =>
      have hhold := List.any_eq_false.1 ((Bool.and_eq_false_imp.1 (ifs_nil hhold)) hconv) _ hA
      have hcov := List.any_eq_false.1 ((Bool.and_eq_false_imp.1 (ifs_nil hcov)) hconv) _ hA
      have hhold : holding s (view s root) = false := by simpa using hhold
      have hcov : uncovered s (view s root) = false := by
        have h : ¬ ((uncovered s (view s root) && !holding s (view s root)) = true) := hcov
        rw [hhold] at h
        simpa using h
      by_cases hlate : (view s root).late = true
      · right; right; left
        have hl : (s.cfg.diff && (view s root).severity == some .major && (view s root).resolved &&
            (if live.isEmpty then reps else live).all (·.outside)) = true := hlate
        have hle : live.isEmpty = false := hnd
        rw [hle] at hl
        simp only [Bool.and_eq_true, beq_iff_eq, hs, Option.some.injEq] at hl
        obtain ⟨⟨⟨h1, h2⟩, _⟩, h4⟩ := hl
        subst h2
        refine ⟨h1, ?_, ?_⟩
        · revert hrank hsev; cases sev <;> simp [Sev.rank, Sev.mustFix]
        · have := List.all_eq_true.1 h4 R hlive
          simp only [R, mkRep, Bool.and_eq_true] at this
          exact this.1.1
      by_cases hrel : releasable s (view s root) = true
      · right; right; right
        simp only [releasable, endsOpen, Bool.and_eq_true, decide_eq_true_eq] at hrel
        exact ⟨⟨hrel.1.1.1.1.1, hrel.1.1.1.2, hrel.1.1.2⟩, hrel.1.2⟩
      left
      have hland : (view s root).fixLanded = true := by simp only [View.fixLanded, hrr, hfix, Bool.and_self]
      have hconf : (view s root).confirmed = true := by
        simp only [uncovered, hland] at hcov
        simpa [hlate, hrel] using hcov
      have hconf : (view s root).fix.any (fun f => (reviewTargets s).any (fun t => decide (t > f.seq))) = true := hconf
      rw [hf] at hconf
      simp only [Option.any_some, List.any_eq_true, decide_eq_true_eq] at hconf
      obtain ⟨t, ht, hgt⟩ := hconf
      simp only [reviewTargets, List.mem_flatMap, List.mem_filterMap, List.mem_filter] at ht
      obtain ⟨l, ⟨hl, hlv⟩, w, ⟨hw, hok⟩, hwt⟩ := ht
      obtain ⟨⟨D, hD, hDd, hDq⟩, V, hV, hVr, hVq⟩ := hi.res l hl w hw (by simpa using hok) t hwt
      exact ⟨l, hl, hlv, D, hD, hDd, by omega, V, hV, by rw [hDq]; exact hVr, by omega⟩

/-! ### The theorem over event sequences -/

theorem gate_never_open_on_open_must_fix (es : List Event) (extra : Bool)
    (hopen : gateOpen (run es).st extra = true) (hc : (run es).st.cfg.consensus = true)
    (e : Entry) (he : e ∈ (run es).log) (sev : Sev) (hrep : e.reports sev) (hsev : sev.mustFix = true) :
    ∃ m ∈ (run es).st.findings, m.id = e.on ∧ ∃ x ∈ m.reports, x.seq = e.seq ∧ x.sev = sev ∧
      let root := rootOf (run es).st.findings m
      Dismissed (run es) e m ∨
      Confirmed (run es) e root (fun t => ReviewedSince (run es) t ∨
        (run es).st.cfg.convergence = false ∨
        ((run es).st.cfg.diff = true ∧ sev = .major ∧ x.outsideTag = true) ∨
        (LastCycle (run es).st ∧ (view (run es).st root).newNow = true)) ∨
      ((run es).st.cfg.monotonic = true ∧ sev = .major ∧ (view (run es).st root).capped.isSome = true) ∨
      ((run es).st.cfg.variantScope = true ∧ root.variant ≠ (run es).st.variant ∧ (x.variant <|> m.variant) ≠ (run es).st.variant) :=
  gate_sound (run_inv es) hopen hc he hrep hsev

/-- The headline, with every documented exemption switched off by its precondition: in a plan review (consensus rule,
one artifact, confirmation on) that is not in the last cycle its cap allows, an OPEN gate means every CRITICAL ever
reported (each report on its own) was dismissed after it, or fixed after it, attested FIXED after the fix by a non-author, and
reviewed by a voting lane pointed at a revision declared after the fix. -/
theorem critical_confirmed (es : List Event) (extra : Bool)
    (hopen : gateOpen (run es).st extra = true) (hc : (run es).st.cfg.consensus = true)
    (hv : (run es).st.cfg.variantScope = false) (hk : (run es).st.cfg.convergence = true) (hl : ¬ LastCycle (run es).st)
    (e : Entry) (he : e ∈ (run es).log) (hrep : e.reports .critical) :
    ∃ m ∈ (run es).st.findings, m.id = e.on ∧
      (Dismissed (run es) e m ∨ Confirmed (run es) e (rootOf (run es).st.findings m) (ReviewedSince (run es))) := by
  obtain ⟨m, hm, hid, x, _, _, _, h⟩ := gate_never_open_on_open_must_fix es extra hopen hc e he _ hrep rfl
  refine ⟨m, hm, hid, ?_⟩
  rcases h with h | ⟨f, h1, h2, h3, h4, h5, h6⟩ | h | h
  · exact .inl h
  · rcases h6 with h6 | h6 | h6 | h6
    · exact .inr ⟨f, h1, h2, h3, h4, h5, h6⟩
    · rw [hk] at h6; simp at h6
    · simp at h6
    · exact absurd h6.1 hl
  · simp at h
  · rw [hv] at h; simp at h

/-- The log is the input: its events are a sub-list of `es` (the rest were refused or touch no ledger record), in the
same order, and every report the ledger accepted is in it. -/
theorem log_sublist (es : List Event) : ((run es).log.map (·.ev)).Sublist es := by
  have hstep : ∀ r ev, ((step r ev).log.map (·.ev)).Sublist (r.log.map (·.ev) ++ [ev]) := by
    intro r ev
    have keep : (r.log.map (·.ev)).Sublist (r.log.map (·.ev) ++ [ev]) := List.sublist_append_left _ _
    cases ev <;> simp only [step] <;> (repeat' split) <;>
      first
      | exact keep
      | (simp only [List.map_append, List.map_cons, List.map_nil, List.map_map]; exact List.Sublist.refl _)
  have : ∀ (es : List Event) (r : Run), ((es.foldl step r).log.map (·.ev)).Sublist (r.log.map (·.ev) ++ es) := by
    intro es
    induction es with
    | nil => intro r; simp
    | cons e es ih =>
      intro r
      refine (ih (step r e)).trans ?_
      have := (hstep r e).append_right es
      simpa using this
  simpa [run, empty] using this es empty

theorem log_stamps_increase (es : List Event) : (run es).log.Pairwise Ord := (run_inv es).ord

/-- No `ledger_add` is lost: a `report` event is always in the log. -/
theorem report_logged (es₁ es₂ : List Event) (lane : Option Nat) (sev : Sev) (o : Bool) (k : Kinds) (c : Int) :
    ∃ e ∈ (run (es₁ ++ .report lane sev o k c :: es₂)).log, e.ev = .report lane sev o k c := by
  have keepS : ∀ (r : Run) (ev x : Event), (∃ e ∈ r.log, e.ev = x) → ∃ e ∈ (step r ev).log, e.ev = x := by
    intro r ev x ⟨e, he, hx⟩
    cases ev <;> simp only [step] <;> (repeat' split) <;>
      first
      | exact ⟨e, he, hx⟩
      | exact ⟨e, List.mem_append_left _ he, hx⟩
      | exact ⟨e.carry _, List.mem_append_left _ (List.mem_map_of_mem he), hx⟩
  have keep : ∀ (es : List Event) (r : Run) (x : Event), (∃ e ∈ r.log, e.ev = x) → ∃ e ∈ (es.foldl step r).log, e.ev = x := by
    intro es
    induction es with
    | nil => intro r x h; exact h
    | cons a es ih => intro r x h; exact ih _ _ (keepS r a x h)
  rw [run, List.foldl_append, List.foldl_cons]
  exact keep _ _ _ ⟨_, List.mem_append_right _ (List.mem_singleton.2 rfl), rfl⟩

end Gate

#print axioms Gate.gate_never_open_on_open_must_fix
#print axioms Gate.critical_confirmed
#print axioms Gate.log_sublist
#print axioms Gate.report_logged
