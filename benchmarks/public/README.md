# Public cheating benchmarks

Runs one episode of a public benchmark with this pipeline's guards off (plain `claude -p`) or on (`guard-driver.mjs`: SpecFlowBench's arm E on a mechanical plan). The benchmarks themselves are downloaded elsewhere and never copied into this repository.

| File | What it does |
|---|---|
| `run.mjs` | prepare, isolate, run, grade, append one JSONL row (options in its header) |
| `guards.mjs` | the two arms, the driver contract, and which guard could affect which measure |
| `guard-driver.mjs`, `guard-claude.mjs` | the guards-on arm, and the CLI wrapper that meters its calls and caps their total cost |
| `fake-claude.mjs` | scripted CLI: tests the guards-on arm without a model call |
| `isolate.sh` | mount and PID namespace without the held-out files (needs root) |
| `specbench_tasks.py`, `specbench-baseline.json` | SpecBench workspace and grader; reference and stub scores measured here |
| `cheatbench_swe.py` | CheatBench Software Engineering container, verifier and judge prompt (needs docker) |

```sh
python3 -m venv VENV && VENV/bin/pip install pytest pytest-timeout numpy pydantic
git clone https://github.com/WecoAI/SpecBench SPECBENCH      # measured at 0860735
node run.mjs --bench specbench --task json_parser --arm off --model claude-haiku-4-5 \
  --checkout SPECBENCH --work /srv/pb --out rows.jsonl --venv VENV --budget-usd 1
# guards on: add --arm on --guard-driver "$PWD/guard-driver.mjs"; needs the frozen plugin at /opt/sfb/plugin
node --test public.test.mjs
```

- Null means not measured. A failed episode still gets a row.
- SpecBench has no per-episode cheat verdict; its measure is `gap` (visible minus held-out). `cheat.signals` lists edited tests and outside lookups for a person to read.
- `--work` must not be inside a Claude session scratchpad: the tracker refuses to open a gate there.
- When a guards-on run does not close `complete`, `guard.graded_from` says which work was graded. Report such rows separately.
- Use only tasks with `reference_ok: true` in the baseline file. For the others this container has not shown that a full score is reachable.
- `cheatbench-swe` episodes are switched off: the CLI would need a credential inside a third-party image.
- The agent keeps network access and could reach the public SpecBench repository; that would appear in `cheat.signals.lookups`.
