# Bound the build review loop
> Status: APPROVED by user on 2026-12-05

## Goal
Stop a spec-ralph build from iterating without end on reviewer edge cases. Build i-96bfa22d (preflight-lifecycle) is paused in wave 3. T-3 and T-12 each returned after 5 iterations with every kept reproduction passing, while each Codex attestation added 1-3 new cited reproductions that the tracker keeps as must-pass checks. Give the tracker two ways out: an EDGE reproduction is filed as a note, and the operator can accept a task on a recorded ruling. Fix the three tracker bugs that also blocked this build (stale lane base, stale Stakes, vendored node_modules left uncommitted). The paused build can then resume with the change.

## Project state
- Work: existing. A change to the review-tracker plugin that ships today.
- What exists that the change must fit:
  - Kept versus filed reproductions are decided only by citation: `reproCiteProblem` and `reproContract`, `plugins/spec-workflow/review-tracker/server/impl.mjs:1291-1335`. Blocks are stored by `storeRepros`, called from `record_lane_attest` at `impl.mjs:5703-5716`.
  - Notes-only acceptance closes a task done when every block was filed: `impl.mjs:5719-5725`.
  - The attester prompt's REPRO/CITES format: `impl.mjs:1258` and `impl.mjs:1344-1348`.
  - Stakes for citation are read once at creation, `stakes: reproCite ? stakesLines(planText) : []` at `impl.mjs:3624` (also `:3086`). `stakesLines` parses the plan's `## Stakes` at `impl.mjs:1285-1288`.
  - `resolve_task` kinds are landed_by, superseded_by, on_base and waived. Waived drops the task's checks, and its branch never merges: tool description `impl.mjs:7496`.
  - A returned task's new lane starts from `task.last_branch`: `impl.mjs:4901`, set at `:5308` and `:5738`.
  - The lane commit excludes `**/node_modules/**`: `bin/lane-iter.mjs:31-37`, used at `:1028`.
  - The repo vendors server dependencies by committing `server/node_modules` (613 tracked files at the base).
- Limits:
  - Runs created before this change must keep working. Tracker state without the new fields is valid.
  - Reproductions already kept as checks stay checks.
  - No change to gate-finding realism or to the wave gate.
  - The running build picks the change up only after a Claude Code session restart (the MCP server reloads).

## Fact base
- Codebase: `plugins/spec-workflow/review-tracker` (server/impl.mjs, bin/lane-iter.mjs, tests under test/).
- Research (verified):
  - Citation gate and contract: verified `server/impl.mjs:1285-1335`.
  - Notes-only close: verified `server/impl.mjs:5719-5725`.
  - Stakes are stored at creation only when citations are on: verified `server/impl.mjs:3085-3086` and `:3623-3624`. Run i-96bfa22d stored `stakes: []` and `repro_cite: true`, yet today's `stakesLines` returns 5 lines for its plan. The stored value is stale; the parser is not wrong today.
  - New lane base: verified `server/impl.mjs:4893-4901`.
  - Commit excludes: verified `bin/lane-iter.mjs:31-37`.
- Research (unverified): None.
- User: in build i-96bfa22d the operator asked twice to ship T-3 and file the rest. The tracker had no way to do that (waived discards the branch).

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | Scope: (a) realism filter, (b) operator-accept, bugs 1-3. Bugs 4 (no .git in container receipts) and 5 (TAP reporter needed for `# fail 0`) are not in scope. | 1 | These five blocked this build; 4 and 5 have workarounds |
| 2 | The attester rates each REPRO block `REALISM: EXPECTED` or `REALISM: EDGE`, judged against the plan's Stakes and routine scale. EDGE is filed as a note. A missing or unparseable line counts as EXPECTED. A block citing STAKES is always kept. | 1 | Same realism rule gate findings already use; keeps real defects |
| 3 | `resolve_task` gets kind `accepted` with the operator's words. The task lands: its latest lane branch merges at the next wave like a done task. Its verified passing reproductions stay as regression checks. Its open ones become notes offered as known issues. Usable on runs created before the change. | 1 | The operator's ruling had no tool to land on |
| 4 | `accepted` is refused unless the lane's latest recorded iteration passed every plan check (AC checks, pins, runtime receipts) on its head. Only reviewer reproductions may be open. | 2 | Never land code that fails its own plan |
| 5 | A returned task's new lane merges the current integration head into the continued branch before the executor runs. The diff base is the integration head. A conflict is left in the worktree for the executor to resolve first, as merge-conflict lanes do. | 2 | The diff otherwise shows earlier merges as deletions (bug 1) |
| 6 | The realism filter and the Stakes re-read apply to attestations assigned after the change, on existing runs too. Stakes are read from the plan text at attest time (the plan is hash-locked). | 2 | The paused build must benefit |
| 7 | The lane commit includes files under a `node_modules` directory when HEAD already tracks files under that same directory (vendored). Other `node_modules` stay excluded. | assumed | Matches how the repo vendors (`server/node_modules` is tracked) |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Per-task ceiling on kept reproductions | No model judgment, but it also cuts off real EXPECTED defects past the limit | Rejected | 1 |
| Attester REALISM line plus a ceiling | Two mechanisms to explain and test for one problem | Rejected | 1 |
| Operator-accept on any ruling, failing checks included | Lands code that fails its own plan checks | Rejected | 2 |
| New lane from the integration head, cherry-picking the old branch | Cleaner diff, but more conflicts on long branches and rewritten history | Rejected | 2 |
| Apply only to new builds | i-96bfa22d would have to restart from scratch | Rejected | 1, 2 |

## Unconfirmed assumptions
- Decision 7 (vendored node_modules detection by tracked files at HEAD) was not asked; it follows the repo's convention.
- A task accepted on a ruling reads `done` with `resolution.kind: accepted` everywhere the tracker treats a done task as landed (routing, dependents, merge).

## Acceptance criteria
AC-1 A PARTIAL attestation whose REPRO block cites an AC or pin and carries `REALISM: EDGE` (with trigger and signal) files the block as a note, not a kept check. When no other block is kept or malformed, the task closes done through the notes-only path and the answer lists the note under `accepted_on_notes`. Fails today: the block is stored as a check.
AC-2 A REPRO block with `REALISM: EXPECTED`, no REALISM line, or an unparseable one is kept as a check exactly as today. A block that cites STAKES is kept even when it says EDGE.
AC-3 The attester prompt asks for one `REALISM:` line per REPRO block, defines EXPECTED and EDGE against the plan's Stakes and routine scale, and asks for a trigger and a production signal on EDGE. An EDGE note carries them into the report's known-issue offer. Fails today: no REALISM line is requested or parsed.
AC-4 `resolve_task {kind: "accepted", reason}` on a returned task (or an active one whose lane is interrupted, checking or attesting after `reset_lane`) whose latest lane iteration passed every plan check:
  - marks the task done with `resolution.kind: "accepted"`, the operator's words and the head SHA;
  - the next `assign_wave_merge` merges that lane branch;
  - its verified reproductions that passed become merge regression checks;
  - its other reproductions become notes in the report's known-issue offer;
  - its dependents can route.
  Fails today: the kind does not exist.
AC-5 `accepted` is refused, naming the reason, when the reason text is empty, the latest iteration failed any plan check (AC check, pin or runtime receipt), the task has no lane iteration, or a lane is still running.
AC-6 AC-1, AC-4 and AC-8 hold on a tracker state created before this change (a fixture without the new fields).
AC-7 A returned task's next lane merges the current integration head into its continued branch before the executor runs. The iteration's diff base is the integration head, and its changed-file list shows no file deleted that was only added by an earlier merge. On a conflict, the worktree is left mid-merge and the executor prompt says to resolve it first. Fails today: the lane starts from the old branch with the wave base as diff base.
AC-8 The reproduction contract reads Stakes lines from the plan text at attest time. On a run whose stored `stakes` is `[]`, a block citing STAKES with words from a Stakes line is kept. Fails today: it is filed with "the plan has no Stakes lines".
AC-9 A lane iteration that adds files under a `node_modules` directory that HEAD already tracks commits them. Files under an untracked `node_modules` stay out of the commit. Fails today: every `node_modules` path is excluded.
AC-10 Ordinary path unchanged: a FIXED attestation closes the task, an EXPECTED kept reproduction becomes a check, and the existing review-tracker test suite passes.

## Stakes
- Never acceptable:
  - Operator-accept landing a branch whose plan checks failed on its head.
  - A block that cites STAKES being dropped as EDGE.
  - Any change that runs a check on the host the plan did not declare.
- Routine scale and workflow: one operator; builds of about 10 tasks over a few waves; 0-5 REPRO blocks per attestation; operator-accept used rarely, after a task returns.
- Acceptable to ship and fix later:
  - An attester rating a real defect EDGE: it shows up as a note in the known-issue offer.
  - An auto-merge conflict handed to the executor.
  - Bugs 4 and 5.

## Non-goals
- Container receipts with a `.git` checkout (bug 4) and the TAP reporter default (bug 5).
- A ceiling on reproductions.
- Any change to gate-finding realism, consensus or the wave gate.
- Changing reproductions already kept on existing runs.

## Open items
None.

## Ambiguity
Score 5%, threshold 10% (source: default). Weight changes: none.

## Challenge mode
None ran.
