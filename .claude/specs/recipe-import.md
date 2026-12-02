# Environment recipe import for fresh checkouts
> Status: APPROVED by user on 2026-12-01

## Goal

A fresh clone of a repository has no `.spec-ralph/environment.json`: the recipe is git-excluded on purpose, so it never travels with `git clone`. Today a build in such a clone is refused until someone copies a recipe in by hand (as the program orchestrator did for S01 and S02) or authors one from scratch with `/spec-environment`. Add an **import**: when a checkout has no recipe file, spec-flow, `/spec-environment` and the tracker's refusal offer to copy the recipe of another checkout of the same repository, with `base_branch` set to this checkout's branch, provenance recorded outside the recipe, and the result left **unapproved** until the operator approves it the usual way.

## Project state

- Work: existing. A change to the environment-recipe flow that ships today in the spec-workflow plugin (0.25.0, tracker 1.28.0).
- What exists that the change must fit:
  - Recipe load and approval: `loadRecipe`, `approvedRecipe` (reasons `no-file` | `invalid` | `no-record` | `hash-differs`), `recordApproval`, approval records at `<state>/environments/<sha256(recipeRoot)>.json` (`plugins/spec-workflow/review-tracker/server/environment.mjs:269-342`, verified).
  - `recipeRoot`: a linked worktree uses its main checkout's recipe (`environment.mjs:76-89`, verified). Only separate clones lack a recipe.
  - Git hygiene: `recipeTracked`, `excludeRecipeDir` (`environment.mjs:344-365`, verified); called from `bin/approve-environment.mjs:103` and `bin/check-environment.mjs:256`; `ensureIntegration` writes `.spec-ralph/` to the exclude file too (`server/impl.mjs:1900-1910`, verified).
  - `secret_files` validation: each entry repo-relative, git-ignored, not named by Compose; a missing file is caught only by the preflight/trial (`environment.mjs:172-191`, verified).
  - Refusals that report a missing recipe today: `create_impl_run`/`preflight_impl_run` (`impl.mjs:2719-2724`, verified) and a deployment's `unapprovedProblem` (`impl.mjs:1508-1511`, verified); both print only the approval command, which cannot work without a file.
  - Static check: `bin/check-environment.mjs` `staticCheck` reports `exists`, problems, approval and the base_branch tip check (`check-environment.mjs:117-150`, verified).
  - Skills: `skills/spec-environment/SKILL.md` (flow steps 1-6), `skills/spec-flow/SKILL.md` stage-3 precondition (line 128) and build-preview Environment bullet (line 177), `skills/spec-ralph/SKILL.md` environment paragraphs (lines 22-24).
  - Versions: plugin `0.25.0` in `plugins/spec-workflow/.claude-plugin/plugin.json:3` and `.claude-plugin/marketplace.json:9`; `SERVER_VERSION = "1.28.0"` in `server/review-tracker.mjs:112`; all pinned by `review-tracker/test/release.test.mjs:88-92` (verified).
  - Tests: `node:test` files under `plugins/spec-workflow/review-tracker/test/`, built on temporary git repos (`environment-approval-update.test.mjs:1-20`, verified).
- Limits: do not change approval keys or approval records, `recipeTracked`/exclude rules, the build's refusal of an unapproved recipe, the S03 verification-map design, or anything in the installed plugin at `/Users/siddicky/Projects/spec-workflow`. `SERVER_VERSION` and the skills' server floors stay `1.28.0`.

## Fact base

- Codebase: single repo, `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/recipe-import/spec-workflow` (branch `program/recipe-import`, pinned at `510b1c9`).
- Research (verified):
  - Program clones' `origin` fetch URL is the local path `/Users/siddicky/Projects/spec-workflow`; that checkout's own origin is `git@github.com:siddicky/spec-workflow.git`, so "same origin URL" does not identify clone and source. Both share root commit `e310b113c129136f9af4963162b3c471ffd189f4` (verified: `git remote -v`, `git rev-list --max-parents=0 HEAD` in both).
  - Recipes on this machine: live checkout (9dadf30b, `base_branch: main`), s01 (7efc127d), s02 (105602d4); all have `secret_files: []`. s03 and s04 have none.
  - Changing `base_branch` changes the hash, so an imported recipe always needs its own approval (`approvedRecipe` compares the file hash with the record, `environment.mjs:318-323`).
- Research (unverified): none.
- User: the session brief (2026-12-01): approach "Import recipe", keep the recipe untracked; rejected tracking the recipe in git and a shared recipe lookup path.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D-1 | A new script `plugins/spec-workflow/review-tracker/bin/import-environment.mjs <repo> [--from <source>]` does the import; skills and the tracker refusal point to it. It never approves. | R1 | Deterministic, testable; provenance and "only base_branch changed" are enforced in code, not prose. |
| D-2 | Sources: the target's `origin` remote when its URL is a local path whose checkout has a recipe, plus any path the operator gives with `--from`. A source counts as the same repository when it shares a root commit with the target. No disk scan, no state-record lookup. | R1 | Covers the observed case (program clones of the live checkout) without scanning the disk. |
| D-3 | Provenance goes to the tracker state dir, `<state>/imports/<sha256(recipeRoot(target))>.json`, beside the approval records; `check-environment.mjs` shows it. The recipe itself gains nothing. | R1 | Keeps the recipe's bytes the source's except one value; nothing extra in the repo. |
| D-4 | Copy: the source's bytes with only the `base_branch` string value replaced by the target's current branch (a text edit). The script parses source and result and refuses, writing nothing, unless they are deep-equal apart from `base_branch`. A detached HEAD is refused. | R2 | Preserves formatting and key order; the check proves nothing else changed. |
| D-5 | Import only when the target has no recipe file (`no-file`). An existing file, valid or not, is never touched (`/spec-environment --revise` is the path); a tracked recipe path is refused. | R2 | No way to destroy an operator's recipe; one rule, no `--force`. |
| D-6 | `secret_files`: the entry list stays as in the source; the files are never opened, read or copied. The import prints each entry missing in the target so the operator supplies it before the trial. | R3 | Secrets never move; the recipe's bytes stay the source's. |
| D-7 | Version: plugin 0.25.0 → 0.26.0 (`plugin.json`, `marketplace.json`, `release.test.mjs` pins); `SERVER_VERSION` and every skill floor stay 1.28.0. | R3 | No tool parameter or result shape changes; fewer conflicts with S01–S04. |
| D-8 | The target's `base_branch` is the current branch of `recipeRoot(target)` (the checkout whose HEAD the static check and a build compare against). | verified: `check-environment.mjs:139-143` | Same rule the static check enforces. |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Skill text only (agent copies the file) | No code, but provenance and "only base_branch changed" are unenforced; an agent can edit more than intended. | Rejected | R1 |
| Leave as is (manual copy, documented) | Zero change; every fresh clone keeps needing orchestrator hand-holding (S03 is blocked now). | Rejected | R1 |
| Track the recipe in git / shared recipe path | Rejected by the operator in the brief: a tracked recipe lets a commit change what was approved. | Rejected | brief |
| Also list checkouts with approval records in the state dir | Program sessions each have their own state dir, so it usually adds nothing and couples import to state layout. | Rejected | R1 |
| Explicit path only | Safe but the operator always types the path even when origin is the obvious source. | Rejected | R1 |
| Provenance next to the recipe (`.spec-ralph/environment.import.json`) | Visible in the checkout, but one more file in the repo dir. | Rejected | R1 |
| Parse and rewrite JSON | Simpler, but whitespace and key order can differ from the source. | Rejected | R2 |
| Allow overwrite with `--force` | Lets an invalid recipe be replaced, at the risk of destroying an operator's file. | Rejected | R2 |
| Copy secret files with consent | Convenient, but the import would read secrets. | Rejected | R3 |
| Bump SERVER_VERSION too | Touches every skill floor and shared files for a text-only tracker change. | Rejected | R3 |

## Unconfirmed assumptions

None.

## Acceptance criteria

AC-1 **Import copies exactly.** Given a target checkout on branch `B` with no recipe and a source checkout of the same repository whose recipe has `base_branch: "main"`, `import-environment.mjs <target> --from <source>` exits 0 and writes `<recipeRoot(target)>/.spec-ralph/environment.json` whose bytes equal the source's bytes with only the `base_branch` value replaced by `B`; it prints the new hash. Fails today: the script does not exist.

AC-2 **Import never approves.** After AC-1, `approvedRecipe(stateDir, target)` returns `approved: false` with reason `no-record`, and no file exists under `<state>/environments/` for the target. The usual paths then approve it: `approve-environment.mjs <target>` with the typed hash prefix, or `check-environment.mjs --trial --expect <sha8> --approve` after a full pass. For one target, across any sequence of imports, checks and failed approvals, the imported recipe is never approved without one of those two operator actions.

AC-3 **Provenance outside the recipe.** After AC-1, `<state>/imports/<sha256(recipeRoot(target))>.json` holds: `source` (the source's `recipeRoot`), `source_sha256`, `source_approval` (the source's approval record `{sha256, approved_at}` from this state dir when one exists, else `null`), `imported_sha256`, `base_branch_from`, `base_branch_to`, `imported_at`. The recipe file holds no provenance key. `check-environment.mjs <target>` shows the provenance for an imported recipe whose hash still equals `imported_sha256`.

AC-4 **Refusals write nothing.** The import exits non-zero, names the reason, and leaves the target's recipe, exclude file and the state dir unchanged when: the target already has a recipe file (valid or not); the target's recipe path is tracked by git; the target's HEAD is detached; the source has no recipe or its recipe is not valid JSON; the source shares no root commit with the target; the source is the target (same `recipeRoot`); or the text edit cannot be verified (result not deep-equal to the source apart from `base_branch`, e.g. `base_branch` missing or duplicated).

AC-5 **Secrets never move.** With a source recipe listing `secret_files: [".env.local"]` and that file present in the source with known contents, the import leaves `.env.local` absent from the target, keeps the entry in the imported recipe, and prints that `.env.local` is missing in the target. The script never opens a secret file (a test makes the source's secret file unreadable and the import still succeeds).

AC-6 **Git hygiene and source untouched.** After AC-1, `git -C <target> check-ignore -q .spec-ralph/environment.json` succeeds (the exclude rule is added when no rule ignores it), and the source checkout's recipe bytes, approval record and `git status --porcelain` are unchanged.

AC-7 **Candidates.** `import-environment.mjs <target>` with no `--from` lists candidates and writes nothing: the target's `origin` when its URL is a local path whose checkout has a recipe and shares a root commit, with that recipe's path, hash prefix, `base_branch` and whether this state dir approves it. With no candidate it says so and names `--from <path>`. A remote (non-path) origin is never contacted.

AC-8 **The tracker's refusal names the import.** For a repo whose recipe reason is `no-file`, the problem returned by `preflight_impl_run`/`create_impl_run` and by a deployment's unapproved check names the import command for that repo (`node <server root>/bin/import-environment.mjs <repo>`) and `/spec-environment`, instead of the approval command. For `invalid`, `no-record` and `hash-differs` the message is unchanged.

AC-9 **Skills offer the import.** `spec-environment` SKILL.md: when `check` reports no recipe file, it runs the import's candidate listing and asks **Import from <candidate>** · **Create from scratch** · **Stop**; on Import it runs the import, then continues at its check/trial/approve steps (step 5-6) exactly as for a written recipe, with no approval of its own. `spec-flow` SKILL.md: the stage-3 precondition and build-preview Environment bullet offer **Import a recipe** (through `/spec-environment`) besides **Create the recipe** when the reason is `no-file`. `spec-ralph` SKILL.md names the import beside `/spec-environment` where it handles a missing recipe. (Docs: checked by reading the files at the gate.)

AC-10 **Version.** Plugin version is `0.26.0` in `plugins/spec-workflow/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`, and `release.test.mjs` pins it; `SERVER_VERSION` stays `1.28.0`. Fails today: 0.25.0.

## Stakes

- Never acceptable: an imported recipe counts as approved without the operator's own approval (terminal command or a full-pass trial); a secret file's contents are read or copied; the source checkout (its recipe, approval record, git state) is modified; an existing recipe in the target is overwritten.
- Routine scale and workflow: a handful of clones per program wave, one operator; the common case is a program clone whose `origin` is the live checkout `/Users/siddicky/Projects/spec-workflow`.
- Acceptable to ship and fix later: a candidate not offered (the operator types `--from`), a stale source recipe that fails the trial (the trial says so), provenance left behind after the operator deletes and rewrites the recipe by hand.

## Non-goals

- Tracking the recipe in git; a shared recipe lookup path; changing approval keys or records.
- Discovering sources by scanning the disk or by the state dir's approval records.
- Copying secret files, or any file other than the recipe.
- Changing the S03 verification-map design. Interaction named: S03's map is "git-excluded like the recipe", so it also does not travel with a clone; this import copies only `environment.json` and does not import maps.
- Workspace-level (`--workspace`) import in one call: the script takes one repo; spec-environment runs it per repo of a workspace.
- Bumping `SERVER_VERSION` or skill floors.

## Open items

None.

## Ambiguity

Score 8%, threshold 10% (source: default). Weight changes: none.

| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Approach | 3 | Locked | R1 |
| 2 | Project state | 3 | Locked | R3 + verified lines |
| 3 | Source discovery and identity | 3 | Locked | R1 |
| 4 | Copy semantics | 3 | Locked | R2 |
| 5 | Provenance location | 2 | Locked | R1 |
| 6 | secret_files | 2 | Locked | R3 |
| 7 | Entry points | 2 | Assumed | brief; confirmed at the gate |
| 8 | Existing recipe | 2 | Locked | R2 |
| 9 | Approval unchanged | 2 | Locked | brief, `approve-environment.mjs` |
| 10 | Stakes | 2 | Locked | R2 |
| 11 | Acceptance | 2 | Assumed | confirmed at the gate |

## Challenge mode

None run: three rounds each weighed the smallest option (leave as is, skill text only, explicit path only) against the chosen one.
