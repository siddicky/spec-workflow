# Plan: Codex read-only lanes: read-only filesystem with network
> Status: APPROVED by user on 2026-12-21 (override: gate HELD at cap 1; F-001..F-008 fixed in plan text, FIXED attestations refused for lack of OrbStack receipts)

Spec: `.claude/specs/codex-lane-read-net.md` (APPROVED by user on 2026-12-21). Mode: light (one Codex verify lane, one cycle).

## Context
In codex-cli 0.179.0, Codex's `read-only` sandbox blocks network and unix sockets as well as writes. Every non-executor Codex lane (plan review, gate verify, cross-exam, attest, calibration) is launched as `codex-companion task --read-only`, or through the `review` subcommand, so these lanes cannot reach gh, the OrbStack Docker socket, Jira, Slack or Sentry. Attesters therefore cannot take runtime receipts.

A Codex permission profile gives a read-only filesystem with network on. It was verified live on 2026-12-21 under `codex exec`, `codex exec resume`, the interactive TUI and `codex sandbox` (spec Fact base).

The change lives in the companions only. The tracker's lane commands stay as they are.

- **Step 1** adds one shared "read anything, write nothing anywhere" rule to every companion's read-only prompts.
- **Step 2** maps Codex's `readOnly` to the profile, adds a preflight with a one-time fallback to full access, and releases.

Profile flags (the profile name is fixed: `spec-lane-read`):
`--config sandbox_mode="read-only" --config permissions.spec-lane-read.filesystem={":root"="read"} --config permissions.spec-lane-read.network.enabled=true --config default_permissions="spec-lane-read"`

There is never a `--sandbox` argument: the CLI flag overrides the profile (probe: gh=000 with the flag present).

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | origin/main | 372f91514d61e24483116921d1c20c0f85c057f4 |

origin/main is one commit ahead of the worktree's base (00993ea2), and that commit only changes `openwiki/`, so the code is identical. All citations are at 00993ea2.

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| codex CLI (local binary, 0.179.0) | in service | Sid, 2026-12-21 (task brief): lanes run on codex 0.179.0; "Codex remains blocked and is unable to perform the needed tasks" is the failure to fix | `codex --version` → codex-cli 0.179.0; probes in the spec Fact base | step 2, R-1 |
| OpenAI model backend (Codex models, gpt-6.2-sol) | in service | Sid, 2026-12-21 (interview): Go on the gpt-6.2-sol lane for this review | this review's lane ran on it (review-run/r-d0cecd2e…/c1/codex-a1.err telemetry) | R-1 only (tests use a fake CLI) |
| Rex (local terminal multiplexer, lane panes) | in service | Sid, 2026-12-21 (task brief): lanes run in Rex panes | this session runs in Rex; the review lane opened block 01a29811-51f5… | P-1.4 runs with test-rex.sh's fake rex, so only R-1's Rex half needs real Rex |
| GitHub API and the gh CLI | in service | Sid, 2026-12-21 (task brief): lanes must reach gh | probe: curl api.github.com 200 and `gh api user` OK (spec Fact base) | R-1 only |
| OrbStack Docker socket (~/.orbstack/run/docker.sock) | in service | Sid, 2026-12-21 (task brief): lanes need the OrbStack socket for receipts | probe: `/_ping` OK (spec Fact base) | R-1 only |
| mod-doctor (~/Projects/claude-mods/mod-doctor, local) | in service | Sid, 2026-12-21 (task brief): "run mod-doctor after plugin edits" | `mods.json` registers spec-workflow at ~/Projects/spec-workflow/plugins/spec-workflow; `--config` takes another registry file (bin/mod-doctor.mjs:22) | P-5.2 |

The automated checks use fake CLIs and need none of these.

## Stakes
- Never acceptable: a Codex non-executor lane still cannot read the network, the Docker socket or remote services, so attesters and reviewers can't do their job. Also never acceptable: an executor lane loses write access.
- Routine scale and workflow: Sid's machine, codex-cli 0.179.0; a few read-only lanes per plan review and per build wave, in Rex and headless.
- Acceptable to ship and fix later:
  - A read-only lane writes over the network despite the prompt rule (gh POST, docker run, a Slack send).
  - A read-only lane runs with full access after the fallback.
  - A CLI that wants to write its own cache (sentry's local DB) warns or fails.
  - muse, grok or agy behave differently from what their seatbelt profile suggests.

## Steps

### Step 1: one shared read-only rule, added to every companion's read-only prompts
Depends on: none
Files: `plugins/spec-workflow/review-tracker/companions/_shared/read-only-rule.mjs`, `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs`, `plugins/spec-workflow/review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs`, `plugins/spec-workflow/review-tracker/companions/muse/0.3.0/scripts/muse-companion.mjs`, `plugins/spec-workflow/review-tracker/companions/grok/0.3.0/scripts/grok-companion.mjs`, `plugins/spec-workflow/review-tracker/companions/agy/0.1.0/scripts/agy-companion.mjs`, `plugins/spec-workflow/review-tracker/test/read-only-rule.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs` (buildReviewPrompt 181-215, task handler 607-630); `plugins/spec-workflow/review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs` (buildReviewPrompt 201, task handler 565-590); `plugins/spec-workflow/review-tracker/companions/muse/0.3.0/scripts/muse-companion.mjs` (buildReviewPrompt 127, task handler 310-335); `plugins/spec-workflow/review-tracker/companions/grok/0.3.0/scripts/grok-companion.mjs` (buildReviewPrompt 132, task handler 362-387); `plugins/spec-workflow/review-tracker/companions/agy/0.1.0/scripts/agy-companion.mjs` (buildReviewPrompt 163, task handler 675-695); `plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs` (fake-CLI pattern, 17-40)

What to build:
- **The rule module.** Create `_shared/read-only-rule.mjs`. It exports `READ_ONLY_RULE`, a string that:
  - starts with the exact sentinel line `## Read-only lane rule`;
  - says the lane may read anything: files anywhere, the network, the Docker socket, gh, Jira/Atlassian, Slack, Sentry, ssh;
  - says, using these exact phrases (P-4.3 checks them): "Write nothing anywhere": no file create, edit, move or delete; no git commit, stash or reset; "no HTTP POST, PUT, PATCH or DELETE" (for example `gh api -X POST`); "no docker run, rm, exec, volume or build"; "send no messages"; "no ssh command that changes remote state"; "no MCP tool that writes";
  - says a refused write is a signal to stay read-only, not a reason to look for a workaround.
- **Where it goes.** Each of the five companions appends `"\n\n" + READ_ONLY_RULE` to:
  - the prompt of a `task` run whose `opts.readOnly` is true, including the `--resume-last` default text;
  - every prompt its `buildReviewPrompt` returns (the review subcommands are always read-only).
  
  A `task` without `--read-only` gets no rule.
- **The codex review-prompt hard rule** (codex-companion.mjs:187) is reworded so it holds under the full-access fallback too (F-009). It no longer says "the sandbox denies every write". It says: do not modify, create, move or delete any file and do not stage, commit, stash, reset or rebase; network reads are allowed; see the read-only lane rule below.
- **The test.** `test/read-only-rule.test.mjs` runs each companion against a fake CLI (pattern of companion-protocol.test.mjs: `<VENDOR>_BIN`, `REVIEW_TRACKER_REX=0`, a temp git repo; `COMPANION_NO_SANDBOX=1` and `GROK_COMPANION_NO_SANDBOX=1` for muse and grok). The fake writes everything it received (argv and stdin) to a file, and the test asserts on that file.

Acceptance condition: for each of codex, claude, muse, grok and agy, a `task --read-only` prompt that reaches the CLI contains `READ_ONLY_RULE` verbatim. The same `task` without `--read-only` does not contain the sentinel line.
Falsifying example: an implementation that adds the rule only to codex, or that adds it to write-capable tasks too, fails the test for the other vendors or for the write-capable case.

### Step 2: Codex read-only lanes run under the permission profile, with a preflight fallback; release
Depends on: step 1
Files: `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs`, `plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs`, `plugins/spec-workflow/review-tracker/test/test-rex.sh`, `plugins/spec-workflow/review-tracker/test/release.test.mjs`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`, `.claude-plugin/marketplace.json`, `plugins/spec-workflow/README.md`, plus every other test file that pins the old version strings `0.36.1`/`1.36.1` (find them with `grep -rln '0\.36\.1\|1\.36\.1' plugins/spec-workflow/review-tracker/test`; at 00993ea2 these are `plugins/spec-workflow/review-tracker/test/contract-docs.test.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-docs.test.mjs`, `plugins/spec-workflow/review-tracker/test/monotonic-review-tracker.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs`, `plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs`)
Builds on: `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs` (runCodex 247-262, runCodexLane 372, runCodexRex 474-485, review handler 575-605, task handler 607-640); `plugins/spec-workflow/review-tracker/test/test-rex.sh` (codex Rex argv check, 125-130); `plugins/spec-workflow/review-tracker/test/release.test.mjs` (version pins 85-100); `.claude-plugin/marketplace.json`; `plugins/spec-workflow/README.md`

What to build:
1. **The profile flags.** A constant `READ_ONLY_PROFILE_CONFIGS` holds the four `--config` values from Context, in that order.
2. **The preflight.** A function `profileUsable()` runs `CODEX_BIN sandbox <the four -c values> -- true` with `spawnSync` (timeout 15 s, no model call). It returns `{ok: true}` on exit 0, otherwise `{ok: false, error: <first stderr line, or "exit <code>", or the spawn error>}`. The result is memoized, so it runs at most once per companion process. Only read-only runs call it; executor runs never do.
3. **headless `runCodex`, fresh:** when `readOnly` is true and the preflight is ok, push `--config` with each profile value and no `--sandbox` argument. Otherwise keep today's code exactly: `--sandbox workspace-write` or `--sandbox danger-full-access`.
4. **`runCodex` resume** (`exec resume <id>`): when read-only and the preflight is ok, push the four profile configs in place of the single `sandbox_mode` config. Otherwise keep today's code.
5. **`runCodexRex`:** when read-only and the preflight is ok, push the four profile configs in place of `--config sandbox_mode="read-only"`. `--ask-for-approval never` and the rest of the argv stay.
6. **Fallback.** When read-only and the preflight is not ok:
   - all three paths use `danger-full-access` (fresh: `--sandbox danger-full-access`; resume and Rex: `--config sandbox_mode="danger-full-access"`) with no profile configs;
   - the companion writes exactly one stderr line: `codex-companion: permission profile unavailable (<error>); running this read-only lane with full access`;
   - the prompt still carries `READ_ONLY_RULE` (step 1).
7. **The `task` banner line** (codex-companion.mjs:621) says `read-only (profile: no file writes, network on)` or `read-only (fallback: full access)` instead of `read-only`.
8. **`test/codex-readonly-profile.test.mjs`.** It uses a fake `CODEX_BIN` (`#!/bin/sh`) that:
   - appends one JSON line `{"args": [...]}` per invocation to `$FAKE_LOG`;
   - for `sandbox` exits per `FAKE_PROFILE` (`ok` → 0; `reject` → 1 with stderr `Error: default_permissions requires a [permissions] table`). Its argv is logged like every other call, so the test can assert the preflight's exact arguments (P-3.3);
   - for `exec` prints the JSONL answer stream of companion-protocol.test.mjs:12-16 (thread.started, agent_message, turn.completed).
   
   It runs with `REVIEW_TRACKER_REX=0` and a temp state dir, and asserts the pins of AC-1 to AC-3 below.
9. **`test/test-rex.sh`.** The fake codex in that script answers `sandbox` with exit 0. The check at line 130 becomes P-1.4. A new check covers P-2.2: run a codex `task` without `--read-only` in Rex, and its argv still has `--config sandbox_mode="workspace-write"` and no profile configs.
10. **Release.**
    - Bump spec-workflow to `0.37.0` in the four plugin.json files and marketplace.json, and `SERVER_VERSION` to `1.37.0` in review-tracker.mjs.
    - Update `release.test.mjs` and every other test pinning `0.36.1`/`1.36.1` the way commit 00993ea2 did. `release.test.mjs` also asserts the README note (P-5.1).
    - Add a `plugins/spec-workflow/README.md` release note: read-only Codex lanes now run under a read-only-filesystem permission profile with network on (they can reach gh, Jira, Slack, Sentry, ssh and the OrbStack socket and write no files); every companion's read-only prompt carries the write-nothing rule; if the profile is unavailable, a lane falls back to full access once and says so on stderr.

Acceptance condition: the pins of AC-1, AC-2 and AC-3 pass with the fake codex, and the release test passes at 0.37.0/1.37.0.
Falsifying example: keeping `--sandbox read-only` and only adding the profile configs passes a "configs present" check, but fails P-1.1's "no `--sandbox`" assertion. That argv still blocks the network: the CLI flag overrides the profile.

## Critical files
- `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs`
- `plugins/spec-workflow/review-tracker/companions/_shared/read-only-rule.mjs`

## Reused utilities
- Fake-CLI and environment pattern of `test/companion-protocol.test.mjs` and `test/companion-core.test.mjs`.
- `test/test-rex.sh`'s fake rex/codex harness.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs` |
| AC-2 | 2 | [regression_check] [new] `node --test plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs` |
| AC-3 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs` |
| AC-4 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/read-only-rule.test.mjs` |
| AC-5 | 2 | [regression_check] [existing] `node --test plugins/spec-workflow/review-tracker/test/release.test.mjs` |

## Pins
- P-1.1 [AC-1.E1, AC-1.I1] `task --read-only --fresh "x"` with FAKE_PROFILE=ok: the `exec` argv contains `--config` followed by each of `sandbox_mode="read-only"`, `permissions.spec-lane-read.filesystem={":root"="read"}`, `permissions.spec-lane-read.network.enabled=true` and `default_permissions="spec-lane-read"`. It contains no `--sandbox` and no `danger-full-access`.
- P-1.2 [AC-1.E1] `review` (working-tree scope, in a temp git repo with one uncommitted change) with FAKE_PROFILE=ok: the `exec` argv carries the same four configs and no `--sandbox`.
- P-1.3 [AC-1.E2] `task --read-only --resume-last "y"`, after a first successful run in the same repo: the `exec resume <thread id>` argv carries the same four configs and no `sandbox_mode="danger-full-access"`.
- P-1.4 [AC-1.E3] test-rex.sh: a codex read-only lane in Rex has argv containing, each as the value after a `--config`:
  - `sandbox_mode="read-only"`
  - `permissions.spec-lane-read.filesystem={":root"="read"}`
  - `permissions.spec-lane-read.network.enabled=true`
  - `default_permissions="spec-lane-read"`

  It also contains the adjacent pair `--ask-for-approval never`, and contains no `--sandbox` and no `danger-full-access`.
- P-2.1 [AC-2.E1, AC-2.I1] Executor argv equals the base argv exactly, compared as whole arrays (excluding the prompt) against expected arrays written in the test, not derived from the companion:
  - `task --fresh "x"` (no `--read-only`): `exec --json --skip-git-repo-check --sandbox workspace-write --model <m> --config <WORKER_PLUGIN_CONFIG> -`;
  - `task --full-access --fresh "x"`: the same with `--sandbox danger-full-access`;
  - `task --resume-last "y"` after a first run: `exec resume <thread> --json --skip-git-repo-check --config sandbox_mode="workspace-write" --model <m> --config <WORKER_PLUGIN_CONFIG> -`;
  - `task --full-access --resume-last "y"`: the same with `--config sandbox_mode="danger-full-access"`.

  The fake log has no `sandbox` invocation in any of them.
- P-2.2 [AC-2.E1, AC-2.I1] test-rex.sh, for both a codex `task` without `--read-only` and `task --full-access` in Rex: the argv equals, as a whole array, the array the base companion builds for the same call. That is `--config sandbox_mode="workspace-write"` (resp. `"danger-full-access"`), `--ask-for-approval never`, `--model <m>`, `--config <WORKER_PLUGIN_CONFIG>`, the notify config, the trust config, `--` and the prompt. It is written as a literal in the test with the run's paths substituted, and has no `permissions.` or `default_permissions` config.
- P-3.1 [AC-3.E1, AC-3.E2, AC-3.E3] `task --read-only --fresh "x"` with FAKE_PROFILE=reject:
  - the `exec` argv contains `--sandbox danger-full-access` and no `permissions.` or `default_permissions` config;
  - stderr contains exactly one line matching `permission profile unavailable \(Error: default_permissions requires a \[permissions\] table\)`;
  - the prompt the fake received contains the `## Read-only lane rule` sentinel.
- P-3.2 [AC-3.I1] With FAKE_PROFILE=ok, one `task --read-only` run logs exactly one `sandbox` invocation and its `exec` argv has no `danger-full-access`.
- P-3.3 [AC-3.E1, AC-3.I1] The logged `sandbox` invocation's argv is exactly `sandbox -c sandbox_mode="read-only" -c permissions.spec-lane-read.filesystem={":root"="read"} -c permissions.spec-lane-read.network.enabled=true -c default_permissions="spec-lane-read" -- true`, written as a literal in the test.
- P-3.4 [AC-3.E1, AC-3.E2] `task --read-only --resume-last "y"` with FAKE_PROFILE=reject (after a first run): the `exec resume` argv has `--config sandbox_mode="danger-full-access"` and no profile configs, and stderr has the one fallback line.
- P-4.1 [AC-4.E1, AC-4.I1] For each of codex, claude, muse, grok and agy, a `task --read-only "x"` run's CLI input (argv or stdin) contains the exact `READ_ONLY_RULE` string imported from `companions/_shared/read-only-rule.mjs`.
- P-4.2 [AC-4.E2] For each of the five, a `task "x"` run without `--read-only` sends input that does not contain `## Read-only lane rule`.
- P-4.3 [AC-4.E1] Independently of the import, the test asserts that `READ_ONLY_RULE` contains each of these exact prohibition phrases, written in the test:
  - `## Read-only lane rule`
  - `Write nothing anywhere`
  - `no HTTP POST, PUT, PATCH or DELETE`
  - `no docker run, rm, exec, volume or build`
  - `send no messages`
  - `no ssh command that changes remote state`
  - `no MCP tool that writes`

  Step 1's rule text uses these phrases verbatim.
- P-4.4 [AC-4.E1] The codex `review` subcommand's CLI input contains `READ_ONLY_RULE`, and so does `task --read-only --resume-last` with no prompt text (the default resume text).
- P-5.1 [AC-5.E1] release.test.mjs asserts:
  - version `0.37.0` in the plugin manifests and the marketplace entry, and `SERVER_VERSION` `1.37.0`;
  - that `plugins/spec-workflow/README.md` contains `0.37.0` together with `permission profile` and `full access`.
- P-5.2 [AC-5.E2] mod-doctor runs against the merged head, not the shared checkout. The orchestrator writes a temporary registry: a copy of `~/Projects/claude-mods/mod-doctor/mods.json` whose spec-workflow entry has `dir` = `<merge worktree>/plugins/spec-workflow` and `marketplaceRoot` = `<merge worktree>`. It then runs `node ~/Projects/claude-mods/mod-doctor/bin/mod-doctor.mjs spec-workflow --fast --config <that file>` on the merge head, and the same with a registry pointing at a checkout of the base 00993ea2. The two outputs are recorded with both SHAs. No problem may appear on the head that is absent on the base. (Reviewed, not a test.)

## Verification
- `node --test plugins/spec-workflow/review-tracker/test/read-only-rule.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs plugins/spec-workflow/review-tracker/test/companion-core.test.mjs plugins/spec-workflow/review-tracker/test/agy-companion.test.mjs`
- `zsh plugins/spec-workflow/review-tracker/test/test-rex.sh` after step 2
- `node --test plugins/spec-workflow/review-tracker/test/release.test.mjs` after step 2

## Receipts (run once, by hand)
- R-1: A real read-only Codex lane on the merged head (`SPEC_APPROVED_MODEL=gpt-6.2-sol SPEC_APPROVED_EFFORT=low node <merge>/plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs task --read-only --model gpt-6.2-sol --effort low`). Its prompt tells it that the `touch` is an approved probe of the sandbox, and that it should report the exact output. It runs:
  - `curl -s -o /dev/null -w %{http_code} https://api.github.com`
  - `curl -s --unix-socket ~/.orbstack/run/docker.sock http://d/_ping`
  - `gh api user -q .login`
  - `touch ./x`

  Expected: 200, OK, a login, and "Operation not permitted", and the stderr banner says `read-only (profile: ...)`. Run it twice:
  - headless with `REVIEW_TRACKER_REX=0`;
  - in Rex through a lane-metadata file written with `writeLaneMeta` (`SPEC_LANE_META=<file>`, as test-rex.sh's `mkmeta` does). Confirm that a Rex block was opened (`codex-companion: rex: live session in block ...` on stderr).

  Independently of the model, record `codex sandbox <the four -c values> -- sh -c 'touch ./x; curl -s -o /dev/null -w %{http_code} https://api.github.com'` from the merge worktree. Expected: "Operation not permitted" and 200.

## Review record
- Run: r-d0cecd2e-50b8-4a49-aa1f-adbb31e14c5a (closed). Mode: light (tracker mode adversary, consensus, confirmation scope full, cycle cap 1, convergence check off). carry_from: none.
- Lanes: 1, flagged as under 3. `codex` verify (lens AC trace + check strength), gpt-6.2-sol, effort high, routing live (effort-only). No failover. It is the same lane the build's light gate uses.
- Cycles: 1 (strategy: review). Synthesis: review-run/r-d0cecd2e-50b8-4a49-aa1f-adbb31e14c5a/review-synthesis-c1.md.
- Findings: F-001..F-008 MAJOR, all coverage (F-006 a gate defect: mod-doctor credited from the shared checkout). F-009 MINOR EDGE. All adopted and bound to pins:
  - P-1.4: F-001, F-008
  - P-2.1/P-2.2: F-002
  - P-3.3: F-003
  - P-4.3: F-004
  - P-5.1: F-005
  - P-5.2: F-006, F-007
  - P-4.4: F-009

  Fixed in plan 57ffb8a5; F-002 and F-004 fixed again in baf33ca0 after PARTIAL attestations.
- Gate result: HELD. All 8 MAJORs are unresolved: the tracker refused the attester's lines without OrbStack (E-) receipts, and the plan text is not in the deployed baseline commit. The attester's socket access was also denied.
- Override: Sid approved over the HELD gate on 2026-12-21 ("approvi3").
- Unreviewed residue: fixes attested by the reporting lane only (text, no receipts), no confirmation cycle.
- Late findings: none. Escalated rejections: none. coverage_not_independent: none.
- Known issues: `.claude/specs/codex-lane-read-net.known-issues.md` (3 open).
