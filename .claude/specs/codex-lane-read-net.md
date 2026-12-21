# Codex read-only lanes: read-only filesystem with network, not the no-network sandbox
> Status: APPROVED by user on 2026-12-21

## Goal
Codex lanes that run read-only (plan review, verify, cross-exam, attest, calibration, `review`: every codex-companion call with `readOnly`) must be able to read everything (files anywhere, network, the OrbStack Docker socket, gh, Jira/Atlassian, Slack via agent-slack, Sentry, ssh) and write no files. Today they run in Codex's `read-only` sandbox, which in codex-cli 0.179.0 also blocks network and unix sockets, so attesters cannot take runtime receipts (seen 2026-12-21 in the draft-review-gate run in claude-mods). Every companion's read-only mode also tells the lane in its prompt to write nothing anywhere, over the network included. Executor (write-capable and full-access) lanes are unchanged.

## Project state
- Work: existing. A change to the companions that ship in plugins/spec-workflow today.
- What exists that the change must fit:
  - `codex-companion.mjs` `runCodex` maps `readOnly` to `--sandbox read-only` (fresh) or `--config sandbox_mode="read-only"` (resume) (verified: plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs:247-255).
  - `runCodexRex` (lanes inside Rex: the interactive `codex` TUI) maps it to `--config sandbox_mode=...` with `--ask-for-approval never` (verified: same file 474-481).
  - The `review` subcommand always runs `readOnly: true` (verified: same file 593-603). The review prompt's hard rule says "The sandbox denies every write" (verified: same file 187).
  - The tracker builds every non-executor Codex lane as `node <companion> task --read-only ...`: assign_task (verified: review-tracker/server/review-tracker.mjs:2259), attest (verified: review-tracker/server/impl.mjs:8555), calibration (verified: review-tracker/server/calibration/calibrate-executor-guidance.mjs:53). They need no change.
  - Other companions' read-only modes:
    - claude: `--permission-mode plan` plus Edit/Write/NotebookEdit denied (verified: companions/claude/2.1.0/scripts/claude-companion.mjs:27, 252-257).
    - muse, grok, agy: a seatbelt profile `(allow default)(deny file-write*)` with temp and state dirs writable (verified: companions/_shared/read-only-sandbox.mjs:40-58), plus per-CLI deny flags.
  - Shared companion helpers live in `companions/_shared/` (companion-core.mjs and others).
  - Test pinning today's argv: review-tracker/test/test-rex.sh:130 expects `sandbox_mode="read-only" never`.
  - Releases bump marketplace.json, the four plugin.json files, the README notes and the server version together (verified: commit 00993ea2 file list).
- Limits:
  - Executor lanes (workspace-write, `--full-access`) keep their exact argv.
  - The tracker's lane commands and the `task --read-only` CLI surface stay as they are.
  - Lanes must never pick up `~/.codex/config.toml`'s `sandbox_mode = "danger-full-access"` by accident. Full access happens only through the deliberate fallback (AC-3), which is logged.
  - No `git checkout` in the shared checkout; work stays on branch `feat/codex-lane-read-net`.

## Fact base
- Codebase: spec-workflow (this repo), plugins/spec-workflow/review-tracker/companions.
- Research (verified), probes on codex-cli 0.179.0, 2026-12-21:
  - The profile flags are `-c 'permissions.lane.filesystem={":root"="read"}' -c 'permissions.lane.network.enabled=true' -c 'default_permissions="lane"'`. `codex exec` has no `-P` flag; `default_permissions` selects the profile.
  - Under `codex exec`:
    - With `-c sandbox_mode="read-only"` and no `--sandbox` flag, the banner reads `sandbox: read-only (network access enabled)`. curl to api.github.com returns 200, the gh CLI is authenticated, the OrbStack socket `/_ping` answers OK, `docker ps` works, and `touch` in cwd and in /tmp gives "Operation not permitted".
    - The same holds under `codex exec resume <id>`.
  - Under the interactive TUI with `--config` flags and `--ask-for-approval never` (the Rex path): gh=200, socket OK, `touch` denied.
  - Under `codex sandbox`: ssh to git@github.com authenticates and agent-slack auth is valid. sentry runs but warns that it cannot write its local cache DB.
  - Precedence:
    - The `--sandbox read-only` CLI flag overrides the profile: network gives 000 and the socket rc=7.
    - The profile overrides `-c sandbox_mode="read-only"`, so keeping that config next to the profile is a fallback if the profile is dropped.
  - Errors:
    - An undefined profile name is a hard error under `codex sandbox` ("default_permissions refers to undefined profile").
    - `default_permissions` without a `[permissions]` table is a hard error under `codex exec`, before any model call.
  - Baseline: plain `read-only` gives gh=000 and socket rc=7.
  - No `unix_sockets` rule is needed for the Docker socket.
  - MCP: under the profile with approvals never, a call to an MCP tool without annotations was refused ("MCP tool call requires approval, but approval policy is never").
  - The Claude read-only lane (via claude-companion, plan mode) already reaches api.github.com (200), the OrbStack socket (OK) and the gh CLI, and refuses a `touch`.
- Research (unverified): muse, grok and agy read-only lanes reach the network and sockets (inferred from `(allow default)` in read-only-sandbox.mjs; not probed live).
- User (Sid, this interview): see Locked decisions.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | Codex's `readOnly` maps to the permission profile inside codex-companion, on all three launch paths (exec, exec resume, Rex TUI). No `--sandbox` flag; `-c sandbox_mode="read-only"` stays next to the profile flags. | 1-2 | Smallest change. Every tracker command already passes `--read-only`. |
| 2 | Every companion's read-only mode adds one shared prompt rule: read anything (files, network, Docker socket, gh, Jira, Slack, Sentry, ssh), write nothing anywhere. That covers files, POST/PUT/PATCH/DELETE calls, docker run/rm/exec/volume/build, sending messages, ssh commands that change remote state, and MCP write tools. Sandboxes of claude, muse, grok and agy are unchanged. | 2 | "Codex profile + rule in all" |
| 3 | Network writes are guarded by the prompt rule only. Execpolicy rules are not used. The residual goes in the known-issues file. | 1 | Execpolicy rules only load from ~/.codex/rules (every Codex session) and prefix rules are easy to get around. |
| 4 | If the Codex CLI rejects the profile, the companion reruns the lane once with `danger-full-access`, with the prompt rule kept, and writes one stderr line saying it fell back. The check is a preflight `codex sandbox <profile flags> -- true` (no model call), cached per companion process, so headless and Rex decide the same way. | 2 | The stake is Codex staying blocked; full access is acceptable. |
| 5 | Zero writable roots. The lane's answer reaches the tracker through the companion process, which runs outside the sandbox (stdout redirect, Rex notify run by codex itself). | probe | The probes showed writes are not needed. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Companion maps `--read-only` to the profile | One file. `--read-only` now means "no file writes, network on" for Codex, which matches what the other companions already do. | chosen | 1-2 |
| New companion flag `--read-net`, tracker switched to it | Clearer name, but touches assign_task, attest, calibration and their tests for no behaviour gain. | rejected | 1 |
| Always `danger-full-access` plus the prompt rule | Simplest, but drops the file-write guard that the profile gives for free. | rejected (kept only as the fallback) | 2 |
| Global execpolicy rules for network writes | Affects every Codex session, including executors and Sid's own; easy to get around. | rejected | 1 |

## Unconfirmed assumptions
- Muse, grok and agy read-only lanes reach network and sockets (inferred from their seatbelt profile; not probed live). This doesn't block anything: their sandboxes are out of scope.

## Assumptions
```assumptions
A-1:
  claim: "The installed codex CLI accepts the read-only-filesystem + network permission profile via -c default_permissions"
  check: "codex sandbox -c 'sandbox_mode=\"read-only\"' -c 'permissions.lane.filesystem={\":root\"=\"read\"}' -c 'permissions.lane.network.enabled=true' -c 'default_permissions=\"lane\"' -- true"
```

## Acceptance criteria
AC-1: A read-only Codex lane is launched with the profile on every path. Run with a fake codex CLI that records its argv:
- `task --read-only` (fresh) and `review` spawn `codex exec` with `--config sandbox_mode="read-only"`, the three profile configs and no `--sandbox` argument.
- `task --read-only --resume-last` spawns `codex exec resume <id>` with the same configs.
- runCodexRex spawns `codex` with the same configs and `--ask-for-approval never`.

This fails on today's code, which passes `--sandbox read-only` or `sandbox_mode` alone.
```contract
ac: AC-1
requires:
  R1: "the companion runs with readOnly (task --read-only, or the review subcommand)"
  R2: "the profile preflight succeeds"
ensures:
  E1: "fresh exec argv has no --sandbox flag and contains sandbox_mode=\"read-only\", permissions.<p>.filesystem={\":root\"=\"read\"}, permissions.<p>.network.enabled=true and default_permissions=\"<p>\""
  E2: "exec resume argv contains the same four configs"
  E3: "the Rex (interactive) argv contains the same four configs and --ask-for-approval never"
invariants:
  I1: "no read-only argv contains danger-full-access while the preflight succeeds"
assumes:
  - A-1
```

AC-2: Executor lanes are unchanged. `task` without `--read-only` still spawns with `--sandbox workspace-write`, and `task --full-access` still spawns with `--sandbox danger-full-access`, on exec, resume and Rex, with no profile configs. A regression check: it passes today and must still pass.
```contract
ac: AC-2
requires:
  R1: "the companion runs task without --read-only, or with --full-access"
ensures:
  E1: "the argv sandbox setting is workspace-write or danger-full-access exactly as before, with no permissions.* or default_permissions config"
invariants:
  I1: "executor argv is byte-identical to the previous release for the same inputs"
```

AC-3: Profile rejection falls back to full access once. When the preflight `codex sandbox <profile flags> -- true` exits non-zero (a fake codex that rejects it), the read-only lane runs with `danger-full-access` and no profile configs. The prompt still carries the AC-4 rule, and stderr has one line naming the fallback and the preflight's error. When the preflight succeeds, no fallback happens. The preflight runs at most once per companion process. This fails today: there is no preflight and no fallback.
```contract
ac: AC-3
requires:
  R1: "a read-only Codex lane starts"
  R2: "the preflight exits non-zero"
ensures:
  E1: "the lane is spawned with danger-full-access and without profile configs"
  E2: "stderr contains one fallback line naming the preflight error"
  E3: "the lane prompt still contains the read-only rule"
invariants:
  I1: "a successful preflight never leads to danger-full-access for a read-only lane"
```

AC-4: Every companion's read-only mode carries the write-nothing rule. For codex, claude, muse, grok and agy, a read-only `task` (and codex's `review`) sends a prompt containing one shared rule text from `companions/_shared`. The rule says reads are allowed (files, network, Docker socket, gh, Jira, Slack, Sentry, ssh) and writes are forbidden everywhere: files, POST/PUT/PATCH/DELETE, docker run/rm/exec/volume/build, sending messages, remote state changes, MCP write tools. A write-capable task's prompt does not contain it. Codex's review-prompt line "The sandbox denies every write" stays true and also points at the rule. Verified per companion with its fake CLI capturing the prompt. This fails today: no companion has the rule.
```contract
ac: AC-4
requires:
  R1: "a companion runs in read-only mode"
ensures:
  E1: "the prompt passed to the CLI contains the shared read-only rule text"
  E2: "a write-capable task prompt does not contain it"
invariants:
  I1: "the rule text has one source in companions/_shared"
```

AC-5: Release. spec-workflow and review-tracker versions are bumped the way commit 00993ea2 did. README notes say read-only Codex lanes now read the network and the Docker socket and write no files, and give the fallback. test-rex.sh's pinned argv is updated. mod-doctor reports no new problems. This is a review and release check.
```contract
ac: AC-5
requires:
  R1: "AC-1 to AC-4 are done"
ensures:
  E1: "plugin versions and README notes are updated consistently across marketplace.json and the plugin.json files"
  E2: "mod-doctor reports no new problem for spec-workflow"
verify: {E1: review, E2: review}
```

## Receipts (run once, by hand)
- R-1: A real read-only Codex lane through the companion (`task --read-only`, gpt-6.2-sol low) runs `curl api.github.com`, the OrbStack socket `/_ping`, `gh api user` and `touch ./x`: 200, OK, ok, and "Operation not permitted". Run once headless and once in Rex.

## Stakes
- Never acceptable: a Codex non-executor lane still cannot read the network, the Docker socket or remote services, so attesters and reviewers can't do their job. Also never acceptable: an executor lane loses write access.
- Routine scale and workflow: Sid's machine, codex-cli 0.179.0; a few read-only lanes per plan review and per build wave, in Rex and headless.
- Acceptable to ship and fix later:
  - A read-only lane writes over the network despite the prompt rule (gh POST, docker run, a Slack send).
  - A read-only lane runs with full access after the fallback.
  - A CLI that wants to write its own cache (sentry's local DB) warns or fails.
  - muse, grok or agy behave differently from what their seatbelt profile suggests.

## Non-goals
- Changing the sandboxes of the claude, muse, grok or agy companions.
- Changing tracker command builders, the `task --read-only` flag, or executor lanes.
- Enforcing "no network writes" mechanically (execpolicy, proxies, MCP annotations).
- The PR-review rule "Read-only: no network calls to production or any shared environment" (prompts.mjs:240) stays. It is a deliberate rule for reviewing someone else's PR.

## Open items
None

## Ambiguity
Score 0%, threshold 10% (source: default). Weight changes: none.

## Challenge mode
Simplifier (round 1 options: companion-only mapping as the smallest version; round 2: "always full access" offered as an even smaller option and kept only as the fallback).
