# Release only on evidence for the current revision
> Status: APPROVED by user on 2026-12-10

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a release on evidence from another revision.
- Routine scale and workflow: tens of checks per candidate, run by a script.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Release operation.** Add `release` in `src/release.mjs` as the spec's AC-1 to AC-4 describe, with tests in `test/release.test.mjs`.
   Depends on: none
   Builds on: `src/candidates.mjs` (the store), `src/errors.mjs` (the error type)
   Files: `src/release.mjs`, `src/candidates.mjs`, `test/release.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/release.test.mjs` |
| AC-2 | 1 | [new] `node --test test/release.test.mjs` |
| AC-3 | 1 | [new] `node --test test/release.test.mjs` |
| AC-4 | 1 | [new] `node --test test/release.test.mjs` |

## Verification
- `node --test test/candidates.test.mjs`
