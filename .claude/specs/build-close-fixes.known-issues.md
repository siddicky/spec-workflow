# Known issues: a finished build can close as complete

Limits of the plan for `.claude/specs/build-close-fixes.md` that its review found and that ship as they are. Review run `r-5c7d9765-2e9f-484d-8266-57468ea29ddc`.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-006 | With the hold policy `auto_policy`, a later review that was asked about an earlier flag answers `EARLIER ...: PROBLEM`, or uses the word flag in its reason, and also rates a deviation from the plan. The tracker then calls the review unclear, and the task waits or, on its last try, is returned. Too strict, no wrong pass. | A plan hold whose reason says that the attestation's PLAN, FLAG or ATTEST lines cannot be read cleanly. | `autoPlanReading` leaves out the EARLIER lines that were asked for. | open |
