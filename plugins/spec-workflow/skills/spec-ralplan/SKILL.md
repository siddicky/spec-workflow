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
3. Load the deferred tracker tools in one call: `ToolSearch select:mcp__plugin_spec-workflow_review-tracker__create_run,mcp__plugin_spec-workflow_review-tracker__assign_task,mcp__plugin_spec-workflow_review-tracker__record_result,mcp__plugin_spec-workflow_review-tracker__ledger_add,mcp__plugin_spec-workflow_review-tracker__adjudicate,mcp__plugin_spec-workflow_review-tracker__attest,mcp__plugin_spec-workflow_review-tracker__apply_consensus,mcp__plugin_spec-workflow_review-tracker__gate_status,mcp__plugin_spec-workflow_review-tracker__next_cycle,mcp__plugin_spec-workflow_review-tracker__add_lane,mcp__plugin_spec-workflow_review-tracker__abandon_lane,mcp__plugin_spec-workflow_review-tracker__close_run,mcp__plugin_spec-workflow_review-tracker__list_runs,mcp__plugin_spec-workflow_review-tracker__get_run,mcp__plugin_spec-workflow_review-tracker__next_action,mcp__plugin_spec-workflow_review-tracker__status`. `allowed-tools` only skips permission prompts; it does not load schemas.
4. Reference reading: Read `${CLAUDE_SKILL_DIR}/reference.md` (dispatch model, lanes, run spec, run tracking, output contracts, loop mechanics, vendored from the adversarial-iteration-review skill). Ignore everything Jev in it (`jev_*` tools, `require_jev_evidence`). Where it differs from this file, this file wins; it was checked against the live tracker.

## 1. Draft the plan

Write `.claude/specs/<slug>.plan.md`: Context, Steps, Critical files, Reused utilities, **AC trace table** with four columns (`| AC | Delivering step | Verified by | Fails today because |`: spec AC-n → delivering step → a backticked command that pins this AC's behaviour (a test file or test id, never a bare suite runner, never `true`/`echo`, never an existence-only `test -f`) → why that command fails on the current code), Verification, and optionally `## Protected paths` (backticked globs for golden fixtures, oracles or characterization data no lane may change unless its step names the file). Research with Haiku `Explore` agents (`model: "haiku"`, cite `path:lines`); a finding is Locked only after you Read the cited lines, else Assumed.

Snapshot = `shasum -a 256 <plan file> | cut -d' ' -f1`. Re-run after every plan edit.

**AC trace check (all modes, in-session):** every AC maps to a step and a check, and every check would fail if the AC's behaviour were missing. Preview what spec-ralph will see with `node ${CLAUDE_SKILL_DIR}/../spec-flow/scripts/preview_plan.mjs <plan>`: its `warnings` list weak checks (suite-wide runners, existence-only checks, greps that already pass, trivial commands). Fix them before any lane runs.

## 2. Run setup

`create_run` with every parameter explicit; the server defaults (adversary, 3 cycles) must never apply silently:

- `name` `<slug>-plan`, `mode`, `gate_rule: consensus`, `snapshot` = hash, `base_dir` = project root (absolute path), `skeleton_stage: "ralplan"`, `require_skeleton: true`
- `cycle_cap` = `--cycles`, else 2 for advisory, 3 otherwise
- `lanes` as `{lane, role, lens?, effort, timeout_sec?, backup}` objects; defaults (effort favours result quality over cost: codex, muse and claude `xhigh`, grok `high` with `timeout_sec: 3600`, since grok already reasons 10-20 minutes at its default). Every lane except `claude-blind` declares a `backup`: when a lane dies or breaks its output contract twice in a cycle, the tracker hands its lens to the backup by itself (`record_result` returns `failover` with the backup's prompt skeleton). The backup is never a second codex lane.

| Mode | Lanes (backup) |
|---|---|
| advisory | `grok` attack (`codex-attack`), `muse` attack (no backup: at most one codex lane) |
| combo | `codex` verify, lens AC trace + check strength (`muse-verify`), `claude-blind` discover, `muse` discover (`grok-discover`), `grok` attack (`muse-attack`) |
| adversary | `codex` verify, lens AC trace + check strength (`muse-verify`), `claude-blind` discover, `muse` discover (`grok-discover`), `grok` discover (`muse-discover2`) (the tracker rejects attack lanes here) |

Before `create_run`, check each chosen lane's CLI and each backup's CLI resolves on the login PATH (`zsh -lc 'command -v codex muse grok'`, only the ones you use). A backup whose CLI is missing is dropped from that lane (it would fail at failover). A missing CLI: propose its backup in its place (same role and lens), or dropping it if it has none, and confirm with the user before `create_run`. Never start a run with a lane that cannot launch.

**Confirm the run before `create_run`.** Show the exact run config: mode, cycle cap, and one line per lane with role, lens, resolved model id (from the companion's `DEFAULT_MODEL` or the `*_COMPANION_MODEL` env var, never "default"), effort and backup, plus the paid-call estimate. Ask with `AskUserQuestion` (Go · Change · Stop). When spec-flow invoked you and the config matches its approved brief line for line, that Go counts and you don't ask twice. Any difference from the brief (a mode the tracker rejects, a swapped or dropped lane, another model or effort) needs a fresh confirmation first: never fall back silently and report it afterwards.

If it fails with "open run already exists": `list_runs`. If the open run is this plan's (`<slug>-plan`), resume it (`--resume` below). Otherwise show it and ask the user before you `close_run` it with `reason` "superseded by a new <slug>-plan run" (its tracker.json is kept as the record). Keep `review-run/` out of commits without touching tracked files: if `<root>/.git/info/exclude` lacks a `review-run/` line, append one (as spec-ralph does for `.spec-ralph/`) and say so. `base_dir` is never a session scratchpad: the tracker refuses one.

`--resume RUN_ID` (spec-flow passes it for an interrupted review): skip `create_run`; call `next_action` on that id and continue from what it returns. Never re-run a lane that already returned in this cycle (`next_action` never asks for one).

## 3. Cycle: drive it with `next_action`

After `create_run`, and after every record or adjudication call, call `next_action {run_id}` and do what it returns: every step in `now` (they are independent: launch background tasks together), then wait for everything in `waiting` and make the `then` call each one names. It derives the flow from the run's state, so you never decide it yourself: which lane to cross-examine with, when to `apply_consensus`, which fix still needs a FIXED attestation and from which lane, when to `next_cycle`, and when to `close_run` (gate OPEN, or the cap reached with the residue). It never asks for an operator decision: the cycle cap, a dead lane's failover, a confirmation cycle after new must-fixes, and the propose strategy when review stops converging are all resolved by the tracker. Steps with `edit` are yours (revise the plan), followed by the `then` call. The sections below say how to do each step well; `next_action` says which step is next.

Use absolute paths everywhere (prompt files, plan, spec): the shell cwd is not necessarily the project root and lanes inherit it. Per cycle N, write one prompt file per lane to `<root>/review-run/c<N>/prompts/<lane>.md`, then `assign_task` each lane (non-empty file required; it returns a ready command with absolute companion paths and the output path `review-run/c<N>/<lane>-a<attempt>.md`). Launch every command as a background Bash task, wait for all, then `record_result` per lane.

Prompt contents: start from the lane's `prompt_skeleton` (returned by `create_run`, `add_lane` and `assign_task`) and fill every `{{PLACEHOLDER}}`: `{{SPEC_PATH}}`, `{{PLAN_PATH}}` (absolute; lanes are read-only and read them), `{{SNAPSHOT}}` (the plan hash), and for verify lanes `{{LEDGER}}` (the fix ledger, or "empty" in cycle 1). Do not drop or rewrite the stance, the test-quality lens or the output contract; you may append run-specific context after them. The run refuses a prompt that lacks the skeleton's sentinel line or keeps a placeholder. The skeletons carry the stances:

- verify: fix ledger GENUINE/PARTIAL/COSMETIC, AC trace, and a check-strength table (per AC: the behaviour the check pins, a plausible wrong implementation that would still pass it, strong/weak).
- discover: blind (no ledger, no earlier findings), includes ACs whose check would pass without the behaviour.
- attack: top 5 attacks, #1 is the cheapest wrong implementation that passes every check. No verdict line.
- Voting contract: CRITICAL/MAJOR/MINOR/NOTE with ref and one-line fix, triggering condition for CRITICAL/MAJOR, zero findings valid, last line `VERDICT: SHIP` or `VERDICT: FIX-FIRST (N must-fix)`.

A dead or contract-violating lane is re-run once (`next_action` says so); a second failure fails over to its backup automatically. Only a lane with no backup moves in-session, and the gate then lists it under `coverage_not_independent`; copy that into the synthesis. Write `review-run/review-synthesis-c<N>.md` after every cycle.

### Advisory

1. `ledger_add` each attack with a severity: damage × likelihood high → CRITICAL/MAJOR, else MINOR/NOTE.
2. `adjudicate` each: ADOPTED (revise the plan, then `cycle_fixed=N`) or ADJUDICATED-INVALID (`note` must cite file:line or a settling-experiment result; opinion alone is not enough).
3. **Stop** when a cycle adopts no CRITICAL/MAJOR, or at the cap. If the last cycle adopted a must-fix, list that revision as **unreviewed residue**.
4. Cycle 2: recompute the snapshot, `next_cycle`, re-run attack lanes only (`add_lane` rejects discover/verify here). `gate_status` is always N/A.

### Combo and adversary

1. `ledger_add` every finding with its lane; a second lane re-finding the same defect is `duplicate_of` (independent re-discovery). When a lane gives a reproducing command or the exact lines that show the defect, pass it as `repro`: executable evidence outranks votes (`apply_consensus` adopts an unrefuted must-fix with one, and refutations alone cannot invalidate it).
2. **Cross-examine** (`next_action` names the lane and findings): `assign_task kind=attest` with `ATTEST F-NNN: CONFIRM|REFUTE|CANNOT-VERIFY — evidence` lines, then `record_result kind=attest task_id=<A-NNN>`. A lane can run several attest tasks at once; each has its own `task_id`. Lens run in-session: `attest` directly; it closes the lane's attest task once every finding in it is attested. Agreement between models is weak evidence: a CRITICAL/MAJOR is adopted only with an evidenced CONFIRM, a blind re-discovery or a repro, and `adjudicate ADOPTED` on one without them needs `evidence` (what you checked).
3. `apply_consensus` (no `require_jev_evidence`). `adjudicate` what it leaves, with evidence.
4. Revise the plan, recompute the snapshot, and record it as the gated revision: `gate_status snapshot=<new hash>`. Attestations recorded after that default to it.
5. **Land the fixes:** `adjudicate disposition=ADOPTED force=true cycle_fixed=N note=<what changed>`.
6. **Attest the fixes** (`next_action` picks a lane that did not author the fix): `assign_task kind=attest` with a prompt naming the new snapshot hash and asking for `ATTEST F-NNN: FIXED|PARTIAL|NOT-FIXED — evidence`, then `record_result kind=attest task_id=<A-NNN>` (or the `attest` tool for an in-session lens). A lane gets one attestation per finding per cycle, so use one that hasn't attested that finding (`force=true` would overwrite its CONFIRM). A CRITICAL fixed this cycle must be attested on the gated revision; if the plan changed after its attestation, `next_action` asks for a re-attest.
7. **The gate** (`next_action` decides the next step from it):
   - A cycle that adopted new CRITICAL/MAJOR holds for one more cycle: their fixes have had no blind review. Under the cap, `next_cycle` with the new snapshot (resets every lane; fresh prompts in `c<N+1>/`; consider `add_lane` a fresh-eyes discover lane). The plan opens only after a cycle that adds no new must-fix.
   - Not converging (a cycle surfaced at least as many new CRITICAL/MAJOR as the one before): `next_cycle` switches the next cycle to the **propose strategy** by itself. Every open must-fix gets an expert-authored fix from a lane that did not report it (`assign_task kind=propose`), you apply the patches, a different lane attests FIXED, and only the verify lanes plus one blind discover lane review the result; the others sit out.
   - At the cycle cap the run cannot advance: `next_cycle` refuses, and `next_action` says `close_run` with the residue. The plan goes to approval HELD with that residue listed.

## 4. Approval gate

Append a **Review record** to the plan: run id; mode; lanes with stances (and any failover: which lane took over which lens); cycles used and each cycle's strategy (review or propose); gate result (OPEN, HELD, or N/A) with warnings, or the advisory dispositions; `coverage_not_independent` if any lens ran in-session; unreviewed residue; lane count, flagged if under 3.

`AskUserQuestion`: Approve / Request changes / Cancel.

- Gate HELD in combo/adversary: Approve is an override. Say so in the question and record the override in the plan.
- Request changes: small edits → apply, list as unreviewed; material changes → another cycle if the cap allows. Then ask again.

## 5. Close and hand off

`close_run` on **every** exit path (approve, cancel, error, stall), with a `reason` (it is required): the gate result and, when HELD, the unresolved findings it carries forward. Use `force` only if a lane is still in flight, after `abandon_lane`.

On Approve set the plan status to `APPROVED by user on <YYYY-MM-DD>`, then say: "Plan approved at `.claude/specs/<slug>.plan.md`. Run `/spec-ralph .claude/specs/<slug>.plan.md` to build it, or `/spec-flow <slug>`." Then stop. If spec-flow invoked you, return to it instead.
