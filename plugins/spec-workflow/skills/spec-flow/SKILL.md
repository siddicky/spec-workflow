---
name: spec-flow
description: "Lifecycle orchestrator for the spec pipeline /spec-interview → /spec-ralplan → /spec-ralph, with /spec-deep-dive in front when the cause of a problem has to be found first. Works out from the artifacts where an idea, spec or plan stands, briefs the operator at every stage boundary (what came out, what is still open, the exact next command, its cost), and starts the next stage only on an explicit go-ahead. Use whenever the user asks to run, plan or build a spec ('run the spec', 'build the plan', 'take this through spec-ralph', 'implement this spec across the api and web repos'), asks what's next for a spec or plan, wants to take an idea from spec through plan to build (in one repo or across several repos of a workspace), asks to resume or check a spec-ralplan review run or spec-ralph build, wants residue from one stage (an overridden gate, PARTIAL findings, open items, known issues) carried into the next, or reports that something a spec-flow build shipped has gone wrong in production ('that known issue just happened', 'the alert card broke in prod, deep dive it') — even if they never say 'spec-flow'. Not for one-off implement, fix or debug requests that need no spec and concern nothing this pipeline shipped."
argument-hint: "[idea | problem | spec path | plan path | slug] [--deep-dive] [--light] [--mode advisory|combo|adversary] [--lanes a:role,b:role] [--gate-lanes a:role,b:role] [--cycles N] [--max-lanes N] [--wave-cap N] [--experiment <manifest.json>]"
---

# Spec Flow

You are the layer between the operator and the harness. The harness is three stage skills, an optional investigation in front of them, and the review-tracker MCP:

| # | Stage | In | Out |
|---|---|---|---|
| 0 | `spec-deep-dive` (optional) | a problem, or a production report | `.claude/specs/<slug>.trace.md`, then stage 1 with `--trace` |
| 1 | `spec-interview` | idea | `.claude/specs/<slug>.md`, `APPROVED by user` |
| 2 | `spec-ralplan` | approved spec | `.claude/specs/<slug>.plan.md` (per-step `Depends on:` / `Files:`, `## Pins`), `APPROVED by user`, `review-run/`, `.claude/specs/<slug>.known-issues.md` |
| 3 | `spec-ralph` | approved plan | branch `spec-ralph/<slug>-<run8>/integration`, `<repo>/.spec-ralph/report.md`, per-run output in `<repo>/.spec-ralph/<run8>/` (a multi-repo plan: one such branch per repo, everything else in `<workspace>/.spec-ralph/runs/<run8>/`) |

**You run everything; the operator only decides.** The operator asks in plain words ("run the spec", "build it across api and web") and answers checkpoints. Every command in this skill and in the stages is yours to run: the workspace check, writing the workspace marker once approved, the plan preview, `git status` preconditions, and each stage through the Skill tool. Never tell the operator to type a slash command or run a script; the `Next:` line in a brief says what *you* will invoke on Go. The only commands the operator runs are interactive ones you cannot (a CLI login), which you name with `! <command>`. A stage's closing offer to start the next stage is your next step in this flow, decided at the next checkpoint.

**Ship, then fix what production shows.** The flow's job is to get working code shipped, not to prove it has no defects. Reviews rate every finding for realism: `EXPECTED` (it happens in the workflow and at the scale the spec states) or `EDGE` (it needs a coincidence: a crash window, a lost response, a volume spike). Only EXPECTED findings, and findings whose damage is in the spec's `## Stakes`, hold a gate or become build tasks. EDGE findings are written to `.claude/specs/<slug>.known-issues.md` with their trigger, the signal that would show them in production and the fix to apply, and the build ships with them. When one shows up, the operator says so and stage 0 turns it into a small fix. Whenever you ask the operator about a finding that is not on the routine path, the first (Recommended) option is to ship it as a known issue.

Stages do the work and own their own approval gates. You decide which stage is next, brief the operator, pass the right arguments, and carry what one stage leaves open into the next. You do no stage work yourself: no spec writing, no plan editing, no lane launches outside a stage. The stages are model-invocable only so that you can call them, and the checkpoint in section 3 is what makes that safe: two of them spend money on paid model lanes, and one runs executors with a full shell.

## 1. Resolve the target

- A path ending in `.plan.md` → that plan (and its spec, same slug).
- A path under `.claude/specs/` ending in `.md` → that spec.
- A bare word that matches `.claude/specs/<word>.md` → that slug.
- `--deep-dive`, or a target that is a problem rather than a change (a failure, a "why does", a production report, something whose cause nobody has stated) → stage 0 with that text. So is a report that a known issue fired: any `.claude/specs/*.known-issues.md` with an open entry whose trigger or signal fits what the operator describes. Say which you took it for; the operator can answer "no, just spec it".
- Anything else → an idea for stage 1.
- No argument → list every `.claude/specs/*.md` (not `*.plan.md`) with its derived stage (section 2) as a table, then ask which one to take forward. Inside a workspace list both the workspace's specs and the cwd repo's, with a column saying which (and the repos of each multi-repo plan).

Paths are relative to the project root: the nearest directory at or above the cwd holding `.spec-workspace.json` (a **workspace**: a directory of several repos, which need not be a repo itself), else the git toplevel of the cwd. A spec or plan given as a path decides by its own location the same way. Inside a repo of a workspace, a spec under that repo's own `.claude/specs/` is a single-repo spec; one under the workspace's `.claude/specs/` may change several repos. Use absolute paths when you hand them to a stage.

## 1a. One repo or several: check every time

Before every brief, settle the scope; never assume single-repo because the cwd is a repo. Run `node ${CLAUDE_SKILL_DIR}/scripts/workspace_info.mjs [<target path>] [--plan <plan path>]` (read-only). It prints `workspace` (the root holding `.spec-workspace.json`, or null), its `repos` (alias → path), `inside_repo` (the cwd's repo, if any), `open_builds`, `claims` (repo → the open build holding it), `open_reviews`, and with `--plan` the plan's `## Repos` aliases with `unknown`, `held`, `nested` and `dirty` ones. Without a workspace it prints `sibling_repos` and a `candidate_root` where one could go.

The work is **multi-repo** when any of these holds; then say so in the brief and follow the rules below:
- the plan has `## Repos`, or the spec's Fact base has more than one `Codebase (<alias>)` line;
- the idea or the operator names a change in more than one repo (a backend and its caller, a service and its SDK, "and update the web app too"), or names a repo other than the one the cwd is in;
- the cwd is a workspace root that is not itself a repo.

When it is multi-repo:

1. **A workspace must exist.** With none, show `candidate_root` and `sibling_repos` and ask (`AskUserQuestion`: **Create the workspace here** · **Pick another root** · **Keep it single-repo**). Only on the operator's yes, write `{"id": "<dir name>"}` to `<root>/.spec-workspace.json` (add `"repos": {"<alias>": "<relative path>"}` only for a repo that is not an immediate child or needs another name); it is the one file you write outside a stage, and you say so. Re-run the check and confirm every repo the work needs is in `repos`. "Keep it single-repo" means the work is split: one spec per repo, and you say which part this flow covers.
2. **Artifacts live at the workspace root.** Stage 1 writes `<workspace>/.claude/specs/<slug>.md`, whatever repo the cwd is in; pass absolute paths. A spec already under one repo's `.claude/specs/` that turns out to span repos is moved only on the operator's say-so (or re-interviewed at the root with `--resume`).
3. **Stage 2** gets the workspace and must produce `## Repos` (only the repos the plan changes), a `Repo:` line per step, and `[alias]` tags where a check runs outside its step's repo. Its review runs in `<workspace>/.spec-ralph/reviews/<slug>/` with `create_run workspace`. Never `--light`.
4. **Stage 3** runs `/spec-ralph <plan> --workspace <root>`. Before the brief, run the check with `--plan`: any `unknown` alias, `nested` pair, `dirty` repo or plan `problem` goes in `Blocks:`; a `held` repo goes in `Blocks:` naming the build that holds it (it clears when that build closes; never edit `state.json` to free it). Run `preview_plan.mjs` too (section 5) and add its `repos` and each task's repo to the brief.
5. **Brief line.** Add `Repos:` after `Next:`: each alias, its path, and the steps or ACs in it, e.g. `api (~/w/api: steps 1, 3) · web (~/w/web: step 2; AC-4 contract check)`.

### Workspace reference (enough to act without the README)

- **Marker** `<root>/.spec-workspace.json`: `{"id": "<name>", "repos": {"<alias>": "<path relative to root>"}}`, `repos` optional. Each immediate child directory that is the root of its own git repo is a repo under its directory name; `repos` adds a deeper one or renames one (it must stay inside the root and be a repo root). Aliases: letters, digits, `.`, `_`, `-`. The root itself need not be a repo.
- **State** `<root>/.spec-ralph/`: `state.json` (`builds` per run: `slug`, `plan_path`, `tracker`, `status`, `outcome`, `report`, per repo `path` / `integration_branch` / `base_sha` / `head`; `reviews` per review run; `claims` alias → the open build holding it), `runs/<run8>/` (a build's tracker, report, worktrees, lanes, waves, gate, qa), `reviews/<slug>/` (a plan review's `review-run/`). The tracker writes `state.json`; you only read it. A run's own `tracker.json` is the truth when they disagree.
- **Plan** (stage 2 writes it, you check it): `## Repos` bullets, alias first, only the repos the plan changes; `Repo: <alias>` per step, one repo per step, cross-repo work split into steps with `Depends on`; `[alias]` on an AC cell, Verification bullet or protected/test glob that runs outside its step's repo; a check reading another repo uses `$SPEC_RALPH_WS/<repo dir>/...`, which exists at the wave merge (in a lane it shows the other repos at their last merged state). Every stored check becomes `SR_REPO=<alias> <command>`.
- **Build** (stage 3): `create_impl_run workspace=<root>`; one integration branch per repo; one merge and one gate per wave over all repos; refused with `--light`, nested repos, unknown aliases, dirty repos or a repo another open build holds. Closing releases the claims.
- **Server**: 1.14.0 or later (section 3 preflight).

When it is single-repo and a workspace exists above the cwd, still read `claims`: a repo held by an open workspace build cannot take a single-repo build (`create_impl_run` refuses), so it goes in `Blocks:` at stage 3.

## 2. Derive the stage from artifacts

Never trust memory or a stage's closing message for state; read the files and the tracker every time, including right after a stage returns. Status lines are line 2 of the file, `> Status: ...`.

| Signal | Meaning | Next |
|---|---|---|
| No spec file | Not started | Stage 1 with the idea (stage 0 first when it is a problem with no stated cause, section 1) |
| `<slug>.trace.md` and no spec file | Deep dive stopped before or during its interview | Stage 0 with `--resume <trace path>`: a trace with `pending` sections continues the trace, a finished one goes straight to its interview |
| `<slug>.known-issues.md` with an entry `hit …` or `fixing in <slug2>` | A shipped issue fired | `fixing in`: follow `<slug2>`'s own row in this table; `hit` with no fix spec: stage 0 on that entry |
| Spec `DRAFT` | Interview stopped (cancel, stall, or changes pending) | Stage 1 with `--resume <spec path>`, so the draft is revised in place; without it spec-interview never overwrites and writes a second spec under a new slug |
| Spec `APPROVED by user on …`, no plan | Ready to plan | Stage 2 |
| Plan `DRAFT`, open review run for `<slug>-plan` | Review in progress | Resume stage 2 (see below) |
| Plan `DRAFT`, no open run | Review ended without approval | Read `review-run/review-synthesis-c*.md`; brief; offer stage 2 again (a restart carries the closed run's ledger: `create_run carry_from=<its run_id>`) or stop |
| Plan `APPROVED by user on … (override: …)` | Approved over a held gate | Stage 3, with residue carried (section 5) |
| Plan `APPROVED by user on …` | Ready to build | Stage 3 |
| `<repo>/.spec-ralph/tracker.json` with an open implement run for this plan, or (workspace) an open entry for it in `<workspace>/.spec-ralph/state.json` `builds` | Build in progress | Resume stage 3 (`create_impl_run` returns `resumed: true`) |
| `.spec-ralph/report.md` and a closed run (workspace: the build entry's `report`) | Build finished | Section 6 |

How to read each signal:

- **Review runs:** the run that matters is the one in `<root>/review-run/tracker.json`; read its `status`, or `get_run` its id. `create_run` refuses only when that file holds an open run, so runs whose `base_dir` is another project never block (mention them in one line at most). `list_runs` is an index and can lag: it has shown runs as open whose own tracker says closed, so don't act on it alone. An open run in this root for another slug blocks stage 2: show it and ask whether to finish or `close_run` it. Never close one silently.
- **Resume a review:** spec-ralplan resumes with `--resume <run_id>`; its `create_run` refuses while a run is open. `review-run/tracker.json` holds the cycle, lane states and ledger, and `next_action {run_id}` says exactly what is next. Brief the cycle number, the lanes still in flight, the next action, the gate and any late findings (`gate_status`), then ask: **Continue** (invoke spec-ralplan with the run's mode, lanes and cycles, plus `--resume <run_id>`; skip `create_run` and pick up the current cycle from tracker state) or **Close and restart** (`close_run` only on the operator's yes; the restart's `create_run` takes `carry_from=<that run_id>` so findings, dispositions and attestations carry over).
- **Build runs:** `<repo>/.spec-ralph/tracker.json` and `git branch --list 'spec-ralph/<slug>-*'`. The outcome is in `report.md` (`complete`, `wave_cap`, `aborted`).
- **Workspace:** `<workspace>/.spec-ralph/state.json` indexes it all: `builds` (per run: slug, plan_path, tracker, status, outcome, report, and per repo the path, integration branch, base and head), `reviews` (plan review runs under `<workspace>/.spec-ralph/reviews/<slug>/`) and `claims` (which open build holds which repo). It is an index: confirm a run's status in the `tracker` file it names before acting. A plan whose `## Repos` lists a repo another open build claims is blocked: name that build in `Blocks:`. Plans on other repos of the workspace are not blocked.

## 3. Checkpoint

Before every stage, show this brief and then ask with `AskUserQuestion`. A text message alone is not a checkpoint, and a go-ahead counts only for the stage it names.

```
spec-flow · <slug> · stage <n>/3 <stage name>
Done:   <previous output, path, status line>
Open:   <residue this stage inherits; "none" if none>
Next:   /<stage> <exact args>
Repos:  <single-repo: the repo path; multi-repo: alias (path: steps) per repo, see 1a>
Lanes:  <one line per paid lane: lane · role · model id · effort · backup (its model); "none" for stage 1>
Test-edit review: <stage 3 only: "TypeSafe on" | "heuristic only (TypeSafe not configured: <configure>)">
Cost:   <what gets paid for: lanes × cycles, or "no paid lanes">
Blocks: <failed preconditions; "none">
```

**`Test-edit review` (stage 3 only; leave the line out for other stages).** Read `test_edit_review` from the `preview_plan.mjs` output you already run for the plan (`typesafe.available`, `reason`, `configure`; `create_impl_run` returns the server's own view of the same thing once the build starts). Available: `TypeSafe on`. Not available: `heuristic only (TypeSafe not configured: <configure>)`, copying `configure`. It is not a blocker. Without TypeSafe a build still runs and test edits get a deterministic check (an assertion removed or loosened, a skip marker added) whose flags the attester answers; the model-backed pass would catch subtler weakening. Say that in `Open:` or beside the line, so the operator can set the key and re-run the preview, or Go as is. The preview is a separate process from the tracker server: if the two ever disagree, `create_impl_run`'s `test_edit_review` is the one that counts, and spec-ralph reports it.

Stage 0 uses the same brief: `Next: /spec-deep-dive <args>`, `Lanes: none (three read-only Agent lanes, no paid companion)`, `Cost: no paid lanes`. For a known-issue report, `Done:` names the KI entry and the build that shipped it.

Options: **Go** · **Change args** (mode, lanes, models, effort, cycles, caps) · **Stop**. If `Blocks` is not "none", leave Go out and say what clears each blocker.

**Server preflight (stages 2 and 3):** before the brief, call `list_runs {}` and read `server_version`. Required: `1.14.0` for stage 3 (spec-ralph requires it for every build), `1.14.0` for stage 2 as well, including multi-repo and light reviews. Below that, or absent (a 1.9.0 server reports none, and it silently ignores the `min_server_version` and `carry_from` parameters the stages pass), put the blocker in `Blocks:` ("the running review-tracker is older than <version>: start a new Claude Code session so it picks up the reinstalled plugin") and leave Go out. The stages repeat this check; a server that ignores unknown parameters cannot be stopped by a parameter.

`Lanes` names the resolved model, never "default": read it from the companion's `DEFAULT_MODEL` and the `*_COMPANION_MODEL` env var (section 4), and check that the CLI resolves on the login PATH before you show it.

**A Go covers exactly the brief it answered.** If anything in it has to change before or during the stage (the tracker rejects the mode, a CLI is missing and its backup would step in, a model, effort, lane, cycle or cap differs from what was shown), stop before launching anything, show the changed brief, and ask again with `AskUserQuestion`. Never substitute and report afterwards. Failover that the tracker performs on its own after a lane dies mid-cycle is the one exception: report it in the next status line.

Preconditions to check before the brief:

- Stage 2: spec status is `APPROVED by user`; plan mode is off; no other open review run in this project root.
- Stage 3: plan status is `APPROVED by user`; `git -C <repo> status --porcelain --untracked-files=no` is empty (a multi-repo plan: in every repo its `## Repos` lists); no leftover `spec-ralph` worktrees from a closed run (spec-ralph prints the removal commands; show them, never run them); no repo of the plan claimed by another open build (`state.json` `claims`); plan mode is off.
- A plan with `## Repos` gets `Next: /spec-ralph <plan> --workspace <root>`, never `--light`, and a `Repos:` line in the brief (each alias, its path and the number of steps in it).
- Plan mode is fine for stage 1: the interview only reads until its own approval gate.

Cost lines, roughly: stage 2 is `lanes × (review + cross-exam + fix-attest) × cycles` companion calls, about 18 for the default two lanes over three cycles; confirmation cycles review only the diff since the last cycle, so cycle 2 onward costs less than cycle 1 in tokens, not in calls. Stage 3 makes no routing calls. Per task it is executor plus attester calls per green iteration (up to 5 per lane); a task with pins adds a red iteration (up to 2) and one red-review attester call per valid red iteration, plus a dispute review when an executor raises one. Per wave it adds gate lanes: two by default for a full gate, one for a light gate (small or test/doc-only diff), none when the wave landed nothing and no finding awaits attestation; up to `wave_cap` waves (default 8). Light path: stage 2 is one review call plus one attest call per batch of fixes (usually two or three in all); stage 3 is one lane per wave, up to 3 executor iterations with one attester call each, one gate lane per wave, at most 3 waves.

## 3a. Experiment capture (`--experiment <manifest.json>`)

This is opt-in measurement, independent of `--mode` and `--light`; it never changes review policy, gates, paid-call limits or approvals. Resolve the manifest to an absolute path. It must already contain study_id, episode_id, task_id, arm, hypothesis, primary_metric, evaluation_protocol, assignment_method and workflow settings (schema_version 1). See `docs/experiments.md` in the source repository for initialization and the data contract. An arm is an assigned label, not permission to change the workflow: brief and run the actual settings recorded in `workflow`, using only supported stage options. If that arm needs a policy this version cannot execute, report the blocker; do not silently substitute it.

- Carry the same `--experiment <absolute manifest path>` into **every** spec-ralplan/spec-ralph invocation, including light mode and restarts. A resumed enrolled build retains capture without repeating the flag; never attach capture retroactively or relabel an open run. For a resumed review, read its tracker and verify its experiment enrollment matches before continuing; a non-enrolled review needs a new run, not edits to its tracker.
- Stages 2 and 3 use the same **1.14.0** minimum with capture enabled; check `list_runs` before the brief so an old server cannot silently drop the parameter. Show study/task/episode/arm and archive location in the brief. Do not put the hypothesis, arm, held-out test cases or evaluation results into executor/reviewer prompts.
- Before and after each stage (including stage 0/1), save a `checkpoint` observation with stage, start/end, outcome, approved arguments and artifact paths. Use `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/experiment.mjs observe <manifest> <observation.json>` with a temporary JSON file containing `{kind:"checkpoint", source:"operator", data:{...}, evidence_files:[<absolute artifact paths>]}`. Writing that temporary observation and appending capture evidence are allowed outside stages. Record checkpoint decisions as decisions, not measured human labor.
- When the operator intervenes, save `intervention` with reason and action; include measured active minutes only if supplied, otherwise null. Record changed models/settings, overrides, skipped checks, re-plans and policy departures as `deviation`. After a run exists, `record_experiment_observation` accepts its run_id (including closed runs) instead of the CLI. Recording evidence never changes a gate or grants approval.
- Before the final brief, export with `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/experiment.mjs export <manifest>` into a user-chosen analysis file, outside the immutable archive. Report incomplete evidence and missing evaluation/usage; do not infer quality from completion or acceptance counts. Independent evaluation, delivery and later escaped defects can be appended after closure. Keep held-out evaluation results away from active lanes.

## 4. Arguments and lane policy

Under Claude Code the Claude reviewer is `claude-blind:discover`, recorded as same-vendor to a Claude author. Codex verifies independently. For a plan with approved high stakes (such as a security boundary, payments, data integrity or an irreversible operation), propose `combo` with a separate Codex attack call in the operator brief. Honor an explicit mode and roster.

| Mode | When | Default plan lanes |
|---|---|---|
| `adversary` | Routine default | `codex:verify,claude-blind:discover` |
| `combo` | Operator-approved attack review | `codex:verify,claude-blind:discover,codex-attack:attack` |
| `advisory` | Operator-requested ungated challenge | `codex-attack:attack` |
| `light` | Operator-requested trivial-task path | spec-ralplan's fixed Codex verify lane |

Pass `--lanes` explicitly to spec-ralplan outside light mode. Accept operator-supplied `--lanes` for plan review and `--gate-lanes` for build review. In the build brief, propose a separate `codex-attack:attack` lane on full gates when the approved stakes justify it. Muse and Grok are optional selections in either roster. Pass the approved `--gate-lanes` to spec-ralph at creation, omitting it if using the default. Keep each run's saved roster on resume.

**Light path (`--light`).** Single-repo only: a spec that changes several repos never takes it. One flag for the whole flow: stage 2 becomes `/spec-ralplan <spec> --mode light` (one codex review, one cycle) and stage 3 `/spec-ralph <plan> --light` (one lane per wave, light gates, codex at `gpt-6-luna` / `high`). Stage 1 is unchanged; a trivial idea still gets an approved spec, and the interview costs no paid lanes. Both checkpoints stay: light cuts lanes, not the operator's go-aheads or the plan approval. Never pick light yourself. You may suggest it in the brief when the spec has one or two ACs and nothing that touches safety, security, money movement, submissions or anything irreversible; the operator's Go on a brief that says light is the choice. Once chosen, carry it: a plan whose Review record says mode `light` is built with `--light` unless the operator says otherwise. If the plan has more than two steps, or the light build hit a full gate, say so at the next checkpoint and offer the normal path.

`--cycles`: 3 unless the operator says otherwise (1 in light mode). spec-ralph: pass `--max-lanes` and `--wave-cap` only if the operator set them. Its default full gate uses Codex verify and Claude blind discovery.

Models: every companion passes `--model` by default (codex `gpt-6.2-sol`, claude `claude-sonnet-5-5`, muse `muse-wonder-1.0`, grok `grok-4.7-build-fast`; packaged build defaults). `CODEX_COMPANION_MODEL`, `CLAUDE_COMPANION_MODEL`, `MUSE_COMPANION_MODEL` and `GROK_COMPANION_MODEL` override them, and an empty value uses the CLI's own default. The light path sets `CODEX_COMPANION_MODEL=gpt-6-luna` on the codex commands it launches (owner, 2026-11-12; `gpt-6.2-sol` before that); show that model in its `Lanes` line. A non-light stage 2 (spec-ralplan) sets codex `gpt-6.2-sol`, claude-blind `claude-opus-5-5`, muse `muse-wonder-1.0` and grok `grok-4.7-build-fast`, every lane at effort `high` (owner, 2026-11-16); show only the selected lanes and their resolved models in its `Lanes` line.

## 5. Carry residue forward

What a stage leaves open is the most useful thing you pass on. Without you, the next stage never sees it.

- **Trace → spec:** stage 0 hands its trace to stage 1 itself (`--trace`). After it returns, check the spec has `## Trace findings` and, for a known-issue fix, names the KI id; carry the trace's fix surface into the stage 2 brief (`Repos:`), and suggest `--light` when deep-dive said the fix fits it.
- **Spec → plan:** the spec's `Open items`, `Unconfirmed assumptions` and `## Stakes` (a spec without one is reviewed against the defaults: say so). List them under `Open` in the brief. spec-ralplan reads the spec itself; your job is to make sure the operator sees them before paying for a review.
- **Plan → build:** read the plan's `## Review record`: gate result, override line, every finding marked PARTIAL or NOT-FIXED, late findings (reported outside a confirmation cycle's diff, fixed and attested; listed at approval), unreviewed residue, lenses that ran in-session (`coverage_not_independent`). For a review run that closed HELD at its cycle cap, `get_run` gives `gate_at_close` (the unresolved and unadjudicated must-fixes, `unconfirmed_must_fix`, `late_findings`) and `close_reason`. List them under `Open`, grouped by plan step, and add the build preview below. If either shows anything, add a fourth checkpoint option, **Patch plan first**, and recommend it.

  Why patching first beats fixing mid-build: spec-ralph turns each `## Steps` entry into a task, and a lane sees only its step's text (which carries its `Depends on:` and `Files:` lines) and its pins, not the Review record. `create_impl_run` also locks the plan's hash, so the plan can't change once the run exists. An open finding reaches a builder only if it is written into the step it concerns before the run starts. Patching means: fold each finding into its step as a requirement, fix or move the Verification bullets the preview flags, log every edit in the Review record as an unreviewed post-approval edit, and leave the status line as is. The operator approves the exact edits. If they build as is instead, propose each open finding from wave 2 on as `{new:{title, plan_step, ac_refs, rationale, depends_on?}}` with its F-id (wave 1 takes only the plan's task ids). Routing is by rules: plan order, dependencies, shared files, the lane cap.

  **Build preview.** spec-ralph parses the plan into checks, dependencies and pins (`impl.mjs` `parsePlan`). Show the operator what will run:
  - **Order:** each task's `depends_on` and the `wave_1` list (the tasks with no dependencies, in plan order: what the first wave can start). Later waves start a task only once every dependency has merged, and defer one that declares a file a picked task also declares, so check the `Files:` lines too. Flag a plan with no `Depends on` line at all (routing then has plan order and file overlap only), a step that declares no file, an unknown step or a cycle (`create_impl_run` refuses these last two).
  - **Pins:** each task's pin ids and `red_first: true` for a task whose lane writes failing tests first; `merge_pins` (pins of ACs several steps deliver, checked at the wave gate, not by a lane); `unpinned_acs` (with the plan's `no test:` reason, or `null` when it says nothing); `test_runner`. `red_first` here is what the preview says would start red if the run opted in: the red-first phase is experimental and off by default (a build runs green-only unless `create_impl_run red_first: true`; known gaps, finished in 0.6), so do not offer it for real builds. A plan with no `## Pins` runs with no red phase (one warning).
  - **Every wave merge:** the first backticked command in each `## Verification` bullet (bullets with none are skipped), plus AC-table checks whose AC spans several steps. `complete` is refused unless all of them pass on the last merge, so one that cannot pass ends the build at `wave_cap` instead of `complete`. A Verification command that already fails on the base is judged by delta (only new failure lines count), so it is not a blocker by itself.
  - **Per task:** the first backticked command in a single-step AC row's "Verified by" cell. A step with no such row is `attest_only`: no automated check, the attester judges the diff alone.
  - **Step text:** each step body is cut at 12000 characters (`STEP_CLIP`) before a lane or attester sees it (a `Depends on:` or `Files:` line past the cut is appended back). A clipped step loses its tail, which is often the test list, and it is built and attested against that cut text. Flag clipped steps; the patch is to split them or move detail into a referenced file.

  - **Repos** (a plan with `## Repos`): the preview prints `workspace`, `repos` (alias → path) and each task's `repo`; every command it lists starts `SR_REPO=<alias>`, the repo it runs in. Flag a cross-repo AC with no check that reads the other side (`$SPEC_RALPH_WS/<repo dir>/...`): the gate reviews the contract, but nothing tests it.

  Flag each Verification bullet that is (a) known to fail: a PARTIAL finding or the plan itself says so; (b) one-off, paid or networked (receipts, real-API runs, Docker with network, anything marked "once"): it would repeat and bill every wave; or (c) meant to pass only after a late step (`-m final`, end-to-end): it fails every wave until then. The fix is to move these to a section whose heading does not start with "Verification", e.g. `## Receipts (run once, by hand)`, which spec-ralph does not read. Get the exact list from spec-ralph's own parser, read-only: `node ${CLAUDE_SKILL_DIR}/scripts/preview_plan.mjs <plan path>`. It prints `every_wave_merge`, the skipped bullets, `wave_1`, the per-task checks, `depends_on`, `pins` and `red_first`, clipped steps, `protected_paths`, `merge_pins`, `unpinned_acs`, `test_runner`, plan-lint `warnings` (checks that cannot prove their AC: suite-wide runners with no selector, existence-only checks, greps that already pass, trivial commands, ambiguous cells; plus missing `Depends on` or `Files:` lines and missing or inconsistent pins) and parse `problems`. Treat every warning as an open item at the ralplan → ralph boundary: a weak check lets a run pass without the behaviour existing, and a missing pin means no test is written first. Run the preview again after any patch and show the new `every_wave_merge` and `warnings`.
- **Known issues** (every boundary): read `.claude/specs/<slug>.known-issues.md` and put its count in `Open:` ("7 known issues, shipping with them"), never as blockers. At the plan → build boundary they are not patched into steps and not proposed as tasks: that is the point of the file. If the operator wants one fixed before shipping, that one is patched into its step like any open finding and its entry set to `dropped <date>: fixed before ship`.
- **Build → done:** the report's remaining failures, `returned` tasks, missing QA receipts, and its **Plan defects** section: `passed_on_base` (AC checks that passed on the run's base, so they never tested their AC) and `vacuous_on_base` (a `[new]` check that names test files its step creates, which did not exist on the base: the runner skipped them and exited 0; the harness now fails the check until they exist, so the entry names the files that were missing). Plan defects go back to `/spec-ralplan`: the fix is a check that fails without the behaviour (for a vacuous one, the step's `Files:` line names the test files and the check keeps running them), then a rebuild of the steps it covers. Also list what the operator should see before trusting `complete`: tasks closed with `resolve_task` (and the kind: `waived` and `on_base` are claims nobody built), the **Waived acceptance checks** and **Acceptance checks held by the run** sections, red-phase lanes whose reviewer left WEAK pins or that ran no red phase (`red_skipped`), iterations recorded without the TypeSafe test-edit pass (the report says the heuristic check ran on their test edits instead), and unanswered test-edit flags.

## 6. Run the stage, then come back

Invoke with the Skill tool: `skill: "spec-deep-dive" | "spec-interview" | "spec-ralplan" | "spec-ralph"`, `args` = the exact `Next:` line minus the slash. The stage's instructions load into this session and you follow them to the letter; spec-flow stays in force around them:

- Never answer a stage's `AskUserQuestion` yourself. Approvals inside a stage are the operator's own answers. Your confidence, silence, or an approval at an earlier checkpoint does not count.
- A stage's "then stop" or its offer to start the next stage ends that stage, not the flow. Go back to section 2, re-derive the stage from artifacts, then go to section 3 for the next one.
- If the stage ended without approval (Cancel, Request changes it couldn't finish, stall, error), re-derive, brief what happened and what is open, and stop.
- Context: one review stage can fill a whole session. Before a paid stage, if the conversation is already long, recommend running it in a fresh session with `/spec-flow <slug>`. State lives in the artifacts, so the flow resumes anywhere.

After stage 3 closes, run the workspace check again (the build's claims must be gone from `claims`; if not, say so), then show the final brief: outcome, integration branch, `git log --oneline --graph <branch> | head -20`, report path, QA receipts, and anything still open. A multi-repo build: one integration branch per repo (`close_impl_run`'s `repos`), with the log of each, and say the branches belong together (merge them in dependency order). Merging, pushing and opening a PR are the operator's own steps. Never do them.

**After the ship: the fix loop.** Close the final brief with the known issues the build ships with (`.claude/specs/<slug>.known-issues.md`: id, trigger, signal), and one line: "If one of these shows up, tell me what you saw." That report is a stage 0 target (section 1): deep-dive matches it to its entry, skips the trace when the entry already names the cause, and the fix runs as its own small spec `<slug>-ki-<n>`, on the light path when it fits. When that build closes `complete`, set the entry's status to `fixed by <slug>-ki-<n> on <date>`; editing a `Status` cell of the known-issues file is the second thing you write outside a stage (after the workspace marker), and you say so. A report that matches no entry is a new problem: stage 0 with a full trace.

## 7. Limits

- Each plan step changes one repo; a build changes one repo, or several repos of one workspace (a plan with `## Repos`). A repo is in at most one open build at a time. One open review run per `base_dir` (tracker): per project root, or per plan in a workspace (`<workspace>/.spec-ralph/reviews/<slug>`).
- You never close tracker runs, remove worktrees, or edit stage outputs without the operator asking.
- Stage files are the contract. If a stage's skill file changes what it reads or writes, re-read it rather than relying on this table.


For an explicit policy experiment, accept `--review-policy standard|reduced` and `--review-boundary-interval N`, retain them across stage handoffs, show the actual configuration in the build brief, and pass both to spec-ralph. Default is standard. Experiment arm labels alone do not select policy; keep labels and evaluation details out of paid lane prompts. Reduced policy stays opt-in until independent comparative evidence supports a default change.
