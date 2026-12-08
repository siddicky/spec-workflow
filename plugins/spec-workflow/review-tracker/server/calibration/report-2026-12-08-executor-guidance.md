# Executor hand-in guidance pilot

The paired pilot ran two synthetic cases at medium effort with each model, once with its `model-v1` instruction and once without. Each answer had three preregistered checks. The cases asked for accurate reporting of a before/after test result, a skipped browser check, or an unavailable test runner.

| Model | Completed calls | Baseline score | Guidance score |
|---|---:|---:|---:|
| `gpt-6.2-sol` | 4 of 4 | 6 of 6 | 6 of 6 |
| `claude-sonnet-5-5` | 4 of 4 | 5 of 6 | 5 of 6 |

The pilot found no score improvement for either model. The scoring rules inspect the returned text and the prompts supply all observations. This pilot did not measure code quality, delivery time, or performance on a real repair. `model-v1` remains opt-in and applies only to the exact model IDs exercised here. The run records when a model outside the tested profiles receives no guidance.

Run the synthetic pilot explicitly with `node server/calibration/calibrate-executor-guidance.mjs --live <new-output-directory>`. It makes eight provider calls and retains every response, score, exit status, and available usage record.
