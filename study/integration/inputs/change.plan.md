# Warn on a one-sided check written as `if ... fi`
> Status: APPROVED by user on 2026-12-28

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a warning removed from a command that had one before.
- Routine scale and workflow: a few claim checks per build.
- Acceptable to ship and fix later: other one-sided shapes, such as a script file.

## Steps
1. **Recognise the `if` shape.** Extend `oneSided` as the spec's AC-1 to AC-3 describe, add the test file and update the known issue.
   Depends on: none
   Builds on: `plugins/spec-workflow/review-tracker/server/orbstack.mjs`
   Files: `plugins/spec-workflow/review-tracker/server/orbstack.mjs`, `plugins/spec-workflow/review-tracker/test/one-sided-check.test.mjs`, `plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test plugins/spec-workflow/review-tracker/test/one-sided-check.test.mjs` |
| AC-2 | 1 | [new] `node --test plugins/spec-workflow/review-tracker/test/one-sided-check.test.mjs` |
| AC-3 | 1 | [new] `node --test plugins/spec-workflow/review-tracker/test/one-sided-check.test.mjs` |

## Verification
- `node --check plugins/spec-workflow/review-tracker/server/orbstack.mjs`
