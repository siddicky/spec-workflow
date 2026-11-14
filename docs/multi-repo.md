# Multi-repo builds

One spec, one plan and one build can change several git repos: a backend and the frontend that calls it, or a service and its SDK.

## Workspaces

A **workspace** is a directory that holds the repos. It need not be a repo itself. Mark its root with `.spec-workspace.json`:

```json
{"id": "acme", "repos": {"sdk": "packages/sdk"}}
```

- Every immediate child directory that is a git repo is a repo of the workspace, under its directory name (its **alias**).
- `repos` adds a deeper repo or renames one. Paths are relative to the workspace root.
- Nested repos (a repo inside another repo of the workspace) are refused.

Specs and plans for cross-repo work live in the workspace's `.claude/specs/`. The stages find the workspace by walking up from the plan or the current directory; `/spec-ralph --workspace <root>` names it explicitly.

## Writing a multi-repo plan

- A `## Repos` section lists the aliases the plan changes, and only those.
- Every step has a `Repo: <alias>` line and changes that repo only. Work that spans repos is one step per repo, joined by `Depends on`.
- `Files:` paths are relative to the step's repo.
- A check runs in one repo:
  - An AC delivered by steps of one repo runs there.
  - Any other check takes an `[alias]` tag: ``[web] `npx playwright test e2e/checkout.spec.ts` ``.
  - A protected or test-path glob for one repo is tagged the same way.
- A check that reads another repo uses `$SPEC_RALPH_WS`, the merged workspace, for example `grep -q "$(cat "$SPEC_RALPH_WS/api/routes.txt")" src/client.ts`.

```markdown
## Repos
- `api` — the backend
- `web` — the frontend

## Steps
1. **Route.** Add `GET /v2/orders` in `src/routes/orders.ts`.
   Repo: api
   Depends on: none
2. **Client.** Call `/v2/orders` from `src/api/orders.ts`.
   Repo: web
   Depends on: step 1

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `npm test -- orders.route` |
| AC-2 | 2 | `npm test -- orders.client` |
| AC-3 | 1, 2 | [web] `npx playwright test e2e/orders.spec.ts` |
```

## What the build does differently

- **One integration branch per repo**, all named `spec-ralph/<slug>-<run>/integration`, each from that repo's own base.
- **Claims.** An open build holds the repos it lists. Another plan that lists one of them is refused, naming the build that holds it, and so is a single-repo build on it. Plans on other repos of the same workspace run side by side.
- **Lanes** run in their task's repo. Every stored check is prefixed `SR_REPO=<alias>`, so `npm test` in two repos is two different checks.
- **One merge per wave over every repo**, in a merge tree laid out like the workspace (`<workspace>/.spec-ralph/runs/<run>/worktrees/_merge/`). Each check runs in its repo, with `$SPEC_RALPH_WS` pointing at the merged tree.
- **One gate per wave over every repo.** Its snapshot names every repo's head, and reviewers are asked to check the contract between repos. Each new finding's fix is bound to one repo.
- **State** lives under `<workspace>/.spec-ralph/`, outside every repo: `state.json` (builds, plan reviews, claims), `runs/<run>/` (one build's files) and `reviews/<slug>/` (one plan review).

## Cross-repo failures

- The Verification baseline records each repo's base commit, so a failure is always judged against the same starting point in every repo.
- When a Verification command newly fails after a merge, the merge traces it to the repo whose change brought it. With one changed repo, that repo is the answer. With several, the command is re-run with one changed repo at a time put back on its wave base; a repo without whose change the failure goes away introduced it.
- The trace is recorded on the merge, on the fix task and in the report as `attribution: {changed, introduced_by, method}`, where `method` is `single-change`, `bisect` or `inconclusive`. It is inconclusive when no single repo accounts for the failure (each change alone brings it, or it predates the wave), a re-run timed out, or a branch was left out of the merge.
- The fix task stays bound to the repo the failing command runs in: a break between two repos can be mended on either side, so the trace informs the fix rather than moving it.
- If one repo's branch conflicted, a Verification command that newly fails waits for the repair instead of becoming a fix task.

## Red-first in a workspace

Red-first works per repo. A pin gets a red phase only when its AC is delivered by one step and checked in that step's repo; its tests, their review and the frozen-test rule then stay in that repo. Pins of an AC that spans repos get no red phase (the build warns at creation, naming them): no lane sees another repo's unmerged change, so that behaviour is proven by the merge check only. Give one `[alias]`-tagged `## Test runner` line per repo.

## Limits

- `--light` is refused for a multi-repo plan.
- `resolve_task` hand-overs between tasks of different repos are refused.
- A lane sees other repos only at their last merged heads, never combined with its own unmerged change.
- A push to any listed repo during the build aborts the whole build.
- A real workspace build with paid lanes has not been run yet.

Details and fixes in progress: [`KNOWN-ISSUES.md`](../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).
