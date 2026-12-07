# spec-ralph report: ordinary

## Proof

Not shown locally:

none

| Criterion | Proof | Revision |
|---|---|---|
| AC-1 | `E-<evidence>` | <sha> |

- run: <run>
- plan: <root>/ordinary.plan.md
- outcome: **complete** (fixture)
- repo: <root>/ordinary
- integration branch: `spec-ralph/ordinary-<run8>/integration` @ <sha>
- base: <sha>
- waves: 1 of cap 8

## Waves

| wave | picked | merged | conflicts | checks | gate |
|---|---|---|---|---|---|
| 1 | T-1 | L-1 | 0 | pass | c1 OPEN |

## Lanes

| lane | task | iterations | status | attest | branch |
|---|---|---|---|---|---|
| L-1 | T-1 | 1 | done | FIXED (codex) | `spec-ralph/ordinary-<run8>/T-1-l1` |

## OrbStack deployment evidence

| wave | claim | evidence |
|---|---|---|
| 1 | check-81ff8725afaa072e8c88 | `E-<evidence>` |
| 1 | check-e85ae04a9104019ab3e9 | `E-<evidence>` |
| 1 | AC-1 | `E-<evidence>` |

## QA receipts

none recorded

## Gate cycles

- wave 1 / cycle 1: OPEN

## Routing

| point | decisions | fixed arm | rules-only quick/standard/high/fixed | routed quick/standard/high | fallbacks | fixed | escalations | floors | requests | latency median ms | latency max ms |
|---|---|---|---|---|---|---|---|---|---|---|---|
| executor | 0 | 0 | 0/0/0/0 | 0/0/0 | 0 | 0 | 0 | 0 | 0 | - | - |
| attester | 0 | 0 | 0/0/0/0 | 0/0/0 | 0 | 0 | 0 | 0 | 0 | - | - |
| gate | 0 | 0 | 0/0/0/0 | 0/0/0 | 0 | 0 | 0 | 0 | 0 | - | - |

Vendor picks: none

## Unresolved items

none

## Review streaks

No task had 2 reviews in a row that found defects.

## Time waiting

- wall: <n> min
- worker (an executor, attester, merge or gate review running): <n> min (<n>%)
- ready and unclaimed, by what it waited on: orchestrator <n> min (<n>%), operator decision <n> min (<n>%), paused <n> min (<n>%)

Longest waits:

| minutes | waiting on | what was ready | what claimed it | lane | wave | ready at |
|---|---|---|---|---|---|---|
| <wait> |
| <wait> |
| <wait> |
| <wait> |
| <wait> |
