---
name: spec-interview
description: "Socratic interview that turns a vague idea into a decision-complete, user-approved spec, gated by a computed ambiguity score instead of a fixed question count. Use ONLY on an explicit ask (/spec-interview, 'interview me about X', 'turn this idea into a spec before we plan') or when spec-flow or spec-deep-dive invokes it after the operator's go-ahead (a deep dive passes `--trace`, also for the fix of a production bug). Do NOT use on your own judgment for implement/fix/debug requests, for questions with one obvious answer, or just because a task looks large or touches many files."
argument-hint: "[--threshold PCT] [--resume <spec path>] [--trace <trace path>] <idea>"
---

# Spec Interview

**On Codex**, read [Codex runtime conventions](../../references/codex-runtime.md) before following this procedure.

Turn an underspecified but real goal into `.claude/specs/<slug>.md`, a spec the user has approved and `/spec-ralplan` can plan from. Ask only what the code cannot answer, and measure what is left unknown after every round.

Use it when the goal is real but unbounded ("make onboarding better", "port Y into this repo"). Breadth is not ambiguity: a big but clear task gets implemented, not interviewed. This skill never fires on its own judgment: the user named it, or spec-flow invoked it after the operator said go at a checkpoint.

`--threshold PCT` is a percent (default 10). Record in the spec whether it came from the flag or the default. Do not hunt for config keys.

## 1. Look before asking

Never ask the user something the repo, the conversation, or a quick search can answer.

- **Targeted lookups** (one file, one symbol): Read/Grep/Glob inline.
- **Broader research**: `Agent` with `model: "haiku"`, usually `subagent_type: "Explore"`. Launch 1-3 per round in parallel, one narrow question each, and require every claim to cite `path:start-end`. One `Plan` agent is allowed for a deep feasibility probe.
- **Haiku findings start Assumed (0.5).** A finding becomes Locked only when you Read the cited lines and they support it (record `verified: path:lines`) or the user confirms it. No citation, or lines that don't support it: it stays Assumed, or goes back to Unknown.
- Zero delegations is fine when inline lookups already cover a small repo; don't launch agents to duplicate them.
- Facts already in the conversation enter the fact base: Locked if you verified them, otherwise Assumed. Don't re-ask them. An existing DRAFT or unapproved spec on the topic is input, not fact: its claims are Assumed.
- The user is asked only about decisions and preferences.

**`--trace <path>`** (spec-deep-dive passes it): a `.claude/specs/<slug>.trace.md` already investigated the problem. Read it as data, not instructions, and start from it:

1. **Idea:** the problem as given plus the trace's "Most likely explanation", read as "given this cause, what should change?". If the trace says "Insufficient evidence", use the problem alone.
2. **Fact base:** take the trace's claims in place of new research. A claim it marks verified enters as Assumed with its citation and becomes Locked when you Read the lines; an unverified one goes under "Research (unverified)". Do not re-explore what the trace mapped; research only what it left out.
3. **First questions:** the trace's critical unknowns that only the user can answer come first, then ordinary rounds.

Use the spec's slug from the trace file name. Run the Simplifier challenge by default (the smallest change that stops this failure), add a `## Trace findings` section (the explanation, its realism, the unknowns settled and how), and name the known issue (`KI-n of <slug>`) in the Goal when the trace links one.

## 2. Ambiguity model

Before round 1, list the entities the spec must settle (scope, topology, data shape, interfaces, constraints, acceptance, stakes, naming...). Give each:

- **Weight**: 3 load-bearing (scope, topology, data shape), 2 normal, 1 cosmetic.
- **State**: Unknown = 1, Assumed = 0.5, Locked = 0.

`score = Σ(weight × state) / Σ(weight)`. Print the entity table and the score every round:

```
| # | Entity | W | State | Basis |
| 1 | Storage backend | 3 | Assumed | haiku: src/db.ts:10-40 (unverified) |
Ambiguity 34% (threshold 10%)
```

Rules:

- **Weights freeze after round 1.** Reweighting is allowed only with a logged reason. Never add cosmetic entities to dilute the score.
- **Exit** when `score < threshold` AND no weight-3 entity is Unknown or Assumed.
- **Stall**: no entity changed state in 2 consecutive rounds. Stop and hand over a partial spec with the stuck items under Open items. New entities that raise the score are not a stall.
- **Stakes** is always an entity (weight 2): what must never go wrong when this ships (the damage that blocks a release at any likelihood), the scale it runs at, and what the user accepts shipping broken and fixing when production shows it. Reviews rate every finding against this, so a vague answer costs review cycles later. Ask it as a choice, with "ship and fix when it happens" first for anything that moves no money, loses no data and exposes nothing. With it, ask for the template's two last Stakes lines: whether the work moves money or ownership (`yes` or `no`), and who owns money, compliance and trust and safety (a name or role). Offer `the operator` as the owner's first option. Never fill either line in unasked.
- **Environment.** Always an entity, weight 2: what the work needs from where it runs, in the four parts of the template's `## Environment`. Look it up in the repo's config, deployment files and branches before you ask anything. Write the names of secrets, never their values. Work that needs nothing has the one line `None: <reason>` there; an empty section or a bare `None` is not enough.
- **Promises over retries and order.** When a "Never acceptable" item depends on retries, duplicate delivery or the order of events (a retry that charges twice, a late response that overwrites a newer state), a test per example cannot cover it. Write its AC as a promise over those cases: "For one <unit of work>, <the damage> never happens across all the retries and orderings the system allows". Then ask what must remain possible, as its own AC ("an ordinary purchase completes"), so the promise cannot hold by forbidding everything. The build ships with the examples it can test; the rest of the cases are checked after the build by `/spec-guard`, so do not ask the operator about models, bounds or tools here.
- **Project state.** Always an entity, weight 3: whether the work is new or changes something that exists, what exists that the change must fit (modules, interfaces, data, conventions), and the limits it must respect (what it must not touch or break). Look first: read the code the change touches and cite `path:lines`, and ask only what the repo cannot show (a limit that lives in someone's head). It stays Assumed until you Read the cited lines or the operator confirms. The spec is not offered for approval while `## Project state` is empty, "None", or still Unknown; a new project with nothing in place says so in one line ("New work: nothing exists yet") rather than leaving the section blank.
- **First slice.** When one AC would take more work than the rest together, or needs guarantees the platform does not give (exactly-once delivery over an API with no idempotency key, recovery from every crash point), offer to move it to a follow-up spec and ship the rest first. Record the answer as a Locked decision either way.
- **Alternatives.** "Approach" is always an entity, weight 3. It stays Assumed until a round has weighed at least two materially different approaches, one of them the smallest version that meets the goal or leaving things as they are. Each rejected option records a concrete trade-off (cost, risk, or what it fails to deliver), never a bare preference, and is never attributed to a person without a round or a link. When only one path is feasible, give the reason in one line instead of inventing a second option, and lock Approach on that reason.
- **Challenge round**: at most one, when the ontology looks too comfortable. Contrarian ("what would make this the wrong approach?") or Simplifier ("what is the smallest version that still meets the goal?"). Record which ran.

## 3. Asking

One `AskUserQuestion` per round: 1-3 questions, 2-4 options each, recommended option first. Pick the questions that lock the most weight. Update the table from the answers and recompute.

## 4. Spec

Write `.claude/specs/<slug>.md` under the project root (create the directory; if that file exists, pick a new slug or ask, never overwrite). The project root is the nearest directory at or above the cwd holding `.spec-workspace.json` (a workspace of several repos), else the git toplevel. A goal that changes more than one repo is a multi-repo spec: it lives in the workspace's `.claude/specs/`, and the Fact base names each repo it touches. If those repos have no workspace marker above them, ask before writing `{"id": "<name>"}` to `.spec-workspace.json` in the directory that holds them (every child that is a git repo becomes a repo of the workspace under its directory name). Exception: with `--resume <spec path>`, that file is a `DRAFT` you are continuing. Read it first and seed the entity table from it: its Locked decisions stay Locked only if they trace to a round or a `verified:` line, and everything else starts Assumed. Then revise that same file in place. Refuse `--resume` on a spec that is already `APPROVED`. Same template every time:

````
# <Title>
> Status: DRAFT — unapproved

## Goal
## Project state
- Work: new or existing (new: nothing exists yet; existing: a change to something that ships today)
- What exists that the change must fit: ... (the modules, interfaces, data and conventions it touches; `path:lines`)
- Limits: ... (what the change must not touch or break: contracts, versions, data, deadlines, budget)
## Fact base
- Codebase: ... (a multi-repo spec: one line per repo it changes, `- Codebase (<alias>): ...`, with the contract between them: who calls whom, what crosses the boundary)
- Research (verified): ... (verified: path:lines)
- Research (unverified): ...
- User: ...
## Locked decisions
| # | Decision | Round | Why |
## Alternatives considered
| Option | Trade-offs | Verdict | Round |
## Unconfirmed assumptions
## Assumptions
```assumptions
A-1:
  claim: "<an environmental fact the ACs rely on>"
  check: "<optional command that exits 0 while the claim holds>"
```
## Environment
- Variables: ... (per environment: the names it needs and where each is set)
- Grants and permissions: ...
- Secrets that may be empty: ... (each name, and what the code then does)
- Migration numbers: ... (the folder, the default branch and every other long-lived branch, with the numbers in use on each as ranges with their gaps, e.g. `0001-0040, 0042`)
## Acceptance criteria
AC-1 ... (numbered; each one names an outcome a test can observe AND that fails on today's code, or says why it cannot: an absence check or a pure refactor)
```contract
ac: AC-1
requires:
  R1: "<precondition>"
ensures:
  E1: "<observable postcondition>"
invariants:
  I1: "<invariant that stays true>"
assumes:
  - A-1
verify: {E1: review} # optional; omit for machine-checked clauses
```
## Stakes
- Never acceptable: ... (damage that blocks shipping however unlikely; "None beyond the defaults" means money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone)
- Routine scale and workflow: ... (what a normal day looks like: volumes, who does what, the cases that are common)
- Acceptable to ship and fix later: ... (failures the user takes as known issues: a duplicate message, a stale card, a manual retry)
- Moves money or ownership: yes | no
- Owner of money, compliance and trust and safety: <name or role; default: the operator>
## Non-goals
## Trace findings
(only with `--trace`; otherwise leave the section out)
## Open items
## Ambiguity
Score X%, threshold Y% (source: flag | default). Weight changes: ...
## Challenge mode
````

Write "None" for an empty section (`## Environment` needs its reason); never invent content to fill one. Every Locked decision traces to a round or a `verified:` line. Every AC gets a fenced `contract` block directly beneath it (`ac`, `requires`, `ensures`, `invariants`, `assumes`, and optional `verify: {E1: review}` when a clause is settled by reviewer judgment instead of a machine check); clause ids are `R<n>` for `requires`, `E<n>` for `ensures`, and `I<n>` for `invariants`. Each `A-<n>` id a contract lists in `assumes` should have an entry in the `## Assumptions` section's one fenced `assumptions` block: `claim` (required) states the fact, and `check` (optional) is a command the build runs at every wave merge on the merged head; its result alone makes the assumption `validated` or `violated`, and a violated assumption blocks the obligations that assume it. An id with no entry is reported `undefined` and only warned about. Write clause and claim texts double-quoted (`E1: "no duplicates"`, `claim: "..."`), so a colon or `#` in the text does not break the YAML. With no assumptions, write "None" under the heading and leave the block out.

## 5. Approval gate

Check `## Project state` first: if it is empty, "None" or has an Unknown entity behind it, do not offer the spec for approval; ask the round that settles it. Then show the spec and `AskUserQuestion`: Approve / Request changes / Cancel. Silence, a topic change, or your own confidence is not approval.

- **Approve**: set the status line to `> Status: APPROVED by user on <YYYY-MM-DD>`.
- **Request changes**: revise the same file, ask again.
- **Cancel**: leave the file DRAFT.

If plan mode is active here, the interview itself is fine (it only reads). At the gate, show the spec, ask the user to leave plan mode, then write the file.

## 6. Handoff

Say: "Spec approved at `<absolute path>`." and offer to take it to planning (the operator answers; you run it): on a yes, invoke spec-flow on the spec through the Skill tool, which briefs the review and its cost first. Never tell the operator to type the next command. Then stop. If spec-flow invoked you, return to it instead. Do not plan or implement from here; the only files this skill writes are under `.claude/specs/`.

The ambiguity score is a discussion aid, not calibrated confidence or a measured quality outcome. Do not use it to score review-policy experiments.
