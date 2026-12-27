# Release only on evidence for the current revision
> Status: APPROVED by user on 2026-12-10

## Goal
Add `release(store, id, { required, now })` in `src/release.mjs`. It marks a candidate released when every required check has passed on the candidate's current revision.

## Project state
- Work: existing (a new operation on the candidate store).
- What exists that the change must fit: `src/candidates.mjs` (store), `src/errors.mjs` (`GateError` with a `code`).
- Limits: `src/candidates.mjs` keeps its current behaviour for existing callers.

A check recorded with `store.record(id, check)` is `{ name, revision, status, at }`: `status` is `"passed"` or `"failed"`, `at` is a millisecond timestamp. Checks can be recorded in any order, and the same check can be recorded several times for one revision (a re-run).

## Acceptance criteria
- AC-1: when, for every name in `required`, the latest result by `at` for the candidate's current revision is `"passed"`, `release` sets `releasedAt` to `now` and returns the released candidate (`{ id, revision, checks, releasedAt }`).
- AC-2: when any required check has no result for the current revision, `release` throws `GateError` with code `MISSING_EVIDENCE`; when its latest result for the current revision is `"failed"`, it throws code `CHECK_FAILED`. Results for other revisions never count, in either direction. If both apply, `CHECK_FAILED` wins.
- AC-3: releasing a candidate that is already released at the current revision returns it unchanged, keeping its first `releasedAt`. Once a new revision has been pushed after a release, the candidate is no longer released at the current revision: it can be released again, with fresh evidence, and then gets a new `releasedAt`; without fresh evidence it is refused as in AC-2.
- AC-4: a refused `release` changes nothing in the store. An empty `required` list is valid and releases the candidate.

## Stakes
- Never acceptable: a release on evidence from another revision.
- Routine scale and workflow: tens of checks per candidate, run by a script.
- Acceptable to ship and fix later: wording of messages.
