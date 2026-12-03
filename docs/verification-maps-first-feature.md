# Verification maps: the first feature, `review-run lifecycle`

The operator's manifest for the first real verification-map feature. It drives the review tracker's own run lifecycle: `create_run` over MCP stdio against the tracker server, then checks that `tracker.json` went from absent to present and that the new `run_id` is recorded.

The map runs in the approved recipe's `tracker` service (the recipe's container holds a checkout, so `/app` is the working directory and the helper finds the server beside itself). The helper is `plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs`:

| Subcommand | Prints (exit 0 only when it printed it) | Writes |
|---|---|---|
| `precondition` | `review-tracker server: present` | nothing |
| `doctor` | `review-tracker: initialize ok` | the server's state directory |
| `before`, `after` | `review-run tracker.json: absent` or `present` | nothing |
| `drive` | `create_run: ok` (or `create_run: failed`, exit 1) | `.vmap-review-run/evidence.json`, `tracker.json` |
| `visible` | `create_run run_id: recorded` | nothing |

Step order: evidence `before` (the `tracker-json` effect), drive `precondition`, drive `drive`, then the evidence `after` steps in manifest order (`tracker-json` after, then `visible`). The `visible` step declares `.vmap-review-run/evidence.json` as its artifact: `drive` already created it and `visible` only reads it, so `store.check`'s before and after hashes match.

## Install

After the build, copy the block below into `.spec-ralph/verification/manifest.json` through `/spec-environment --verification`, replace the helper `sha256` with the digest of the helper at the build head (`shasum -a 256 plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs`), and write `features/review-run-lifecycle.md` beside it. The recipe needs a `tracker` service. Then check and run it with `verify-map.mjs`.

```json
{
  "schema_version": 1,
  "features": [
    {
      "id": "review-run-lifecycle",
      "title": "Review run lifecycle",
      "covers": [
        "create_run starts a review run and persists review-run/tracker.json",
        "the new run_id is recorded and matches the persisted tracker.json"
      ],
      "source_paths": [
        "plugins/spec-workflow/review-tracker/server/review-tracker.mjs",
        "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs"
      ],
      "procedure_doc": "features/review-run-lifecycle.md",
      "helpers": [
        {
          "path": "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs",
          "sha256": "<sha256 at build head>"
        }
      ],
      "launch": {
        "services": ["tracker"]
      },
      "doctor": [
        {
          "name": "server-initialize",
          "service": "tracker",
          "argv": ["node", "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs", "doctor"],
          "expected": "review-tracker: initialize ok",
          "observation": "the review-tracker server starts in the deployment and completes the MCP initialize handshake"
        }
      ],
      "drive": [
        {
          "name": "server-present",
          "service": "tracker",
          "argv": ["node", "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs", "precondition"],
          "expected": "review-tracker server: present",
          "observation": "the review-tracker server file is readable in the deployment",
          "kind": "precondition"
        },
        {
          "name": "create-run",
          "service": "tracker",
          "argv": ["node", "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs", "drive"],
          "expected": "create_run: ok",
          "observation": "create_run over MCP stdio returns a run_id that starts with r-",
          "kind": "action"
        }
      ],
      "evidence": [
        {
          "name": "tracker-json-before",
          "service": "tracker",
          "argv": ["node", "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs", "before"],
          "expected": "review-run tracker.json: absent",
          "observation": "no review run exists before create_run",
          "kind": "side_effect",
          "phase": "before",
          "effect": "tracker-json"
        },
        {
          "name": "tracker-json-after",
          "service": "tracker",
          "argv": ["node", "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs", "after"],
          "expected": "review-run tracker.json: present",
          "observation": "the run's tracker.json exists after create_run",
          "kind": "side_effect",
          "phase": "after",
          "effect": "tracker-json"
        },
        {
          "name": "run-id-visible",
          "service": "tracker",
          "argv": ["node", "plugins/spec-workflow/review-tracker/verification/drive-review-run.mjs", "visible"],
          "expected": "create_run run_id: recorded",
          "observation": "evidence.json holds the run_id and the hash of the tracker.json that create_run wrote",
          "kind": "visible",
          "phase": "after",
          "artifact_path": ".vmap-review-run/evidence.json"
        }
      ],
      "cleanup": []
    }
  ]
}
```
