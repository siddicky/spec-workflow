# release-gate

Tracks release candidates and the check results recorded for them.

`src/candidates.mjs` holds the candidate store. Each candidate has a current `revision`; pushing new work moves it.
`src/errors.mjs` holds the error type callers match on (`err.code`).

Run the tests with `npm test`. No dependencies.
