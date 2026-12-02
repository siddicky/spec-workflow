# Plan: Environment recipe import for fresh checkouts
> Status: APPROVED by user on 2026-12-02 (approved by the orchestrator under operator delegation: "Just finish the goddamn build")

Spec: `.claude/specs/recipe-import.md` (APPROVED by user on 2026-12-01).

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | origin/main (= program/recipe-import, 0 ahead / 0 behind) | 510b1c9d1192236dc29383ac121e2623e989f67b |

## Context

A fresh clone has no `.spec-ralph/environment.json` because the recipe is git-excluded on purpose. A linked worktree already shares its main checkout's recipe (`recipeRoot`, `plugins/spec-workflow/review-tracker/server/environment.mjs:76-89`), so the gap is separate clones only: for example, the program clones whose `origin` is the local path `/Users/siddicky/Projects/spec-workflow`.

This plan adds `bin/import-environment.mjs`. It copies a recipe from another checkout of the same repository (one sharing a root commit), changes only `base_branch`, records provenance in the tracker state dir and never approves. The tracker's `no-file` refusals and three skills point to it, and the plugin version goes to 0.26.0.

All paths below are relative to the repo root. `RT` = `plugins/spec-workflow/review-tracker`. Every test command runs from the repo root.

**Test naming and the pin wrapper.** Every new test's name starts with the pin id it covers, followed by a space (`test("P-1.1 copies the bytes ...")`). Each AC check runs its test file through `RT/test/helpers/expect-tests.mjs <file> <pin id>...` (step 1). The wrapper fails unless every listed pin id has exactly one test (at any nesting depth) that ran and passed, with no skip or todo. A file that registers no test, a test that is skipped, or a renamed pin all fail the check. Node's own summary counts an empty file as `pass 1`, so a bare `node --test` cannot show this (probed on Node v26.13.0).

## Stakes

- Never acceptable: an imported recipe counts as approved without the operator's own approval (terminal command or a full-pass trial); a secret file's contents are read or copied; the source checkout (its recipe, approval record, git state) is modified; an existing recipe in the target is overwritten.
- Routine scale and workflow: a handful of clones per program wave, one operator; the common case is a program clone whose `origin` is the live checkout `/Users/siddicky/Projects/spec-workflow`.
- Acceptable to ship and fix later: a candidate not offered (the operator types `--from`), a stale source recipe that fails the trial (the trial says so), provenance left behind after the operator deletes and rewrites the recipe by hand.

## Steps

### Step 1: the import command copies a recipe and refuses everything else

Depends on: none
Files:
- `plugins/spec-workflow/review-tracker/bin/import-environment.mjs`
- `plugins/spec-workflow/review-tracker/server/environment.mjs`
- `plugins/spec-workflow/review-tracker/test/environment-import.test.mjs`
- `plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs`
- `plugins/spec-workflow/review-tracker/test/helpers/expect-tests-reporter.mjs`
- `plugins/spec-workflow/review-tracker/test/expect-tests.test.mjs`
- `plugins/spec-workflow/review-tracker/test/expect-tests-trailing-space.test.mjs` (removed)
- `plugins/spec-workflow/review-tracker/test/expect-tests-unicode-separator.test.mjs` (removed)
- `plugins/spec-workflow/review-tracker/server/native-fs.mjs`
- `plugins/spec-workflow/review-tracker/test/environment-import-source-never-written.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/environment.mjs` (recipeRoot, recipeTracked, excludeRecipeDir, secretFilesOf, stateDirFor), `plugins/spec-workflow/review-tracker/bin/approve-environment.mjs` (CLI shape, isMain), `plugins/spec-workflow/review-tracker/bin/check-environment.mjs` (checkEnvironment, 217-268), `plugins/spec-workflow/review-tracker/test/helpers/node-report.mjs` (childEnv, NO_TEST), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (installFakeDocker)

**Starting point.** This step continues build `i-7b36c631`. The lane's first two actions are `git merge --ff-only 1e84352` (that build's integration head; it descends from the base `510b1c9` and holds this step, step 4, step 6 and the gate fixes F-004/F-005, each merged and gate-reviewed there) and then `git merge --no-edit 3386611` (branch `spec-ralph/recipe-import-7b36c631/T-8-l10`: the fixes for that build's gate findings F-001 to F-003 and its reviewers' R-1 and R-2; it merges onto `1e84352` without conflict, probed 2026-12-02). It then changes only what those two lack: the rule **The source is never written** below and its pin P-6.3 (which closes that branch's open R-3, a dangling source exclude symlink). Everything else in this step is already there and stays as it is.

**The pin wrapper.** `test/helpers/expect-tests.mjs <test file> <pin id>...` works as follows:
- It spawns `node --test --test-reporter=tap --test-reporter-destination=stdout --test-reporter=<reporter> --test-reporter-destination=<temp file> --test-name-pattern=<^(id1|id2...) with dots escaped, each followed by a space> <file>`, using `childEnv()` from the repo root. (Node accepts several reporter pairs; probed on v26.13.0.)
- `<reporter>` is `test/helpers/expect-tests-reporter.mjs`, a `node:test` reporter that writes one JSON line per `test:pass`/`test:fail` event (type, `name` exactly as Node registered it, `nesting`, `details.type`, `skip`, `todo`, the event's field names), then an end marker. Pins are judged from these lines only, never from names, directives or types parsed out of TAP text.
- It fails closed (exit 1, reason on the summary line) when the events cannot be trusted: the file is missing, not UTF-8, has a non-JSON line, no end marker or lines after it; an event lacks a string name or a `'test'`/`'suite'` type, or has a field the wrapper does not know (such as `expectFailure`); or the event count, or failed-event count, differs from the count of `ok`/`not ok` lines in the TAP output.
- An entry *belongs to* a pin when its name starts with `<id> `. It exits 0 only when all of these hold: the child exits 0; there is no `not ok` entry; every listed id has at least one belonging entry of `type: 'test'` that is `ok` with no directive; and no entry reported in the run, whatever its name or depth (a pin test's subtests included), is `not ok` or carries SKIP or TODO. A `describe` named after a pin never counts by itself. Each pin id is exactly one test: the wrapper also fails when more than one belonging entry of `type: 'test'` exists, so a pin's whole behaviour sits in its one test (it may use `t.test` subtests with other names) and no part of it can hide in a separately skipped test.
- In every outcome it first writes the child's complete TAP stdout to its own stdout unchanged (so the harness reads the runner's own report and counts), then one summary line `expect-tests: <file>: <passed ids> passed[; missing or failing: <ids>]`.
- Otherwise it exits 1, and the summary line names each missing or failing id.
- With no ids it exits 2.

**The import command.** Add `bin/import-environment.mjs <repo> --from <source>` with the CLI shape of `approve-environment.mjs`: an exported `importEnvironment({argv, stdout, stderr, env})` that returns the exit code, and an `isMain` guard. It reads files only through the synchronous functions of the default-imported `fs` module object (`import fs from "node:fs"`; never `fs.promises` or a callback API), and every git process it or the `environment.mjs` helpers it calls start goes through one spawn site, so a test can observe every file and process call by patching those two objects. The `environment.mjs` helpers it calls get only a checkout root, the state dir or the parsed recipe, never a path under a secret entry.

**Rules for every call the import reaches** (from the first build's R-1 to R-13; regression tests in `test/environment-git-*` and `test/environment-import-*`):
- **One git spawn site, failing closed.** `environment.mjs` replaces its `git` helper (lines 65-66; the named `spawnSync` import, line 11) with an exported `gitExact(args, {cwd, okExits})` calling `cp.spawnSync` on a default `import cp from "node:child_process"`. Exit 0 returns git's exact stdout bytes; an exit listed in `okExits` (a "not found" status git documents for that query: exit 1 of `ls-files --error-unmatch`, `check-ignore -q`, `symbolic-ref -q`) returns a typed "absent"; any other exit, a signal or a spawn error throws `GitFailed` with git's stderr. Every git call in both files goes through it (the import's `git()` only delegates); no caller turns the throw into a default. The one exception, `failOpen: true`, is passed only by the preflight pass-record key (its base behaviour). A test fails if any other line of either file spawns `git`.
- **Exact values.** git output, branch names, paths and recipe bytes are used exactly: one value per git query, strict UTF-8 ending in git's one newline, never trimmed; a line break inside a value, or bytes that are not UTF-8, refuses. The bytes written outside the `base_branch` literal equal the source's.
- **Paths as the OS resolves them.** A new `server/native-fs.mjs` exports `nativePath(p)` (`fs.realpathSync.native` on the longest existing prefix, the missing rest appended; never `path.resolve`/`normalize` first, which collapses `link/..`) and `readIfExists(file)` (`null` only for ENOENT). `stateDirFor` and the state dir root resolve through `nativePath`. Only ENOENT means absent; any other fs error is a refusal.
- **Decide, then write.** Every check, the exclude update included, runs before the first write. The exclude file is read once (`planExcludeRecipeDir(target, {strict: true})`: path, bytes, mode and new bytes; a regular file or absent, and writable); the write applies that plan through a temp file and a rename and reads nothing again. If a step after the recipe is published fails, the recipe is removed; every cleanup checks its result, and one failing with anything but ENOENT exits 1 naming the path left behind.
- **Roots resolved once.** The target and source roots and the state dir are resolved once at the top of `importEnvironment` and passed on (`recipeTracked(root, {resolved: true})`, `approvalFile(stateDir, root, {resolved: true})`); each root-resolution git query runs at most once per checkout per import.
- **The source is never written** (Stakes; build `i-7b36c631` F-001, R-1 to R-3). Before the first write, the import compares every path it will create, replace or remove (the recipe directory and file, the recipe's temp file, the exclude file and the exclude's temp file; from step 2 on also the provenance directory `<state>/imports`, its staging file and the record) with the source's git state paths: the source's exclude file as `git rev-parse --path-format=absolute --git-path info/exclude` names it, followed through each symlink hop with `fs.readlinkSync` even when the last target does not exist (at most 40 hops; a loop or a longer chain refuses), and the source's git dir and common dir. Paths are compared by identity, not by spelling: a path's identity is the device and inode of its nearest existing ancestor (resolved with `nativePath`) plus its remaining components, every one of them compared after Unicode NFC normalization and `toLowerCase` (so `target/.git/INFO/exclude` with `target/.git/info` absent is the same path as `target/.git/info/exclude`). The import refuses, writing nothing, when a path it would write is one of those files or lies inside the source's git dir or common dir, and the refusal names both paths. A refusal that was not needed (two files on a case-sensitive volume whose names differ only by case) is acceptable; a write into the source is not. The existing check that a written path inside the source checkout lies inside the target checkout stays. A path another process changes during the import is out of scope (the class of KI-11).

**For existing callers of `environment.mjs`:** approval logic, keys and record format are unchanged (a path with a symlink followed by `..` now resolves natively: KI-6). A recipe-root or tracking query git answers with a fatal error (exit 128) now throws instead of reading as "not a linked worktree" or "untracked"; paths resolve natively. Its other new exports are those named here and step 2's import-record helpers. Its existing `environment*.test.mjs` tests must still pass.

Exit codes: 0 imported, 1 refused, 2 usage error. The order of operations:

1. Resolve each argument with `nativePath` (it must exist), then `target = recipeRoot(<target>)`, `source = recipeRoot(<source>)` and `stateDir = stateDirFor(env)`, once each. A path holding a line break or control character refuses (git's line output cannot carry it exactly).
2. Refuse, writing nothing, in this order:
   - `source === target`;
   - `recipeTracked(target, {resolved: true})` (the path is in the index, whether or not the file is in the worktree);
   - the target recipe path exists (`fs.lstatSync`, so a dangling symlink counts);
   - an approval record exists for the target (`fs.existsSync(approvalFile(stateDir, target, {resolved: true}))`; `approvalFile` is exported for this; a `false` is confirmed with `nativePath` on the record path). The message names the record's path, says the import will not proceed while a record exists for this checkout, and gives the ways forward: `delete <record path> if that earlier approval should not stand, or create a recipe with /spec-environment <target>`. The record is not read beyond existence and never changed.
   - `git -C <target> symbolic-ref --short -q HEAD` exits 1 (detached HEAD). The branch name is the full ref minus `refs/heads/`, never git's shortened form;
   - `fs.lstatSync` shows `<source>/.spec-ralph` is not a real directory or `<source>/.spec-ralph/environment.json` is not a regular file with one link (a symlink, a hard link, or missing): this check runs before anything under the source's `.spec-ralph/` is opened;
   - the source recipe bytes (read once, step 3) are not valid JSON;
   - the root-commit sets of the two checkouts do not intersect. Each set comes from `git rev-list --max-parents=0 HEAD` through an exported helper `rootCommits(dir)` in `import-environment.mjs` (through `gitExact`; output that is not one object id per line refuses). An empty set never matches.
3. Only after the `lstat` refusal above passes, read the source recipe bytes with one `fs.readFileSync` of the recipe path (with `O_NOFOLLOW`). No other path under the source is passed to any `fs` function or to any child process argv. `secret_files` entries are never resolved, opened or stat'ed in the source.
4. **Text edit.** Find the value of the single top-level `"base_branch"` key by scanning the JSON text with a depth-tracking tokenizer, not a regex over the whole file. Replace only that string literal with `JSON.stringify(<target branch>)`. Refuse when the top level has zero `base_branch` keys or more than one, or when its value is not a string.
5. **Verify.** `JSON.parse` the source and the result. Refuse unless the result's `base_branch` equals the target branch and the two objects are `isDeepStrictEqual` once `base_branch` is deleted from each.
6. **Write** `<target>/.spec-ralph/environment.json`: `mkdir -p`, a temp file there, `fs.linkSync(tmp, final)` (EEXIST, a file that appeared meanwhile, is a refusal), unlink the temp, then apply the exclude plan (`excludeRecipeDir(target, plan)`); on failure remove the recipe, as the rules say.
7. **Print** the written path; the new sha256 and its 8-character prefix; `base_branch <from> -> <to>`; for each `secretFilesOf(recipe)` entry missing under the target (checked only there), `missing secret file: <entry> (supply it before the trial; it is never copied)`; and `approve it with /spec-environment <target> (trial) or node <RT>/bin/approve-environment.mjs <target>`.

The command never calls `recordApproval` and never writes under `<state>/environments/`.

Acceptance condition: the AC-1, AC-4, AC-5 and AC-6 checks pass, and so do the rules' regression test files. `expect-tests.mjs environment-import.test.mjs P-2.1 P-2.2 P-2.3 P-2.4 P-2.5 P-2.6` passes too; AC-2's check runs the same pins again at step 7.
Falsifying example: an implementation that does `JSON.stringify({...src, base_branch})` passes a test that only parses the result. It fails P-1.1, which compares bytes against a source with 4-space indentation and `base_branch` as the third key.

### Step 2: provenance is recorded in the state dir and shown by the static check

Depends on: step 1
Files:
- `plugins/spec-workflow/review-tracker/bin/import-environment.mjs`
- `plugins/spec-workflow/review-tracker/server/environment.mjs`
- `plugins/spec-workflow/review-tracker/bin/check-environment.mjs`
- `plugins/spec-workflow/review-tracker/test/environment-import-provenance.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/environment.mjs` (approvalFile, readJson, writeJson, lines 295-342; approval record shape repo, sha256, approved_at), `plugins/spec-workflow/review-tracker/bin/check-environment.mjs` (staticCheck per-repo entry, lines 115-150; checkEnvironment JSON output, lines 217-268)

**Starting point.** The lane's first action is `git merge --no-edit 4f18d32` (branch `spec-ralph/recipe-import-7b36c631/T-2-l7`, this step's work from build `i-7b36c631`). The merge conflicts in one place, the `import { ... } from "../server/environment.mjs"` list of `bin/import-environment.mjs`; the resolution keeps every name from both sides. It then changes only what that branch lacks: the failure rule below (that build's R-1, KI-24), and adds the provenance directory, staging file and record to step 1's **The source is never written** guard, so the check runs before the first write of the import and refuses with nothing written.

**A provenance write that fails rolls the import back.** The record is part of a successful import (AC-3). When writing it fails, the import removes the recipe it published (step 1's rollback rule: every cleanup checks its result, and one failing with anything but ENOENT names the path left behind), writes nothing else, and exits 1 naming the record path and the error. The reviewer's test `test/environment-import-provenance-write-failure.test.mjs` (in `.spec-ralph/7b36c631/repros/T-2/R-1.src`, with `<state>/imports` a regular file) becomes P-3.6 in `environment-import-provenance.test.mjs`.

In `environment.mjs`, add `importFile(stateDir, repo)`, which is `<stateRoot>/imports/<keyOf(repo)>.json` (the same key as `approvalFile`), plus `writeImportRecord` and `readImportRecord`. `approvalFile`'s path, `recordApproval` and `approvedRecipe` do not change.

After a successful write in step 1's command, and only then, the command writes this record:

`{target, source, source_sha256, source_approval, imported_sha256, base_branch_from, base_branch_to, imported_at}`

- `target` and `source` are the two `recipeRoot`s.
- `source_approval` is `{sha256, approved_at}`, copied as stored from this state dir's approval record of the source (`readJson(approvalFile(stateDir, source))`) when one exists, even when its `sha256` differs from the source file. It is `null` when there is no record.
- `imported_at` is an ISO-8601 timestamp.
- Nothing is written to the state dir for the source.

In `staticCheck`, an entry whose `readImportRecord` exists gets `import: {source, source_sha256, source_approval, imported_at, current}`, where `current` is `loaded.sha256 === imported_sha256`. With no record the entry has no `import` key, so existing shapes are unchanged.

Acceptance condition: the AC-3 check passes.
Falsifying example: writing the provenance as an `"_import"` key inside the recipe passes a test that only reads the record file. It fails P-3.2, which asserts the recipe's top-level keys equal the source's.

### Step 3: with no `--from`, the command lists candidates and writes nothing

Depends on: step 2
Files:
- `plugins/spec-workflow/review-tracker/bin/import-environment.mjs`
- `plugins/spec-workflow/review-tracker/test/environment-import-candidates.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/environment.mjs` (loadRecipe, approvedRecipe, recipePath), `plugins/spec-workflow/review-tracker/bin/import-environment.mjs` (rootCommits and the git helper, from step 1)

With no `--from`, `import-environment.mjs <repo>` reads `git -C <target> config --get remote.origin.url`. That is local config only; `remote get-url`, `fetch`, `ls-remote` and `remote show` are never run.

- A local URL is an absolute path, or a `file://` URL whose path is an existing directory. A local candidate is listed when it passes step 1's `lstat` guard (a real `.spec-ralph` directory holding a regular `environment.json` with one link; this check runs before `loadRecipe` or `approvedRecipe` reads anything) and shares a root commit with the target. A candidate whose recipe path is a symlink is reported as `origin <path>: recipe is a symlink: not a candidate`, one whose `.spec-ralph` is a symlink (decided by `lstat` of the directory before anything under it) as `origin <path>: .spec-ralph is a symlink: not a candidate`, and one whose recipe has more than one link as `origin <path>: recipe is a hard link: not a candidate`. It is shown in text and in `--json` `candidates[]` as `{root, recipe_path, sha8, base_branch, approved_here}`:
  - `root` is the candidate's `recipeRoot`;
  - `recipe_path` is `recipePath(root)`;
  - `approved_here` is `approvedRecipe(stateDir, root).approved`.
- Any other URL (`git@…`, `https://…`, `ssh://…`, or a relative path, the last a known issue) is reported as `origin <url> is not a local path: not a candidate`.
- With no candidate the command prints `no candidate found; pass --from <path to another checkout of this repository>`.

Either way it exits 0 and writes nothing. `--json` works in both modes: `{candidates:[...], note}` for a listing, and `{written, sha256, base_branch_from, base_branch_to, missing_secret_files}` for an import.

Acceptance condition: the AC-7 check passes.
Falsifying example: listing the origin whatever its root commits are passes a test whose origin is a clone. It fails P-7.2, where an unrelated repo at the origin path must not be listed.

### Step 4: the tracker's no-file refusals name the import

Depends on: step 1
Files:
- `plugins/spec-workflow/review-tracker/server/impl.mjs`
- `plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs`
- `plugins/spec-workflow/review-tracker/test/environment-import-refusal.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (unapprovedProblem lines 1505-1515, used by Orb.deploymentSource at line 1623; approveCommand and the creation/preflight refusal, lines 2636-2724), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (approvedEnvironment and notApproved, lines 77-98, carry reason and repo), `plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs` (P-5.1, lines 221-236, whose last assertion expects the approval command for a repo with no recipe file), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (makeRepo with recipe none, createNewRulesBuild, refused, installFakeDocker)

**Already built.** This step's work is in step 1's starting point (`1e84352` holds build `i-7b36c631`'s T-4, merged at its wave 7 and gate-reviewed, plus the gate fixes F-004/F-005 to P-8.1 and P-8.4). Once step 1's task is done, the build closes this task `landed_by` step 1's task (`resolve_task`), so its AC-8 check becomes step 1's and runs at every merge. No lane runs for it unless that check fails.

In `impl.mjs`, add `importCommand(repo)`, which is `node ${H.shq(path.join(SERVER_ROOT, "bin", "import-environment.mjs"))} ${H.shq(repo)}` (built the same way as `approveCommand`). Then, at both sites below, the refusal text for reason `no-file` becomes exactly:

`the environment recipe is missing (<detail>). Import one from another checkout of this repository with: <importCommand(repo)> (it lists candidates; add --from <path>), or create one with /spec-environment <repo>`

- Creation/preflight, `impl.mjs:2722-2723`: the text keeps the `<label>: ` prefix.
- Deployment, `unapprovedProblem` (`impl.mjs:1508-1511`): use `now.reason`; `notApproved` already passes it. Keep the `in repo <alias>` qualifier: `the environment recipe is missing in repo <alias> (...)`.

For `invalid`, `no-record` and `hash-differs` the text at both sites stays byte-for-byte as today. The partial-approval workspace deployment branch in `orbstack.mjs` is not changed (known issue).

In `creation-gate.test.mjs`, update P-5.1's last assertion (lines 232-235): the no-file repo's refusal must include `importCommand(bare)` and `/spec-environment ${bare}`, and must not include `approve-environment.mjs`. Its first loop (unapproved and edited) stays as it is.

Acceptance condition: the AC-8 check passes.
Falsifying example: changing only the creation site passes P-8.1. It fails P-8.2, a deployment of a created build whose recipe file has since been deleted.

### Step 5: the skills offer the import

Depends on: step 3, step 4
Files:
- `plugins/spec-workflow/skills/spec-environment/SKILL.md`
- `plugins/spec-workflow/skills/spec-flow/SKILL.md`
- `plugins/spec-workflow/skills/spec-ralph/SKILL.md`
- `plugins/spec-workflow/review-tracker/test/skill-text-import.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-environment/SKILL.md` (Flow steps 1-6, Rules), `plugins/spec-workflow/skills/spec-flow/SKILL.md` (stage-3 precondition, line 128; build-preview Environment bullet, line 177), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (the recipe paragraphs, lines 22-24), `plugins/spec-workflow/review-tracker/test/skill-text.test.mjs` (how skill text is pinned, lines 199-219)

- **spec-environment:** add a Flow step `1a. **Import.**` between step 1 and step 2. When `check` reports `exists: false` for a repo, the skill does this:
  - It runs `node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/import-environment.mjs <repo> --json` and shows the candidate.
  - It asks with `AskUserQuestion`: **Import from <candidate>** (only when there is a candidate; at most one, the origin) · **Import from another path** · **Create from scratch** · **Stop**. That is at most four options.
  - On **Import from <candidate>** it runs `import-environment.mjs <repo> --from <candidate root>`; on **Import from another path** it asks for the path and runs `import-environment.mjs <repo> --from <path>`. Each of the two is its own bullet line in the skill, holding its label and its command. It shows the import's output, including missing secret files. `Only when the import exits 0` it then `continues at step 5` (check, trial, repair) and step 6 (approve after a full pass), exactly as for a written recipe. The step text says: "the Import answer stands in for **Write it**". When the import refuses, the skill shows the refusal and asks the same question again without the option that just failed, and never runs step 5 for that repo.

  Add a Rule: "An imported recipe is never approved by the import; it is approved only by step 6's full trial or the operator's terminal command." A repo whose recipe exists is never offered the import.
- **spec-flow:** in the stage-3 precondition and in the Environment bullet, when `approvedRecipe`'s reason is `no-file`, add the option **Import a recipe** (it starts `/spec-environment <repo>`, which offers the import first) beside **Create the recipe**. Both places carry the literal `**Import a recipe**`. Keep the sentence "spec-flow itself never writes or approves a recipe".
- **spec-ralph:** after "point to `/spec-environment` … and stop", add: "For a missing file the tracker's refusal names `bin/import-environment.mjs` instead of the approval command; print it as advice for the operator, and never run it inside a build. The approval command applies only to a recipe that exists but is not approved." In the next paragraph ("**A build never approves a recipe.**"), the sentence about the refusal naming the approval command gets the qualifier "for a recipe that exists".

Every server floor and every `1.28.0` mention stays unchanged. The new test `skill-text-import.test.mjs` pins each phrase inside its own section (P-9.1 to P-9.3), and the existing `skill-text.test.mjs` must still pass (the AC-9 check selects its P-25.1 and P-25.2).

Acceptance condition: the AC-9 check passes.
Falsifying example: adding the command only to spec-environment fails P-9.2 and P-9.3.

### Step 6: plugin version 0.26.0

Depends on: step 1
Files:
- `plugins/spec-workflow/.claude-plugin/plugin.json`
- `.claude-plugin/marketplace.json`
- `plugins/spec-workflow/review-tracker/test/release.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/release.test.mjs` (P-24.5, lines 88-92, pins plugin, marketplace and SERVER_VERSION), `plugins/spec-workflow/.claude-plugin/plugin.json` (line 3), `.claude-plugin/marketplace.json` (line 9)

**Already built.** This step's work is in step 1's starting point (`1e84352` holds build `i-7b36c631`'s T-6, merged at its wave 7). Once step 1's task is done, the build closes this task `landed_by` step 1's task, as for step 4.

Set `"version": "0.26.0"` in both manifests, and change both `0.25.0` assertions in P-24.5 to `0.26.0`. The test keeps its name, which starts `P-24.5 `. The `SERVER_VERSION` assertion stays `1.28.0`, and `server/review-tracker.mjs` is not edited. Step 6 depends on step 1 only for the pin wrapper its check uses.

Acceptance condition: the AC-10 check passes.
Falsifying example: bumping only `plugin.json` fails P-24.5's marketplace assertion.

### Step 7: one integrated scenario from a fresh clone to an approved recipe

Depends on: step 2, step 3, step 4
Files:
- `plugins/spec-workflow/review-tracker/test/environment-import-e2e.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (makeRepo, writePlan, createNewRulesBuild, refused, installFakeDocker), `plugins/spec-workflow/review-tracker/bin/approve-environment.mjs` (approveEnvironment with a PassThrough stdin marked isTTY), `plugins/spec-workflow/review-tracker/test/environment-approval-update.test.mjs` (how a test drives approveEnvironment)

The scenario is one test, `P-2.7 ...`, and runs in order:

1. `makeRepo` a source with an approved recipe on `main`.
2. `git clone <source> <clone>`, then check out a new branch `feature` in the clone.
3. `create_impl_run` on the clone is refused with a message containing the import command for the clone.
4. The candidate listing (`--json`) shows the source with `approved_here: true`.
5. The import writes the recipe with `base_branch: "feature"`.
6. `approvedRecipe(stateDir, clone).reason === "no-record"`.
7. `check-environment` static on the clone shows `import.current: true` and `ok: true`.
8. `approveEnvironment` with the typed 8-character prefix approves it, and `approvedRecipe(...).approved === true`.
9. The source's recipe bytes, approval record and `git status --porcelain` equal their values before step 2.

Acceptance condition: the AC-2 check passes.
Falsifying example: a command that approves as it imports passes steps 1-5 of the scenario, but fails the `no-record` assertion before the operator's approval.

## Critical files

- `plugins/spec-workflow/review-tracker/bin/import-environment.mjs` (new; steps 1-3)
- `plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs` and `expect-tests-reporter.mjs` (new; every AC check)
- `plugins/spec-workflow/review-tracker/server/native-fs.mjs` (new; step 1: `nativePath`, `readIfExists`)
- `plugins/spec-workflow/review-tracker/server/environment.mjs` (the one git spawn site `gitExact`, native path resolution, the exclude plan, an exported `approvalFile`, new helpers; approval logic, keys and record format untouched)
- `plugins/spec-workflow/review-tracker/server/impl.mjs` (two refusal texts)
- `plugins/spec-workflow/review-tracker/bin/check-environment.mjs` (optional `import` key)
- Three SKILL.md files and the version pins

## Reused utilities

`recipeRoot`, `recipePath`, `loadRecipe`, `approvedRecipe`, `recipeTracked`, `excludeRecipeDir`, `secretFilesOf`, `stateDirFor`, `readJson`/`writeJson` and `approvalFile` (`server/environment.mjs`); the CLI pattern of `bin/approve-environment.mjs`; the test helpers in `test/helpers/realign.mjs` and `test/helpers/node-report.mjs`.

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import.test.mjs P-1.1 P-1.2 P-1.4 P-1.5 && node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/expect-tests.test.mjs P-1.3 P-1.6 P-1.7` |
| AC-2 | 7 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import.test.mjs P-2.1 P-2.2 P-2.3 P-2.4 P-2.5 P-2.6 && node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import-e2e.test.mjs P-2.7` |
| AC-3 | 2 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import-provenance.test.mjs P-3.1 P-3.2 P-3.3 P-3.4 P-3.5 P-3.6` |
| AC-4 | 1 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import.test.mjs P-4.1 P-4.2 P-4.3` |
| AC-5 | 1 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import.test.mjs P-5.1 P-5.2 P-5.3 P-5.4` |
| AC-6 | 1 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import.test.mjs P-6.1 P-6.2 && node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import-source-never-written.test.mjs P-6.3` |
| AC-7 | 3 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import-candidates.test.mjs P-7.1 P-7.2 P-7.3 P-7.4 P-7.5 P-7.6` |
| AC-8 | 4 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/environment-import-refusal.test.mjs P-8.1 P-8.2 P-8.4 P-8.5 && node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs P-5.1` |
| AC-9 | 5 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/skill-text-import.test.mjs P-9.1 P-9.2 P-9.3 && node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/skill-text.test.mjs P-25.1 P-25.2` |
| AC-10 | 6 | [static_assertion][new] `node -e 'const r=(p)=>JSON.parse(require("fs").readFileSync(p,"utf8"));const m=r(".claude-plugin/marketplace.json").plugins.find((p)=>p.name==="spec-workflow");const sv=/^const SERVER_VERSION = "([^"]+)";/m.exec(require("fs").readFileSync("plugins/spec-workflow/review-tracker/server/review-tracker.mjs","utf8"))?.[1];process.exit(r("plugins/spec-workflow/.claude-plugin/plugin.json").version==="0.26.0"&&m.version==="0.26.0"&&sv==="1.28.0"?0:1)' && node plugins/spec-workflow/review-tracker/test/helpers/expect-tests.mjs plugins/spec-workflow/review-tracker/test/release.test.mjs P-24.5` |

## Pins

- P-1.1 A source recipe written with 4-space indentation, `base_branch: "main"` as its third key and a trailing newline, imported into a clone on branch `feature`. The target file's bytes equal the source bytes with `"main"` replaced by `"feature"` at that one position: the test builds the expected string by replacing that literal, and `Buffer.compare` against the file is 0. Stdout prints the sha256 of the target bytes and its 8-character prefix.
- P-1.2 A branch name that needs JSON escaping (`feat/"q"`) is written as `JSON.stringify` of the name, and the parsed result's `base_branch` equals the name exactly.
- P-1.4 Spawning `node plugins/spec-workflow/review-tracker/bin/import-environment.mjs <target> --from <source>` as a child process (the documented command, through its `isMain` entry, started with `childEnv({REVIEW_TRACKER_STATE_DIR: <the test's temp state dir>})`, as every spawned CLI in these tests is) with the P-1.1 fixture exits 0, writes the same bytes as P-1.1, and prints the sha256 of the written file.
- P-1.5 Importing with a linked worktree of the clone (on branch `wt-branch`) as the `<repo>` argument, while the clone's main checkout is on `feature`, writes `<main checkout>/.spec-ralph/environment.json` with `base_branch: "feature"`, and nothing under the linked worktree.
- P-1.3 `expect-tests.mjs` behaves as follows on fixture files: (a) it exits 1 on a file that registers no test (`NO_TEST`); (b) it exits 1 when the listed id's test is `{skip: true}`, when it is `todo`, and when it fails; (c) it exits 1 when a listed id has no test with that prefix; (d) it exits 1 when the only entry with a listed id's prefix is a `describe` suite whose tests have other names; (e) it exits 1 when a pin has two tests with its prefix, one passing and one `{skip: true}`; (f) it exits 1 when a pin has two passing tests with its prefix (each pin is exactly one test); (g) it exits 0 when every listed id's test passes, even though the file has other tests; (h) it exits 0 when a listed id's passing test is nested inside a `describe` with another name; (i) it exits 2 with no ids; (j) on success and on failure its stdout contains the child's TAP lines unchanged (`ok 1 - <name>` and the `# pass` / `# fail` summary lines), followed by the `expect-tests:` summary line; (k) it exits 1 when the listed id's one test passes but one of its subtests (another name) is skipped or todo.
- P-1.6 The pin wrapper fails closed (exit 1, the summary line naming the reason) when, with the child process stubbed to exit 0 and print one `ok` entry: (a) the event file is missing; (b) it has a line that is not JSON; (c) it has no end marker; (d) it holds two events while the TAP output has one entry; (e) its one event is a pass while the TAP entry is `not ok`. On a real fixture, (f) a pin whose one test is `{expectFailure: true}` exits 1, whether its body throws (Node reports it as passed) or not.
- P-1.7 Test names are judged exactly as Node registered them. For each of `\r`, `\t`, `\n`, U+2028, U+2029, U+0085, U+00A0 and an extra ASCII space: (a) a passing `X-1 a` plus a test named `X-1 <char>x<char>` that is skipped, todo or failing exits 1, and so does one named `X-1 <char>` that is skipped; (a2) a passing `X-1 a` plus a passing `X-1 <char>x<char>` exits 1 (two tests belong to the pin); (b) a single passing test named `X-1 a<char>b<char>` exits 0, flat and nested in a `describe` with another name. (c) For each of U+00A0, `\t`, U+2028, `\r` and U+0085, a single passing test named `X-1<char>a` (that character in place of the space) does not belong to `X-1`, and the run exits 1.
- P-2.1 Right after an import, `approvedRecipe(stateDir, target)` returns `{approved: false, reason: "no-record"}`, and `<stateDir>/environments/` holds no file for the target.
- P-2.2 On its own import, `approveEnvironment` on the target with the typed 8-character prefix makes `approvedRecipe(...).approved` true, with `sha256` equal to the imported file's.
- P-2.3 On a separate target's own import, the CLI `node plugins/spec-workflow/review-tracker/bin/check-environment.mjs <target> --trial --expect <sha8> --approve`, spawned with the test's state dir and a passing (fake-docker) trial, exits 0 and makes `approvedRecipe(...).approved` true.
- P-2.4 On a third import, through the same spawned CLI, a passing trial run without `--approve`, a trial that fails (fake docker reports the service unhealthy) and a trial with a wrong `--expect` prefix each leave `approvedRecipe(...).approved` false and `<stateDir>/environments/` without a file for that target.
- P-2.5 Whatever order a repeated import (refused, the file exists), the static check and a failed `approveEnvironment` (wrong prefix) run in, `approvedRecipe(...).approved` stays false afterwards.
- P-2.6 The sequence import, approve, delete the recipe file, import again: the second import is refused, exits 1, names the approval record's path, writes no recipe, prints the two ways forward from step 1, and leaves the approval record's bytes, the `.git/info/exclude` bytes and the state dir's `path -> sha256` map unchanged.
- P-2.7 The integrated scenario of step 7 passes end to end.
- P-4.1 Before each case the state dir already holds files: an approval record of the source and an import record of an unrelated repo. Each refusal below exits 1 (case (a) with a valid-JSON recipe also through the spawned documented CLI, which exits 1), names its reason, and leaves unchanged the target's recipe path (absent stays absent; a regular file keeps its bytes; the dangling symlink stays a symlink, per `lstat`, with the same `readlink` target), the `.git/info/exclude` bytes and a `path -> sha256` map of every file in the state dir: (a) the target has a recipe file (valid JSON, invalid JSON, and a dangling symlink); (b) detached HEAD; (c) the source has no recipe; (d) the source recipe is not JSON; (e) an unrelated repository (no shared root commit); (f) source = target (the same path, and a linked worktree of the target); (g) a source whose recipe has no `base_branch`; (h) a source with `base_branch` twice at the top level; (i) a source whose top-level `base_branch` is a number, and one where it is `null`.
- P-4.2 A source where `"base_branch"` also appears as a nested key and inside a string value: only the top-level value changes, and the deep-equal check passes.
- P-4.3 Two targets whose recipe path is in git's index and absent from the worktree: one committed (`git add -f`, commit, then delete the file) and one only staged (`git add -f`, then delete the file without committing). Each is refused with the tracked-path reason, not the existing-file reason, and, as in P-4.1, the recipe path stays absent and the exclude bytes and the state dir's `path -> sha256` map are unchanged.
- P-5.1 The source has `secret_files: [".env.local"]`, `.env.local` in its `.gitignore`, and the file present with contents `SECRET=1`. After the import, `<target>/.env.local` does not exist, the imported recipe keeps the entry, and stdout includes `missing secret file: .env.local`.
- P-5.2 The same import succeeds when the source's `.env.local` is mode `000` (unreadable).
- P-5.4 Three sources, whose recipe is a symlink to their `.env.local`, whose `.spec-ralph` directory is a symlink to a directory holding an `environment.json`, and whose recipe is a hard link to their `.env.local`, are each refused with a reason naming the symlink or the hard link, and the refusal output does not contain `SECRET=1`; the P-5.3 spies record no read of the referent, and nothing is written (P-4.1's unchanged-state checks).
- P-5.3 During an in-process `importEnvironment` of the P-5.1 source, a spy wraps every function of the default `fs` module object, every function of `fs.promises`, and `spawnSync` on the default `child_process` object (the objects step 1 routes all access through). The `fs.promises` spy records zero calls. No call receives a path or argv element that resolves to `<source>/.env.local`. As positive controls, the `fs` spy recorded the source recipe read, and the `spawnSync` spy recorded at least one `git` call from `import-environment.mjs` (the root-commit lookup) and at least one from `environment.mjs` (the `recipeRoot` or `recipeTracked` lookup).
- P-6.1 In a clone whose tracked `.gitignore` does not ignore `.spec-ralph/`: before the import `git -C <target> check-ignore -q .spec-ralph/environment.json` exits 1; after it, it exits 0, `.git/info/exclude` gained the line `/.spec-ralph/`, and `git -C <target> status --porcelain` prints nothing (no tracked file, `.gitignore` included, was changed).
- P-6.2 In a source where no rule ignores `.spec-ralph/` (neither `.gitignore` nor `.git/info/exclude`; the recipe is an untracked file, so an accidental `excludeRecipeDir(source)` would append to the exclude), the source's recipe bytes, its approval-record bytes, its `.git/info/exclude` and `.git/index` bytes, and `git status --porcelain --ignored` are identical before and after the import.
- P-6.3 One test, its cases as subtests, each run through the documented CLI (spawned with the test's state dir) on a fresh fixture. Before each import the test asserts the fixture needs an exclude update (`git -C <target> check-ignore -q .spec-ralph/environment.json` exits 1), so the guard is reached. Each case is refused (exit 1, a reason naming the source path it protects) and afterwards: no target recipe exists; the target's exclude path is as before (absent stays absent per `lstat`, a file keeps its bytes); the source's exclude path is as before by `lstat` type, `readlink` text, whether it resolves (`fs.existsSync`), and bytes when it resolves; and a `path -> sha256` map of the source's whole `.git` directory (symlinks recorded by `readlink`) is unchanged. Cases: (a) the target's `.git/info` is a symlink to the source's `.git/info` (build F-001); (b), (c) and (d) the fixtures of the reviewers' tests in `.spec-ralph/7b36c631/repros/T-8/R-1.src`, `R-2.src` and `R-3.src`, unchanged (sibling checkouts sharing a directory named `..cache`; a nested target whose `.git/info` and the source's resolve to one shared directory; the source's `.git/info/exclude` a dangling symlink to the target's not-yet-existing `.git/info/exclude`); (e) as (d) through a chain of two symlinks, the first dangling hop in a directory of the source; (f) as (d) with the link text spelling the last component `EXCLUDE`; (g) as (d) with the target's `.git/info` removed and the link text spelling it `.git/INFO/exclude`; (h) as (d) with the link text spelling the target directory's name in upper case; (i) the target's `.git/info/exclude` a hard link to the source's `.git/info/exclude` (one inode). Cases (f) and (g) are refused on every volume (the rule folds case). For (h), when `fs.existsSync` of the upper-case spelling of the target directory is true (a case-insensitive volume) the case is refused as above; otherwise the import succeeds and the source's `.git` map and exclude path are still unchanged. A control case, an ordinary clone with a regular source exclude, imports with exit 0 and leaves the source's `.git` map and exclude path unchanged.
- P-3.6 When `<state>/imports` is a regular file, the import exits 1 naming the record path, the target recipe path does not exist afterwards, the state dir's `path -> sha256` map is unchanged, and the source is unchanged as in P-6.2. With the record written, the import exits 0 and the record exists (the reviewer's R-1 test, renamed). When `<state>/imports` is a symlink to the source's `.git` directory, the import exits 1 naming both paths, writes no recipe, no exclude change and no file under the source's `.git` (its `path -> sha256` map, symlinks recorded by `readlink`, is unchanged).
- P-3.1 After an import of an approved source (state dir record `{sha256: S, approved_at: A}`) into a clone on `feature`, `<stateDir>/imports/<sha256(recipeRoot(target))>.json` equals exactly: (a) `target` = the clone's `recipeRoot`, and `source` = the source's `recipeRoot`; (b) `source_sha256` = the sha256 of the source file, and `imported_sha256` = the sha256 of the target file; (c) `base_branch_from: "main"`, `base_branch_to: "feature"`; (d) `source_approval: {sha256: S, approved_at: A}`; (e) `imported_at`, an ISO-8601 string whose `Date.parse` value lies between a timestamp the test takes just before the import and one it takes just after.
- P-3.2 The imported recipe's top-level keys equal the source recipe's top-level keys (no provenance key is added).
- P-3.3 `source_approval` is `null` for a source with no record in that state dir. For a source whose record's `sha256` differs from its current file, it is that record's `{sha256, approved_at}`, unchanged.
- P-3.4 For an imported target, `checkEnvironment` static JSON output on stdout has `repos.repo.import` deep-equal to `{source, source_sha256, source_approval, imported_at, current: true}`, with the P-3.1 values. After the recipe is edited, `current` is `false`. For the P-3.3 stale case (the source's record hash differs from its file), `repos.repo.import.source_approval` in the same CLI output equals that record's `{sha256, approved_at}`. For an import from a source with no record in that state dir, the output of the CLI `node plugins/spec-workflow/review-tracker/bin/check-environment.mjs <target>` (spawned with the test's state dir) has `repos.repo.import` deep-equal to `{source, source_sha256, source_approval: null, imported_at, current: true}`.
- P-3.5 For a repo never imported, the `checkEnvironment` static output entry has no `import` key, and its other keys are the same as on the base commit.
- P-7.1 Every P-7 case runs the documented command as a child process (`node plugins/spec-workflow/review-tracker/bin/import-environment.mjs <target> [--json]`, with `REVIEW_TRACKER_STATE_DIR` set to the test's temp dir) and asserts that `git status --porcelain --ignored` of the target and of the origin checkout, a `path -> sha256` map of both `.git/info` directories, and the state dir's `path -> sha256` map are identical before and after. The first case: a clone made with `git clone <source>` (origin = the source path) and no `--from`, with the source approved in the state dir. `--json` `candidates` is exactly `[{root: <source root>, recipe_path: <source>/.spec-ralph/environment.json, sha8: <first 8 of the source sha256>, base_branch: "main", approved_here: true}]`, and the text output names the same values. The target's recipe path, exclude file and the state dir's `path -> sha256` map are unchanged, and the exit is 0.
- P-7.2 Two origins are not listed: a path holding an unrelated repository with a recipe, and a path holding a clone of the same repository that has no recipe. For each, `--json` `candidates` is `[]` and the text output says no candidate was found and names `--from`.
- P-7.3 For origin URLs `git@example.invalid:x/y.git` and `https://example.invalid/x/y.git`, the output says the URL is not a local path. During each listing `GIT_SSH_COMMAND` points at a script that writes a sentinel file and `GIT_TRACE` writes to a trace file. Afterwards the sentinel does not exist, and the trace names no `git-remote-` helper and no `fetch`, `ls-remote` or `remote show` command.
- P-7.4 A `file://` origin URL of a local clone is listed exactly as for a path.
- P-7.6 Three origin checkouts, one whose `.spec-ralph/environment.json` is a symlink to its `.env.local`, one whose `.spec-ralph` directory is a symlink to a directory holding an `environment.json`, and one whose recipe is a hard link to its `.env.local`, are reported with step 3's three messages. During an in-process listing of each, the P-5.3 spies record no call other than `lstat` on the symlink or hard-link path itself, no call on any path lexically under that path, and no call on the referent or any path under it; the output does not contain `SECRET=1`.
- P-7.5 The P-7.1 setup with the source not approved in that state dir lists the candidate with `approved_here: false` and the other P-7.1 field values in `--json`, and the text output names the same values and says `approved here: no`.
- P-8.1 `preflight_impl_run` and `create_impl_run` on a repo with `recipe: "none"` return a problem equal to `<repo>: the environment recipe is missing (no recipe at <repo>/.spec-ralph/environment.json). Import one from another checkout of this repository with: node '<server root>/bin/import-environment.mjs' '<repo>' (it lists candidates; add --from <path>), or create one with /spec-environment <repo>`. The test builds the quoting with the same `shq` rule. A second repo whose path contains an apostrophe (`it's-repo`) is also refused, and running `sh -c 'printf "%s\n" '"<the printed command>"` splits it into exactly `node`, the absolute script path and that repo path.
- P-8.2 For a created new-rules build whose recipe file is then deleted, `start_deployment` is refused with a message containing `the environment recipe is missing`, the full quoted import command for that repo, and `/spec-environment <repo>`, and not containing `approve-environment.mjs`.
- P-8.3 In the edited P-5.1 of `creation-gate.test.mjs`, the no-file repo's refusal includes the import command and not `approve-environment.mjs`, and the unapproved and edited repos still include the approval command.
- P-8.4 For `invalid`, `no-record` and `hash-differs` repos, the creation refusal text equals the string today's code builds, `<label>: the environment recipe is not approved (<detail>). The operator approves it with: <approveCommand(repo)>`, with `<detail>` from `approvedRecipe`.
- P-8.5 Three created new-rules builds whose recipes are then made `invalid` (bytes that are not JSON), unapproved (`no-record`: the approval record removed) and edited (`hash-differs`). For each, the `start_deployment` refusal equals exactly the string today's `unapprovedProblem` builds: `the environment recipe is not approved (<detail>). The operator approves it with: <approveCommand(repo)>`, with `<detail>` from `approvedRecipe` at that moment. It does not contain `import-environment.mjs`.
- P-9.1 With HTML comments removed before matching (as in every P-9 pin), in `spec-environment/SKILL.md` the section from `1a. **Import.**` up to the next Flow step contains `import-environment.mjs`, `--json`, `**Import from <candidate>**`, `**Import from another path**`, `**Create from scratch**`, `**Stop**`, `--from`, `Only when the import exits 0`, `continues at step 5`, `asks the same question again` and `stands in for **Write it**`, with `Only when the import exits 0` appearing before `continues at step 5`; some line holding `**Import from <candidate>**` also holds `import-environment.mjs <repo> --from <candidate root>`, another line holding `**Import from another path**` also holds `import-environment.mjs <repo> --from <path>`, and some line holds `import-environment.mjs <repo> --json` without `--from`. The Rules section contains `never approved by the import`.
- P-9.2 In `spec-flow/SKILL.md`, with HTML comments (`<!-- … -->`) removed before matching, the stage-3 precondition bullet and the build-preview Environment bullet each contain `no-file`, `**Import a recipe**`, `**Create the recipe**` and `/spec-environment`, and the file still contains `spec-flow itself never writes or approves a recipe`.
- P-9.3 In `spec-ralph/SKILL.md`, the paragraph that contains `**Never derive, write, trim or edit a recipe to make a build pass**` also contains `bin/import-environment.mjs`, `never run it inside a build` and `only to a recipe that exists but is not approved`, and the paragraph starting `**A build never approves a recipe.**` contains `for a recipe that exists`.
- P-10.1 `plugin.json` and the marketplace entry for `spec-workflow` both read `0.26.0`, `SERVER_VERSION` reads `1.28.0`, and P-24.5 of `release.test.mjs` asserts exactly these.

## Verification

- `node --test plugins/spec-workflow/review-tracker/test/environment*.test.mjs plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs plugins/spec-workflow/review-tracker/test/approved-deployment-source-table.test.mjs plugins/spec-workflow/review-tracker/test/release.test.mjs plugins/spec-workflow/review-tracker/test/skill-text.test.mjs` (existing environment (all 14 `environment*.test.mjs` files, 79 tests on base, about 13 s), creation-gate, release and skill-text behaviour still holds; the glob also picks up each new `environment-import*.test.mjs` once its step has merged; the new test files run per task through the AC checks, so they are not repeated here, where they would fail every wave before step 7 merges)

- `node --test plugins/spec-workflow/review-tracker/test/environment-git-exact-output.test.mjs plugins/spec-workflow/review-tracker/test/environment-git-helper.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-approval-root-error.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-branch-name.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-exclude-failure.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-exclude-late-read.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-exclude-read-error.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-index-read-error.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-invalid-utf8.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-linked-root-newline.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-native-fs.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-native-paths.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-resolve-once.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-snapshot.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-symlink-parent.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-temp-unlink-error.test.mjs plugins/spec-workflow/review-tracker/test/environment-import-xdg-approval.test.mjs` (step 1's regression tests for its rules, named one by one so a missing file fails the run; they arrive with step 1, the first wave, so this passes from the first merge on)

## Revision after the first build (2026-12-01)

Build `i-40277199` ran step 1 for 10 executor iterations (lanes L-1 and L-2, branch `spec-ralph/recipe-import-40277199/T-1-l2` at `1cde743`). Its reviewers found R-1 to R-14; R-1 to R-13 are attested fixed there. The operator paused the build to amend this plan, then aborts it and starts a new build from the revised plan. This revision changes step 1 only, plus its AC-1 check, two new pins and the Critical files list:
- **Pin wrapper:** pins are judged from a structured reporter's events (`test/helpers/expect-tests-reporter.mjs`) instead of parsed TAP and YAML text. TAP is still relayed unchanged. New pins P-1.6 (fails closed on untrusted events) and P-1.7 (names judged exactly) join P-1.3 in the AC-1 check.
- **Rules of the import:** the rules the first build's replan notes set and `1cde743` implements are now part of step 1: one git spawn site failing closed, exact values, native path resolution with ENOENT-only absence (`server/native-fs.mjs`), decide-then-write with one exclude read and rollback, roots resolved once. The changes this makes for existing `environment.mjs` callers are stated in step 1.
- **Starting point and files:** step 1 starts by fast-forwarding to `1cde743`. Its `Files:` lists the shared and pinned files; its regression test files (`test/environment-git-*`, `test/environment-import-*`) are its own, and the two `expect-tests-*.test.mjs` files fold into P-1.7.
- **Review r-0a51e32b, cycle 1:** the wrapper also fails on a skipped or todo subtest of a pin's test (P-1.3 (k)); P-7.6 covers both symlink forms and forbids opening the symlink path; P-9.1 ties `--from` to each Import option. KI-6 to KI-8 added. Cycle 2: a hard-linked source recipe is refused (step 1, step 3, P-5.4, P-7.6); P-7.6 forbids paths under the symlink; P-2.3/P-2.4 and P-4.1 (a) run the CLIs; P-9.1/P-9.2 pin the listing line and **Create the recipe**; P-1.7 (a2); a Verification bullet names step 1's regression files. KI-9, KI-10 added.
- **Closed, not carried into the new build:**
  - R-14 (each checkout argument resolved natively twice: once by the CLI, again inside `recipeRoot`) ships as known issue KI-5. A second resolution can only fail if the path changes within the same import, and the failure is a refusal that writes nothing.
  - The exclude preflight reading the exclude file with `fs.lstatSync` then `fs.readFileSync` instead of `readIfExists`: step 1 requires ENOENT-only absence and one read before any write, not a specific helper; the strict read meets both (the lstat runs first, and any error but ENOENT throws). Closed.
  - `gitExact`'s `failOpen` option: step 1 now names it, limited to the preflight pass-record key, which keeps its base behaviour. Nothing the import reaches passes it. Closed.

## Revision after build i-7b36c631 (2026-12-02)

Build `i-7b36c631` closed at its wave cap 8 with steps 1, 4 and 6 and gate fix T-9 merged on `spec-ralph/recipe-import-7b36c631/integration` (`1e84352`), and with T-2 (step 2, branch `T-2-l7` at `4f18d32`, PARTIAL on R-1 = KI-24), T-8 (gate findings F-001 to F-003, branch `T-8-l10` at `3386611`, PARTIAL on R-3) and steps 3, 5 and 7 open. F-001 is a Stakes breach (the source checkout's exclude can be written) and is not fixed on the integration branch. This revision (operator delegation "Just finish the goddamn build", 2026-12-02):
- **Reuse.** Step 1 starts from `1e84352` plus `3386611`; step 2 from `4f18d32`. Steps 4 and 6 are already built there and are closed `landed_by` step 1's task once it is done. Steps 3, 5 and 7 are built as written.
- **F-001, how far step 1 goes.** The rule **The source is never written** decides by identity what the source's git reads (its exclude file through every symlink hop, dangling ones included, and its git and common dirs), not by where a path sits. It covers symlinks, symlink chains, dangling links, nested checkouts, `..`-prefixed names, hard links (the existing inode check) and letter-case aliases of the last component and of existing directories. Paths changed by another process during the import stay out of scope (KI-11's class). New pin P-6.3 in AC-6's check. Review r-4ce1a392 added: every unresolved component is case-folded (F-002), the provenance paths join the guard (F-003, P-3.6), and P-6.3 checks the dangling referent, the target exclude, the exact R-1 to R-3 fixtures and a hard link (F-004).
- **Provenance failure (KI-24).** Decided: a failed record write rolls the import back and exits 1 (step 2, P-3.6), consistent with step 1's rollback rule. KI-24 is fixed by step 2 instead of shipped.
- **Build settings.** Wave cap 12 (the remaining work needs about 5 waves: T-1, then T-2, then T-3, then T-5 and T-7, plus a verification wave).

## Review record

### Revision review after build i-7b36c631 (2026-12-02)

**Run.** `r-4ce1a392-1502-45a5-9617-cb636c8d0515`, light (tracker mode adversary, gate rule consensus, cycle cap 1, confirmation scope full, convergence check off, `runtime: {}` with deployment 7caa8ff2 from the approved recipe dd89a561). No `carry_from`: the earlier review's open residue (F-036 = KI-3, F-042 = KI-4, shipped as known issues) would have held this gate. Synthesis: `review-run/r-4ce1a392-1502-45a5-9617-cb636c8d0515/review-synthesis-c1.md`.

**Lanes (1, fewer than 3).** `codex` verify (AC trace + check strength), `gpt-6.2-sol`, high. Light mode's default `gpt-6-luna` is outside the program's allowed models, so gpt-6.2-sol ran instead (orchestrator, under operator delegation "Just finish the goddamn build", 2026-12-02). No failover; `coverage_not_independent` none.

**Cycle 1** (review strategy): reviewed c647d361, FIX-FIRST (3). Adopted, all Stakes (the source checkout must never be written): F-002 case folding of every unresolved component (E-2bf05dee), F-003 provenance paths inside the source guard (E-194a1272), F-004 P-6.3 checks the dangling referent, the target exclude, the exact R-1 to R-3 fixtures and a hard link (E-8472a155). Fixed in revision 52c44819 and attested FIXED by codex; runtime obligations P-6.3 (F-002, F-004) and P-3.6 (F-003). F-001 MINOR [EDGE] (E-9130a6d3): known issue KI-27.

**Gate result: OPEN** at cycle 1 (`next_action`); `close_run`'s `gate_at_close` reads HELD with no unresolved, unadjudicated or unconfirmed must-fix (the runtime obligations P-6.3 and P-3.6 stay open until the build proves them). Warnings: one voting lane (low quorum); its declared verdict was FIX-FIRST before the fixes. Late findings: none. Escalated rejections: none.

**Unreviewed residue.** Fixes attested by the reporting lane only, no confirmation cycle; this Review record and the status line.

**Known issues.** `.claude/specs/recipe-import.known-issues.md`, 27 entries (KI-1 to KI-27); KI-24 dropped (fixed before ship by step 2), KI-27 added by this review.

**Approval.** Approved by the orchestrator under operator delegation ("Just finish the goddamn build", 2026-12-02), as the relay of that date directs; no operator answered this gate in the pane.

### Revision review (2026-12-01)

**Run.** `r-0a51e32b-264d-433d-a109-cd663826ce2c`, `carry_from` `r-6304d709-5821-4ee3-8dca-74d85385701b` (49 findings carried). Mode `adversary`, gate rule consensus, confirmation scope `diff`, cycle cap 2, `runtime: {}` (deployments from the approved recipe dd89a561; step 1 code at `1cde743` probed by embedding its files, since the deployment holds `510b1c9` only).

**Lanes (2, fewer than 3).** `codex` verify (AC trace + check strength), `gpt-6.2-sol`, high. `claude-blind` discover, `claude-opus-5-5`, medium (the program's cap); same vendor as the plan author. No failover; `coverage_not_independent` none.

**Cycles.** Both used the review strategy. Syntheses: `review-run/r-0a51e32b-264d-433d-a109-cd663826ce2c/review-synthesis-c1.md`, `review-synthesis-c2.md`.

| Cycle | Reviewed | codex | claude-blind | New must-fix |
|---|---|---|---|---|
| 1 | whole plan, 6ef8b146 | FIX-FIRST (6) | FIX-FIRST (1) | 5 (F-050, F-051, F-052, F-054, F-055) |
| 2 | diff to b371594c | FIX-FIRST (7) | SHIP | 6 (F-060 to F-064, F-066) |

**Gate result: HELD at the cycle cap.**
- Cycle 1 fixes attested FIXED by codex: F-037, F-039, F-040, F-049 (carried, now attested), F-050, F-051, F-052, F-054, F-055; their fixes had cycle 2's blind review (claude-blind SHIP).
- Cycle 2 fixes attested FIXED by codex on d5c7a1f1 but **never blind-reviewed**: F-060 (gate defect: step 1 regression files named in Verification), F-061, F-062, F-063, F-064, F-066 (hard-linked source recipe).
- **Attested PARTIAL, shipped as known issues:** F-036 (KI-3) and F-042 (KI-4), receipts E-dfcd81ae and E-b3b51d3f.
- Minor fixes after the last review: F-058, F-059, F-067, F-068, F-069, F-070.

**Late findings** (outside the cycle-2 diff, fixed and attested FIXED): F-061 MAJOR (AC-2 via the check-environment CLI), F-062 MAJOR (refusal through the import CLI), F-066 MAJOR Stakes (hard-linked source recipe). **Escalated rejections.** None. **Gate defects adopted:** F-052 (wrapper skipped-subtest hole, receipt E-124ee9ab, found by both lanes), F-060.

**Unreviewed residue.** The edits from b371594c to d5c7a1f1 (cycle 2 fixes) and this Review record have had no blind review.

**Override.** The operator approved the revision on 2026-12-01 over the HELD gate (answer: "Approve (override)"). The approval covers the unreviewed residue above.

**Known issues.** `.claude/specs/recipe-import.known-issues.md`, 10 entries (KI-1 to KI-10); this revision added KI-5 (R-14), KI-6 (approval record path after native resolution), KI-7 (no origin), KI-8 (escaped duplicate key), KI-9 (symlinked exclude replaced by the approval commands), KI-10 (the T-1-l2 branch must survive the abort).

### First review (2026-12-01, kept for the record)

**Run.** `r-6304d709-5821-4ee3-8dca-74d85385701b`. Mode `adversary`, gate rule consensus, confirmation scope `diff`, cycle cap 3, `runtime: {}`. There was no `carry_from`.

**Lanes (2, fewer than 3).**
- `codex` verify: lens AC trace + check strength, `gpt-6.2-sol`, effort high.
- `claude-blind` discover: blind, `claude-opus-5-5`, effort medium (the program's effort cap). It is the same vendor as the plan author.

There was no failover, and `coverage_not_independent` is none.

**Cycles.** All three ran the review strategy; none used the propose strategy. Syntheses: `review-run/r-6304d709-5821-4ee3-8dca-74d85385701b/review-synthesis-c1.md` and `review-synthesis-c2.md`.

| Cycle | Reviewed | codex | claude-blind | New must-fix |
|---|---|---|---|---|
| 1 | whole plan, a75fe603 | FIX-FIRST (13) | SHIP | 13 |
| 2 | diff to 97242fd6 | FIX-FIRST (8) | SHIP | 6 in-diff, 2 outside the diff |
| 3 | diff to 99f922d8 | FIX-FIRST (9) | SHIP | 9 |

During the fix attestations codex raised F-018, F-033 and F-049.

**Gate result: HELD at the cycle cap.**
- **Unconfirmed must-fix** (fixed in cycle 3 and never blind-reviewed): F-036 to F-042 and F-049.
- **Attested FIXED but not blind-reviewed:** F-038 (`fs.promises` spy) and F-041 (flattened pins).
- **Fixed after the last review, with no attestation of the final text:**
  - F-037: no-record provenance through the check-environment CLI.
  - F-039: the source-symlink guard moved before any read.
  - F-040: the P-6.2 source fixture has no ignore rule.
  - F-049: the listing applies the symlink guard (new P-7.6).
- **Attested PARTIAL and shipped as known issues:** F-036 (KI-3) and F-042 (KI-4).

**Late findings** (outside the diff; fixed and attested FIXED):
- F-022 MAJOR: P-6.1 `.gitignore` and exclude handling.
- F-024 MAJOR: the CLI entry point (P-1.4).
- F-034 MAJOR: P-9.x comment stripping.
- F-035 MAJOR: skill-text run through the pin wrapper.

**Escalated rejections.** None.

**Unreviewed residue.**
- The revision edits after 99f922d8 (fc095902, then d85d8f73) have had no blind review. fc095902 was attested by codex for F-034, F-035, F-038 and F-041; the d85d8f73 edits (F-037, F-039, F-040, F-049) are not attested.
- Plan wording fix at 99f922d8 (the `environment.mjs` exports scope); it was reviewed by cycle 3.

**Known issues.** `.claude/specs/recipe-import.known-issues.md`, 4 entries (KI-1 to KI-4).

**Override.** The operator approved on 2026-12-01 over the HELD gate (answer: "Approve (override)"). The approval covers the unreviewed residue listed above.
