# Planted repositories

Ground truth for the stale-approval census. `generate.py` builds real local git repositories with known
histories and writes what GH Archive would have published about them.

    python3 generate.py /some/work/dir      # needs git and Python 3, no network

Output in the given directory (it is wiped first for `repos/` and `hours/`):

- `repos/caseNNN/` the git repositories
- `hours/YYYY-MM-DD-H.json.gz` GH Archive-shaped hour files
- `truth.json` one record per case: `repo_id`, `number`, `in_population`, `approved_sha`, `merged_sha`,
  `stale`, `already_stale`, `cause`, `note`

32 scenarios, each in three payload eras (2021-03 and 2025-09 full payloads; 2026-03 trimmed, with the
`merged` action and no push commit lists), 96 cases. The window is the calendar month of the era; read the
following month's files as separate windows (only `approved_in_previous_month` spills over).

To test a pipeline, point it at `hours/` and compare its labels with `truth.json` on
(`repo_id`, `number`). Every case with `in_population` false must be absent from the population.
A `note` marks cases where the definition's literal answer is doubtful; `truth.json` follows the literal
definition. Shas are reproducible from run to run because dates and authors are fixed.

The second labeller's own check: `python3 ../blind/check_planted.py /some/work/dir /another/dir`.
