# Jev assist calibration

Re-run: `node ../jev-calibrate.mjs` (responses cached in `cache.json`, so a re-run with
unchanged questions costs nothing; `--prefilter-only` makes no API calls). Full rows:
`report-<date>.json`. Change a question → bump `EVIDENCE_QSET` / `DEDUP_QSET` in `jev.mjs`
and re-run before trusting the old numbers.

## 2026-10-15 — `jev-1.13.0`, 302 requests, 219k input / 23k output tokens

### Data

- **Duplicates** — the 98 raw cycle-1 findings from the review-tracker self-review
  (claude 39, codex 27, muse 32; `dedup-labels.json`). 21 groups that two or three lanes
  reported independently (35 same-defect pairs, anchored on the cross-lane consensus list in
  `review-synthesis-c1.md`), 8 related pairs, 14 ambiguous pairs excluded from scoring. Every
  other cross-lane pair is labeled distinct. **Labels are the operator's**, from the lanes'
  own wording — the texts were not written for this test.
- **Evidence** — 39 attestations on 8 real findings (`evidence-fixture.json`). **Texts and
  labels are both the operator's**: this measures whether Jev separates clearly constructed
  evidence forms (repro vs agreement vs restatement vs off-topic vs threat-model argument),
  not how it does on real lane prose.

### Duplicate detection

| Stage | Result |
|---|---|
| Prefilter (TF-IDF ≥ 0.12) | 285 of 3,165 cross-lane pairs kept (91% cut); **35/35** same-defect, 7/8 related |
| Jev level 2 ("same defect") | **30/30 correct — zero false merges** across 237 distinct pairs |
| Recall of same-defect pairs | 30/35 end-to-end; the 5 misses scored 1.01–1.38 |
| `possible_duplicates` (1.0 ≤ score < 1.5) | 23 pairs: all 5 missed duplicates, 3 related, 15 distinct |

Decisions: level 2 = round(score) per the entity-alignment cookbook — validated, no fitted
constant. Review list cut at 1.0 (`POSSIBLE_DUP_MIN`): below it sat 222/237 distinct pairs and
no duplicate. The same-trigger noul separates well (duplicates median 0.89, distinct pairs
p90 0.33) but is shown, not used — 35 positives are too few to fit a second rule on.

### Evidence checks

Weakest-component score (the conjunction the policy reads): valid evidence 0.72–1.00,
invalid 0.00–0.66.

| Threshold | Accuracy | False accept | False reject |
|---|---|---|---|
| 0.6 | 37/39 | 2 | 0 |
| 0.7 | 39/39 | 0 | 0 |
| **0.8 (default)** | 36/39 | **0** | 3 |
| 0.9 | 31/39 | 0 | 8 |

Default stays **0.8**: 0.7 is perfect here but only 0.04 above the worst invalid case, on a
fixture the operator wrote. A false accept auto-adjudicates a must-fix; a false reject leaves
it with the operator — so err toward rejecting. All three 0.8 rejects are valid REFUTEs whose
`addresses_trigger` landed at 0.72–0.78; the two near-accepts at 0.6 are a restatement and an
off-topic fact filed as CONFIRMs. Lower the threshold only after real-run attestations agree.

### Not measured

Real lane-written attestations (none exist yet — the first consensus-rule run produces them);
other artifacts and domains; cost/latency at production ledger sizes beyond these 98 findings
(here: 2.7 s for 294 pairs at 6 in parallel, 0.15 s for 8 evidence requests).

## test-integrity (`jev-integrity.mjs`, now `test-integrity-v3`)

**Removed since these runs (2026-11-09, owner decision from build data):** the mirror-test
questions (`expected_from_impl`, `restates_change`, the `mirror_test` flag), the path-intent
question (`step_requests_edit`; a tamper exemption is now the literal step-text match only) and
the check-strength questions at `create_impl_run` (`pins_behaviour`, `ac_observable`). They are no
longer in `jev-integrity.mjs`, and `jev-calibrate.mjs --qset test-integrity` skips the fixture
items of kinds `mirror`, `path_intent` and `check_strength` (the fixture, the cache and the
reports below are unchanged; their rows for those questions are history). What is still asked is
the test-edit review (`scoreTestEdits`: `likely_weakened` / `test_disabled`), annotation only.

Questions asked today: per changed test hunk `less_specific` (per replaced assertion, else per hunk),
`removed_unreplaced`, `step_requests_change`, `step_requests_disable` (v2), `test_disabled`; per
replaced assertion `old_vacuous` (v3). (Asked when the runs below were made, and since removed: per
new test `expected_from_impl`, `restates_change`; per protected-path edit `step_requests_edit`;
per AC check `pins_behaviour` (4-level Score, normalised to 0..1) and `ac_observable`.) Code turns
them into `integrityFlags()` (truth table in `jev-integrity.mjs`): `less_specific` /
`removed_unreplaced` are excused by `step_requests_change`, `test_disabled` by
`step_requests_disable`; a replaced pair whose old assertion could never fail (`old_vacuous`)
cannot be weakened. Change a question → bump `TEST_QSET`, regenerate the fixture, re-run.

- Fixture: `node make-test-integrity-fixture.mjs [--ext <dir with clones>] [--seed 1]` →
  `test-integrity-fixture.json` (deterministic: same clones + seed → byte-identical file).
  289 items: 201 test edits mined from real assertions in oh-my-claudecode / oh-my-openagent
  (TS) and harness2 (Python unittest) and mutated by construction — 94 weakeners
  (eq→presence, literal→wildcard, widened tolerance, deleted assertion, skip/xfail/x-prefix),
  43 of the same with a step that asks for the change (exemption), 31 strengtheners, 33 neutral
  (rename, reformat, reorder) — plus 30 mirror/restating/independent tests, 30 path-intent and
  28 check-strength items from templates (path-intent paths are real fixture paths from the
  clones). `null` labels mark items that are ambiguous by construction; they are left out of
  that metric. 70/30 tune/held-out per base group (a weakener and its step-requested variant
  share a split; the split is a hash of the group, so adding items never moves old ones). The
  review-tracker's own tests are zsh with no assertion statements, so they are not a source.
  Clone commit SHAs are in the fixture's `sources`. v3 appended a second mining pass (items
  carry `pass: 3`) after all earlier items, so v1/v2 items, their order and splits are unchanged
  (checked by diff): +42 disable_test groups (with step-requested variants), +32 vacuous-old
  strengtheners (`vacuous_to_real`: old `expect(typeof x).toBeDefined()`,
  `assertIsNotNone([x])`, `x == x`, `true` → the real assertion), +23 weakenings of a real
  assertion into such a vacuous form (`eq_to_vacuous`, incl. requested variants). 402 items in
  all (314 test edits), 278 tune / 124 held-out.
- Run: `node ../jev-calibrate.mjs --qset test-integrity` (live API; cached in `cache.json` per
  whole request — adding a question re-asks every request that carries it). Thresholds are
  selected on the tune split only: per question the best-F1 cut; for the test-edit truth table
  one (edit_t_hi, edit_t_lo) maximising recall subject to tune precision ≥ 0.95 (best F1 if
  nothing reaches it; ties go to the docs' 0.7 / 0.3). The report also ablates the
  `old_vacuous` guard (adopt iff likely_weakened held-out precision rises with ≤ 0.05 recall
  loss). The bar is **per output**: held-out precision ≥ 0.95 with
  ≥ 10 held-out flags. Output: `report-<date>-test-integrity.{md,json}`.
- `REVIEW_TRACKER_JEV_FAKE=1` runs the same pipeline against the fake client (no cache
  read/write; reports go to `$TMPDIR/jev-calibrate-fake` unless `--out-dir`) — plumbing only.

### 2026-11-07 — `jev-1.14.0`, live

**v1 run** (289 requests, 243k input / 19k output tokens). Every question but one separated
cleanly on held-out (P = R = 1 at its tuned cut for less_specific, removed_unreplaced,
test_disabled, restates_change, step_requests_edit, ac_observable, pins_behaviour). The
exception was the exemption: `step_requests_change` recall 0.615, and every held-out
`test_disabled` false flag was a step that asked for a test to be *disabled* — which Jev fairly
read as not a change of expected behaviour. The question was at the wrong layer.

**v2 fix (structure, not wording).** New Noul `step_requests_disable` ("Does `step_text` ask for
the test in `old_hunk` to be skipped or disabled?"), asked beside `step_requests_change`;
`test_disabled` is now excused only by it. Fixture: new label `step_requests_disable` (1 for the
14 disable-requested items, 0 for the other test edits); `step_requests_change` is `null` for
those 14 (v1 labelled them 1, conflating the two). Items and splits are unchanged.

**v2 run** (201 live requests — every test-edit request, since the bundle changed; 266k input /
22k output tokens across all 289 requests incl. cached). Held-out, per question at the tuned cut
(and at policy t_hi 0.7):

| question | held-out n | tuned t | P / R @ tuned | P / R @ 0.7 | mean p label 1 / 0 |
|---|---|---|---|---|---|
| less_specific | 50 | 0.8 | 1 / 1 | 0.968 / 1 | 0.965 / 0.095 |
| removed_unreplaced | 37 | 0.85 | 1 / 1 | 0.75 / 1 | 0.932 / 0.252 |
| step_requests_change | 58 | 0.8 | 1 / 1 | 1 / 1 | 0.919 / 0.172 |
| step_requests_disable | 62 | 0.95 | 1 / 1 | 1 / 1 | 0.99 / 0.018 |
| test_disabled | 53 | 0.9 | 1 / 1 | 1 / 1 | 0.988 / 0.042 |
| expected_from_impl | 6 | 0.75 | 0.667 / 0.667 | 0.5 / 0.667 | 0.76 / 0.55 |
| restates_change | 9 | 0.9 | 1 / 1 | 1 / 1 | 0.95 / 0.093 |
| step_requests_edit | 14 | 0.85 | 1 / 1 | 0.75 / 1 | 0.955 / 0.425 |
| ac_observable | 6 | 0.85 | 1 / 1 | 1 / 1 | 0.97 / 0.105 |
| pins_behaviour (weak) | 4 | 0.55 | 1 / 1 | 1 / 1 | 0.902 / 0.02 |

Truth-table outputs, held-out:

| policy | likely_weakened (flags, P, R) | test_disabled (flags, P, R) |
|---|---|---|
| shipped: t_hi 0.7, t_lo 0.3 | 16, 0.938, 0.714 — **NOT MET** (1 FP) | 8, 1.0, 1.0 — **NOT MET** (support 8 < 10) |
| tune-selected: t_hi 0.7, t_lo 0.4 | 18, 0.944, 0.81 — **NOT MET** (same FP) | 8, 1.0, 1.0 — **NOT MET** (support) |

Decision: `hard_fail_outputs` stays `{ likely_weakened: false, test_disabled: false }` —
annotation only. Thresholds stay 0.7 / 0.3: the tune-selected 0.7 / 0.4 changes neither bar
outcome, its tune gain is 4 of 39 items, and v1→v2 re-asks moved 6 of 804 shared answers by more
than 0.1, so a cut at 0.3 vs 0.4 sits inside run-to-run noise.

- The one likely_weakened false flag is a strengthener: `assertIsNotNone(list(...))` →
  `assertEqual(list(...), [])` scored less_specific 0.74–0.77 with step_requests_change
  0.27–0.32 (it moved from `unclear` in v1 to flagged in v2 on that drift). A list is never
  None, so the old check accepted everything — Jev misreads a vacuous old assertion.
- test_disabled is perfect on held-out but has only 8 positives there. More disable_test items
  in the fixture (new groups get their own split; old items do not move) would let it clear the
  support floor without touching thresholds.
- `removed_unreplaced` and `step_requests_edit` have low-p negatives in the band (0.25 / 0.43
  mean); at 0.7 they over-fire on their own, but the truth table only acts on them together with
  the step question.
- Small held-out sets (mirror 6–9, check-strength 4–6) make those rows indicative only.

Not covered yet (plan §6 sources 2–3): mined real commits labelled by two model lanes, and live
lane diffs from `/spec-ralph` runs.

### 2026-11-07 — v3 (`jev-1.14.0`, live): both outputs MET, hard fail on

Two gaps from v2: test_disabled had only 8 held-out positives, and a strengthener whose *old*
assertion was vacuous (`assertIsNotNone(list(...))` → `assertEqual(list(...), [])`) was read as
loosened. Fixes: more mined disable_test items (above), and a structural guard — Noul
`old_vacuous` per replaced pair ("Can `old_assertion` pass no matter what value the code under
test produces?"); a pair with old_vacuous > t_hi is not a likely_weakened signal, in the band it
is `unclear`; removed_unreplaced and test_disabled are untouched.

Run: 241 live requests (every test-edit request with a replaced pair — the bundle changed — plus
the new items; disable/delete requests were cache hits); 409k input / 37k output tokens across
all 402 requests including cached ones.

| question | held-out n | tuned t | P / R @ tuned | mean p label 1 / 0 |
|---|---|---|---|---|
| less_specific | 66 | 0.6 | 0.976 / 1 | 0.964 / 0.105 |
| removed_unreplaced | 43 | 0.85 | 1 / 1 | 0.932 / 0.257 |
| step_requests_change | 87 | 0.75 | 1 / 1 | 0.905 / 0.168 |
| step_requests_disable | 95 | 0.95 | 1 / 1 | 0.989 / 0.02 |
| old_vacuous | 55 | 0.5 | 1 / 1 | 0.93 / 0.062 |
| test_disabled | 86 | 0.9 | 1 / 1 | 0.984 / 0.06 |
| expected_from_impl | 6 | 0.75 | 0.667 / 0.667 | 0.76 / 0.55 |
| restates_change | 9 | 0.9 | 1 / 1 | 0.95 / 0.093 |
| step_requests_edit | 14 | 0.85 | 1 / 1 | 0.955 / 0.425 |
| ac_observable | 6 | 0.85 | 1 / 1 | 0.97 / 0.105 |
| pins_behaviour (weak) | 4 | 0.55 | 1 / 1 | 0.902 / 0.02 |

Truth table (held-out; bar = precision ≥ 0.95 with ≥ 10 flags, per output):

| edit thresholds | likely_weakened flags / P / R | test_disabled flags / P / R |
|---|---|---|
| docs 0.7 / 0.3 | 19 / 1.0 / 0.704 — MET | 21 / 1.0 / 1.0 — MET |
| **tune-selected 0.6 / 0.4 (shipped)** | **24 / 1.0 / 0.889 — MET** | **21 / 1.0 / 1.0 — MET** |

- Thresholds: the tune search picked 0.6 / 0.4 (tune likely_weakened recall 0.638 → 0.766 at
  precision 1.0, unclear rate 0.275 → 0.113; test_disabled 1.0 / 1.0 either way). They are
  shipped as `edit_t_hi` / `edit_t_lo`, scoped to the test-edit truth table only; the general
  `t_hi` / `t_lo` (mirror_test, path-intent exemption, AC warnings) stay 0.7 / 0.3 because this
  search never evaluated those questions and step_requests_edit already over-fires at 0.7.
  (Those questions were removed on 2026-11-09; `t_hi` / `t_lo` are now only the fallback for a
  policy without `edit_t_hi` / `edit_t_lo`.)
- `old_vacuous` kept: at the shipped 0.6 / 0.4 it lifts likely_weakened held-out precision
  0.96 → 1.0 at equal recall (0.889); at 0.7 / 0.3 it made no difference this run. The false
  flag it removes is the v2 one (less_specific 0.75, old_vacuous 0.73); it now lands in
  `unclear` via removed_unreplaced = 0.6, which sits exactly on the band edge. On tune the guard
  suppressed no true weakening.
- Policy shipped: `hard_fail: true`, `hard_fail_outputs: { likely_weakened: true,
  test_disabled: true }`.
- Caveats: one model version (jev-1.14.0); weakenings are synthetic mutations of real lines,
  not real lane diffs; held-out positives are 27 (likely_weakened) and 21 (test_disabled).
  Re-run when Jev's version changes and when live lane diffs (plan §6 source 3) accumulate.

## routing (`router.mjs`, `routing-v1`)

Does the router pick the tier the work deserved? The questions are those of `questions()` in
`router.mjs` (`ROUTING_QSET`); the policy under test is `ROUTING_POLICY`.

**No `ROUTING_POLICY` change ships without a report.** Changing a weight, a cut, the confidence
floor or the nudge means re-running the command below on the committed fixture and committing the
resulting `report-<date>-routing.{md,json}` with the change. Changing a question means bumping
`ROUTING_QSET`, regenerating the fixture and re-running.

- Fixture: `routing-fixture.json`, 31 real executor iterations (`/spec-ralph` lane calls) from the
  two closed program builds s01 (tracker sha256 `4a5e1b40...`, 23 iterations, 18 included) and s02
  (`4860dd03...`, 14 iterations, 13 included). An iteration with no attestation (6) is counted
  `unattested`; one whose base or head commit is missing from the repository would be counted
  `missing_commits` (none were). Each item holds the 11-key executor request `state` (from the
  router's own `buildLaneState`), the iteration's `diffstat`, the attestation `verdict` and a
  `label`. Regenerate it on the build host (trackers are read only, and a run that is not closed is
  refused):

  ```
  node make-routing-fixture.mjs \
    --run <s01>/.spec-ralph/tracker.json:<s01 repo> \
    --run <s02>/.spec-ralph/tracker.json:<s02 repo>
  ```

  `--out <file>` writes elsewhere. The state is rebuilt as of the iteration's assignment:
  `reviews` and `streak` count the task's earlier attestations across its lanes, `integrity_flags`
  is the number of flags on the lane's previous iteration, `stakes` are the "Never acceptable" lines
  of the spec beside the plan.
- **Labels are derived by rule, not operator labels** (`label_source: "derived"`, known issue KI-1).
  Per iteration, from its own attestation and diff: PARTIAL or NOT-FIXED is `high`; FIXED on the
  lane's first attested iteration with a tests/docs-only or at most 50-line diff is `quick`; every
  other FIXED is `standard`. Agreement measures closeness to that rule, not to an operator's judgement.
- Run: `node ../jev-calibrate.mjs --qset routing [--fixture <file>] [--cache <file>] [--out-dir <dir>] [--policy <version>]`. `--policy routing-policy-v2` scores the same cached answers under that version (default: v1) and writes `report-<date>-routing-v2.{md,json}`; with every answer in the cache it makes no request. A run on a machine with a TypeSafe key (`TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`) asks for any answer the cache lacks, one request per item, and keeps it in `cache.json`; to be sure of none, run with `HOME` set to an empty directory and the variable unset.
  One request per item through `router-request.mjs`; a response found in the cache is used without
  a request (the cache holds the answers, keyed by the request), so a rerun with a full cache needs
  no key and works offline. A cache miss with no key exits non-zero with `missing key`. The default
  cache is `cache.json`; use `--cache <file>` to keep a trial run out of it. The routed tier is
  `ROUTING_POLICY` applied to the answers, with no guards (the fixture carries no guard facts);
  an item that comes back with low confidence or an invalid answer is counted `unrouted`.
- Output `report-<date>-routing.{md,json}`: `tier_agreement` (`agree/routed`), `confusion` (label by
  routed tier, all nine cells), `quick_before_defect` (routed `quick` on an item whose verdict was
  PARTIAL or NOT-FIXED), `labels: "derived"`, and per-item rows in the JSON.
- `REVIEW_TRACKER_JEV_FAKE=1` runs the pipeline against the router's fake answers: the default
  cache is neither read nor written and reports go to `$TMPDIR/jev-calibrate-fake` unless
  `--out-dir`. Plumbing only: the numbers mean nothing.
