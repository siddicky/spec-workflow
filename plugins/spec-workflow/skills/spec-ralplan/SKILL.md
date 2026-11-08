---
name: spec-ralplan
description: "Turn an approved .claude/specs spec into an implementation plan that survives adversarial multi-model review, then ask the user to approve it. It makes paid lane calls: run only on /spec-ralplan or when spec-flow invokes it after the operator's go-ahead, never on your own judgment."
argument-hint: "<spec path> [--mode advisory|combo|adversary] [--lanes a:role,b:role] [--cycles N] [--resume RUN_ID]"
allowed-tools: mcp__plugin_spec-workflow_review-tracker__*
---

# Spec Ralplan

Spec in, adversarially reviewed plan out. Writes only `.claude/specs/<slug>.plan.md` and `review-run/` under the project root. Never implements, never commits to the user's repo, never enters plan mode.

Modes: `advisory` (default; attack lanes only, no gate, cheap), `combo` (voting + attack lanes, gated), `adversary` (voting lanes only, gated). `--lanes` takes `lane:role` pairs, e.g. `codex:verify,muse:discover,grok:attack`; roles are verify, discover, attack. Lanes are `codex`, `muse`, `grok`, and `claude`/`claude-blind`/`claude-attack`. Under Claude Code the only claude lane is `claude-blind` as a discover lane (owner, 2026-11-07): it is the same vendor as you, so record it as same-vendor in the review record, and it takes the place of a second codex lane. Never run two codex lanes. Any other claude lane is for a non-Claude orchestrator only.

## 0. Preflight

1. Read the spec. If its status line isn't `APPROVED by user`, refuse and point to `/spec-interview`.
2. If plan mode is active, ask the user to exit; the review writes files.
3. Load the deferred tracker tools in one call: `ToolSearch select:mcp__plugin_spec-workflow_review-tracker__create_run,mcp__plugin_spec-workflow_review-tracker__assign_task,mcp__plugin_spec-workflow_review-tracker__record_result,mcp__plugin_spec-workflow_review-tracker__ledger_add,mcp__plugin_spec-workflow_review-tracker__adjudicate,mcp__plugin_spec-workflow_review-tracker__attest,mcp__plugin_spec-workflow_review-tracker__apply_consensus,mcp__plugin_spec-workflow_review-tracker__gate_status,mcp__plugin_spec-workflow_review-tracker__next_cycle,mcp__plugin_spec-workflow_review-tracker__add_lane,mcp__plugin_spec-workflow_review-tracker__abandon_lane,mcp__plugin_spec-workflow_review-tracker__close_run,mcp__plugin_spec-workflow_review-tracker__list_runs,mcp__plugin_spec-workflow_review-tracker__get_run`. `allowed-tools` only skips permission prompts; it does not load schemas.
4. Reference reading: Read `${CLAUDE_SKILL_DIR}/reference.md` (dispatch model, lanes, run spec, run tracking, output contracts, loop mechanics, vendored from the adversarial-iteration-review skill). Ignore everything Jev in it (`jev_*` tools, `require_jev_evidence`). Where it differs from this file, this file wins; it was checked against the live tracker.

## 1. Draft the plan

Write `.claude/specs/<slug>.plan.md`: Context, Steps, Critical files, Reused utilities, **AC trace table** with four columns (`| AC | Delivering step | Verified by | Fails today because |`: spec AC-n → delivering step → a backticked command that pins this AC's behaviour (a test file or test id, never a bare suite runner, never `true`/`echo`, never an existence-only `test -f`) → why that command fails on the current code), Verification, and optionally `## Protected paths` (backticked globs for golden fixtures, oracles or characterization data no lane may change unless its step names the file). Research with Haiku `Explore` agents (`model: "haiku"`, cite `path:lines`); a finding is Locked only after you Read the cited lines, else Assumed.

Snapshot = `shasum -a 256 <plan file> | cut -d' ' -f1`. Re-run after every plan edit.

**AC trace check (all modes, in-session):** every AC maps to a step and a check, and every check would fail if the AC's behaviour were missing. Preview what spec-ralph will see with `node ${CLAUDE_SKILL_DIR}/../spec-flow/scripts/preview_plan.mjs <plan>`: its `warnings` list weak checks (suite-wide runners, existence-only checks, greps that already pass, trivial commands). Fix them before any lane runs.

## 2. Run setup

`create_run` with every parameter explicit; the server defaults (adversary, 3 cycles) must never apply silently:

- `name` `<slug>-plan`, `mode`, `gate_rule: consensus`, `snapshot` = hash, `base_dir` = project root (absolute path), `skeleton_stage: "ralplan"`, `require_skeleton: true`
- `cycle_cap` = `--cycles`, else 2 for advisory, 3 otherwise
- `lanes` as `{lane, role, lens?, effort, timeout_sec?}` objects; defaults (effort favours result quality over cost: codex, muse and claude `xhigh`, grok `high` with `timeout_sec: 3600`, since grok already reasons 10-20 minutes at its default):

| Mode | Lanes |
|---|---|
| advisory | `grok` attack, `muse` attack |
| combo | `codex` verify (lens: AC trace + check strength), `claude-blind` discover, `muse` discover, `grok` attack |
| adversary | `codex` verify (lens: AC trace + check strength), `claude-blind` discover, `muse` discover, `grok` discover (the tracker rejects attack lanes here) |

Before `create_run`, check each chosen lane's CLI resolves on the login PATH (`zsh -lc 'command -v codex muse grok'`, only the ones you use). If one is missing, say which and ask whether to drop or swap that lane; never start a run with a lane that cannot launch.

If it fails with "open run already exists", `list_runs`, show the stale run, and ask whether to `close_run` it. Never close it silently. Keep `review-run/` out of commits without touching tracked files: if `<root>/.git/info/exclude` lacks a `review-run/` line, append one (as spec-ralph does for `.spec-ralph/`) and say so.

`--resume RUN_ID` (spec-flow passes it for an interrupted review): skip `create_run`; `get_run` that id, rebuild the cycle, lane states and ledger from it, and continue the current cycle from the first step that is not done. Never re-run a lane that already returned in this cycle.

## 3. Cycle

Use absolute paths everywhere (prompt files, plan, spec): the shell cwd is not necessarily the project root and lanes inherit it. Per cycle N, write one prompt file per lane to `<root>/review-run/c<N>/prompts/<lane>.md`, then `assign_task` each lane (non-empty file required; it returns a ready command with absolute companion paths and the output path `review-run/c<N>/<lane>-a<attempt>.md`). Launch every command as a background Bash task, wait for all, then `record_result` per lane.

Prompt contents: start from the lane's `prompt_skeleton` (returned by `create_run`, `add_lane` and `assign_task`) and fill every `{{PLACEHOLDER}}`: `{{SPEC_PATH}}`, `{{PLAN_PATH}}` (absolute; lanes are read-only and read them), `{{SNAPSHOT}}` (the plan hash), and for verify lanes `{{LEDGER}}` (the fix ledger, or "empty" in cycle 1). Do not drop or rewrite the stance, the test-quality lens or the output contract; you may append run-specific context after them. The run refuses a prompt that lacks the skeleton's sentinel line or keeps a placeholder. The skeletons carry the stances:

- verify: fix ledger GENUINE/PARTIAL/COSMETIC, AC trace, and a check-strength table (per AC: the behaviour the check pins, a plausible wrong implementation that would still pass it, strong/weak).
- discover: blind (no ledger, no earlier findings), includes ACs whose check would pass without the behaviour.
- attack: top 5 attacks, #1 is the cheapest wrong implementation that passes every check. No verdict line.
- Voting contract: CRITICAL/MAJOR/MINOR/NOTE with ref and one-line fix, triggering condition for CRITICAL/MAJOR, zero findings valid, last line `VERDICT: SHIP` or `VERDICT: FIX-FIRST (N must-fix)`.

A dead or contract-violating lane may be re-assigned once per cycle; after that, run its lens in-session and say so in the synthesis. Write `review-run/review-synthesis-c<N>.md` after every cycle.

### Advisory

1. `ledger_add` each attack with a severity: damage × likelihood high → CRITICAL/MAJOR, else MINOR/NOTE.
2. `adjudicate` each: ADOPTED (revise the plan, then `cycle_fixed=N`) or ADJUDICATED-INVALID (`note` must cite file:line or a settling-experiment result; opinion alone is not enough).
3. **Stop** when a cycle adopts no CRITICAL/MAJOR, or at the cap. If the last cycle adopted a must-fix, list that revision as **unreviewed residue**.
4. Cycle 2: recompute the snapshot, `next_cycle`, re-run attack lanes only (`add_lane` rejects discover/verify here). `gate_status` is always N/A.

### Combo and adversary

1. `ledger_add` every finding with its lane; a second lane re-finding the same defect is `duplicate_of` (independent re-discovery).
2. **Cross-examine:** per lane, `assign_task kind=attest finding_ids=[other lanes' CRITICAL/MAJOR]` with `ATTEST F-NNN: CONFIRM|REFUTE|CANNOT-VERIFY — evidence` lines, then `record_result kind=attest`. Lens run in-session: `attest` directly. A MAJOR needs an evidenced CONFIRM or an independent re-discovery to auto-adopt.
3. `apply_consensus dry_run=true`, then for real (no `require_jev_evidence`). `adjudicate` the contested residue yourself.
4. Revise the plan, recompute the snapshot.
5. **Land the fixes:** `adjudicate disposition=ADOPTED cycle_fixed=N note=<what changed>`. For a finding `apply_consensus` already adopted this is refused unless `force=true`; the `note` is the reason.
6. **Attest the fixes:** `assign_task kind=attest` (a second attest assignment in the same cycle is accepted) with a prompt naming the new snapshot hash and asking for `ATTEST F-NNN: FIXED|PARTIAL|NOT-FIXED — evidence`. Then read the lane's output and record it with the `attest` tool, passing `snapshot` = the new hash. Do NOT use `record_result kind=attest` for fixes: it silently stamps the cycle's old snapshot, so the gate would vouch for the pre-fix plan. A lane gets one attestation per finding per cycle, so use the reporting lane or one that hasn't attested that finding (`force=true` would overwrite its CONFIRM). Never a lane that proposed the fix.
7. `gate_status`. OPEN with a "FIXED attestations not tied to the current snapshot" warning is expected after a mid-cycle revision; copy the warning into the Review record. HELD and under the cap: `next_cycle` with the new snapshot (this resets every lane, so the gate re-holds until the voting lanes review again), `add_lane` a fresh-eyes discover lane, and rerun from the top with fresh prompts in `c<N+1>/`.
8. A must-fix that fails twice: `assign_task kind=propose` to another lane, apply its patch, have a third lane attest FIXED.

## 4. Approval gate

Append a **Review record** to the plan: run id; mode; lanes with stances; cycles used; gate result (OPEN, HELD, or N/A) with warnings, or the advisory dispositions; unreviewed residue; lane count, flagged if under 3.

`AskUserQuestion`: Approve / Request changes / Cancel.

- Gate HELD in combo/adversary: Approve is an override. Say so in the question and record the override in the plan.
- Request changes: small edits → apply, list as unreviewed; material changes → another cycle if the cap allows. Then ask again.

## 5. Close and hand off

`close_run` on **every** exit path (approve, cancel, error, stall). Use `force` only if a lane is still in flight, after `abandon_lane`.

On Approve set the plan status to `APPROVED by user on <YYYY-MM-DD>`, then say: "Plan approved at `.claude/specs/<slug>.plan.md`. Run `/spec-ralph .claude/specs/<slug>.plan.md` to build it, or `/spec-flow <slug>`." Then stop. If spec-flow invoked you, return to it instead.
