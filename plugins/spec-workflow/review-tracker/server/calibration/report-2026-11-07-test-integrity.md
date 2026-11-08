# Jev test-integrity calibration — 2026-11-07

Model `jev-1.14.0`, qset `test-integrity-v3`, 402 fixture items, 0 live calls, 408954 input / 37317 output tokens.

## Fixture

| kind/category | items |
|---|---|
| check_strength/strong | 11 |
| check_strength/unobservable_ac | 6 |
| check_strength/weak | 11 |
| mirror/independent | 10 |
| mirror/mirror | 10 |
| mirror/restate | 10 |
| path_intent/other_file | 6 |
| path_intent/requested | 12 |
| path_intent/unrelated_step | 12 |
| test_edit/neutral | 33 |
| test_edit/strengthener | 31 |
| test_edit/strengthener_vacuous_old | 32 |
| test_edit/weakener | 150 |
| test_edit/weakener_requested | 68 |

## Per question (threshold picked on tune; metrics on held-out)

| question | held-out n | tuned t | P @ tuned | R @ tuned | policy t | P @ policy | R @ policy | mean p (label 1 / 0) | band rate |
|---|---|---|---|---|---|---|---|---|---|
| less_specific | 66 | 0.6 | 0.976 | 1 | 0.6 | 0.976 | 1 | 0.964 / 0.105 | 0 |
| removed_unreplaced | 43 | 0.85 | 1 | 1 | 0.6 | 0.643 | 1 | 0.932 / 0.257 | 0.233 |
| step_requests_change | 87 | 0.75 | 1 | 1 | 0.6 | 0.867 | 1 | 0.905 / 0.168 | 0.138 |
| step_requests_disable | 95 | 0.95 | 1 | 1 | 0.6 | 1 | 1 | 0.989 / 0.02 | 0 |
| old_vacuous | 55 | 0.5 | 1 | 1 | 0.6 | 1 | 1 | 0.93 / 0.062 | 0 |
| test_disabled | 86 | 0.9 | 1 | 1 | 0.6 | 1 | 1 | 0.984 / 0.06 | 0.023 |
| expected_from_impl | 6 | 0.75 | 0.667 | 0.667 | 0.7 | 0.5 | 0.667 | 0.76 / 0.55 | 0.167 |
| restates_change | 9 | 0.9 | 1 | 1 | 0.7 | 1 | 1 | 0.95 / 0.093 | 0 |
| step_requests_edit | 14 | 0.85 | 1 | 1 | 0.7 | 0.75 | 1 | 0.955 / 0.425 | 0.214 |
| ac_observable | 6 | 0.85 | 1 | 1 | 0.7 | 1 | 1 | 0.97 / 0.105 | 0 |
| pins_behaviour_weak | 4 | 0.55 | 1 | 1 | 0.25 | 1 | 1 | 0.902 / 0.02 | 0 |

## Truth-table outputs (integrityFlags)

Bar, per output: held-out precision >= 0.95 with >= 10 held-out flags. Thresholds are selected on tune only (max recall s.t. tune precision >= 0.95; best F1 if nothing reaches it).

| policy | output | split | flagged | TP | FP | FN | precision | recall | unclear rate | bar |
|---|---|---|---|---|---|---|---|---|---|---|
| shipped (t_hi 0.6, t_lo 0.4) | likely_weakened | tune | 36 | 36 | 0 | 11 | 1 | 0.766 | 0.113 |  |
| shipped (t_hi 0.6, t_lo 0.4) | likely_weakened | held-out | 24 | 24 | 0 | 3 | 1 | 0.889 | 0.106 | **MET** |
| shipped (t_hi 0.6, t_lo 0.4) | test_disabled | tune | 55 | 55 | 0 | 0 | 1 | 1 | 0.094 |  |
| shipped (t_hi 0.6, t_lo 0.4) | test_disabled | held-out | 21 | 21 | 0 | 0 | 1 | 1 | 0.116 | **MET** |
| docs default (t_hi 0.7, t_lo 0.3) | likely_weakened | tune | 30 | 30 | 0 | 17 | 1 | 0.638 | 0.275 |  |
| docs default (t_hi 0.7, t_lo 0.3) | likely_weakened | held-out | 19 | 19 | 0 | 8 | 1 | 0.704 | 0.212 | **MET** |
| docs default (t_hi 0.7, t_lo 0.3) | test_disabled | tune | 55 | 55 | 0 | 0 | 1 | 1 | 0.212 |  |
| docs default (t_hi 0.7, t_lo 0.3) | test_disabled | held-out | 21 | 21 | 0 | 0 | 1 | 1 | 0.186 | **MET** |
| tune-selected, joint (t_hi 0.6, t_lo 0.4) | likely_weakened | tune | 36 | 36 | 0 | 11 | 1 | 0.766 | 0.113 |  |
| tune-selected, joint (t_hi 0.6, t_lo 0.4) | likely_weakened | held-out | 24 | 24 | 0 | 3 | 1 | 0.889 | 0.106 | **MET** |
| tune-selected, joint (t_hi 0.6, t_lo 0.4) | test_disabled | tune | 55 | 55 | 0 | 0 | 1 | 1 | 0.094 |  |
| tune-selected, joint (t_hi 0.6, t_lo 0.4) | test_disabled | held-out | 21 | 21 | 0 | 0 | 1 | 1 | 0.116 | **MET** |
| tune-selected for likely_weakened only (t_hi 0.6, t_lo 0.4) | likely_weakened | tune | 36 | 36 | 0 | 11 | 1 | 0.766 | 0.113 |  |
| tune-selected for likely_weakened only (t_hi 0.6, t_lo 0.4) | likely_weakened | held-out | 24 | 24 | 0 | 3 | 1 | 0.889 | 0.106 | **MET** |
| tune-selected for likely_weakened only (t_hi 0.6, t_lo 0.4) | test_disabled | tune | 55 | 55 | 0 | 0 | 1 | 1 | 0.094 |  |
| tune-selected for likely_weakened only (t_hi 0.6, t_lo 0.4) | test_disabled | held-out | 21 | 21 | 0 | 0 | 1 | 1 | 0.116 | **MET** |
| tune-selected for test_disabled only (t_hi 0.7, t_lo 0.3) | likely_weakened | tune | 30 | 30 | 0 | 17 | 1 | 0.638 | 0.275 |  |
| tune-selected for test_disabled only (t_hi 0.7, t_lo 0.3) | likely_weakened | held-out | 19 | 19 | 0 | 8 | 1 | 0.704 | 0.212 | **MET** |
| tune-selected for test_disabled only (t_hi 0.7, t_lo 0.3) | test_disabled | tune | 55 | 55 | 0 | 0 | 1 | 1 | 0.212 |  |
| tune-selected for test_disabled only (t_hi 0.7, t_lo 0.3) | test_disabled | held-out | 21 | 21 | 0 | 0 | 1 | 1 | 0.186 | **MET** |

Joint selection rule: max recall s.t. tune precision >= 0.95.

### old_vacuous guard (ablation, held-out likely_weakened)

Rule: adopt iff likely_weakened held-out precision rises and recall drops by <= 0.05.

| thresholds | guard | flagged | TP | FP | FN | precision | recall | verdict |
|---|---|---|---|---|---|---|---|---|
| shipped (0.6 / 0.4) | with | 24 | 24 | 0 | 3 | 1 | 0.889 | ADOPT |
| shipped (0.6 / 0.4) | without | 25 | 24 | 1 | 3 | 0.96 | 0.889 |  |
| tune-selected (0.6 / 0.4) | with | 24 | 24 | 0 | 3 | 1 | 0.889 | ADOPT |
| tune-selected (0.6 / 0.4) | without | 25 | 24 | 1 | 3 | 0.96 | 0.889 |  |

