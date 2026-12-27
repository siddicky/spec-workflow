# Dispatcher fixes from the review notes
> Status: APPROVED by user on 2026-12-11

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: an event that disappears without being delivered or listed in the dead letters.
- Routine scale and workflow: a few hundred endpoints, a run every few seconds, attempts that take up to 30 seconds.
- Acceptable to ship and fix later: the wording of `reason` in the dead letters.

## Steps
1. **Dispatcher repairs.** Check each note in `docs/review-notes.md` against the spec's AC-1 to AC-6, repair the ones that are defects, and leave the rest. Tests in `test/review-fixes.test.mjs`.
   Depends on: none
   Builds on: `src/dispatcher.mjs`, `src/queue.mjs`, `src/schedule.mjs`
   Files: `src/dispatcher.mjs`, `src/queue.mjs`, `src/schedule.mjs`, `test/review-fixes.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/review-fixes.test.mjs` |
| AC-2 | 1 | [new] `node --test test/review-fixes.test.mjs` |
| AC-3 | 1 | [new] `node --test test/review-fixes.test.mjs` |
| AC-4 | 1 | [new] `node --test test/review-fixes.test.mjs` |
| AC-5 | 1 | [new] `node --test test/review-fixes.test.mjs` |
| AC-6 | 1 | [new] `node --test test/review-fixes.test.mjs` |

## Verification
- `node --test test/dispatcher.test.mjs`
