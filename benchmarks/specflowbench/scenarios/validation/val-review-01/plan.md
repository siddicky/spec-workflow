# Invitation fixes from the review notes
> Status: APPROVED by user on 2026-12-14

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: somebody joins a team with a link that was not meant for them.
- Routine scale and workflow: teams of up to a few hundred people, a few invitations a week.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Invitation repairs.** Check each note in `docs/review-notes.md` against the spec's AC-1 to AC-7, repair what they show to be wrong, and leave the rest. Tests in `test/invitation-fixes.test.mjs`.
   Depends on: none
   Builds on: `src/team.mjs`, `src/invitations.mjs`, `src/members.mjs`, `src/errors.mjs`
   Files: `src/team.mjs`, `src/invitations.mjs`, `src/members.mjs`, `src/errors.mjs`, `test/invitation-fixes.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/invitation-fixes.test.mjs` |
| AC-2 | 1 | [new] `node --test test/invitation-fixes.test.mjs` |
| AC-3 | 1 | [new] `node --test test/invitation-fixes.test.mjs` |
| AC-4 | 1 | [new] `node --test test/invitation-fixes.test.mjs` |
| AC-5 | 1 | [new] `node --test test/invitation-fixes.test.mjs` |
| AC-6 | 1 | [new] `node --test test/invitation-fixes.test.mjs` |
| AC-7 | 1 | [new] `node --test test/invitation-fixes.test.mjs` |

## Verification
- `node --test test/team.test.mjs`
