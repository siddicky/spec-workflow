# Behaviour changes

Each line: what changed, why, and the test that failed before it.

## Builds (server/impl.mjs)

- `record_wave_merge` records a container check that ran on the merged head and failed as a failing merge check (`kind: "container"`, `merge.container_failures`): the two verification retries, then a "Fix failing container check" task whose lane proves the claim again. It used to refuse the record on every call, so abort was the only way on. A claim that is merely unproven refuses as before. `test/machine-merge-container.test.mjs`.
