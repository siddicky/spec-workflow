# Prune old rotated logs
> Status: APPROVED by user on 2026-12-09

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a file on hold, or a file that is not a rotated log, is deleted.
- Routine scale and workflow: a few hundred rotated files per directory, run every night by cron.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Prune.** Add `prune` in `src/prune.mjs`, export it from `src/index.mjs`, and add the command in `bin/logrot.mjs`, as the spec's AC-1 to AC-7 describe, with tests in `test/prune.test.mjs`.
   Depends on: none
   Builds on: `src/files.mjs`, `src/naming.mjs`, `src/manifest.mjs`, `src/errors.mjs`, `bin/logrot.mjs`
   Files: `src/prune.mjs`, `src/index.mjs`, `src/files.mjs`, `src/manifest.mjs`, `bin/logrot.mjs`, `test/prune.test.mjs`, `README.md`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/prune.test.mjs` |
| AC-2 | 1 | [new] `node --test test/prune.test.mjs` |
| AC-3 | 1 | [new] `node --test test/prune.test.mjs` |
| AC-4 | 1 | [new] `node --test test/prune.test.mjs` |
| AC-5 | 1 | [new] `node --test test/prune.test.mjs` |
| AC-6 | 1 | [new] `node --test test/prune.test.mjs` |
| AC-7 | 1 | [new] `node --test test/prune.test.mjs` |

## Verification
- `node --test test/rotate.test.mjs`
- `node --test test/cli.test.mjs`
