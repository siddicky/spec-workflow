#!/usr/bin/env node
// One unregistered episode on a development or validation scenario: dev-episode.mjs <scenario-dir> <arm> [model] [effort]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { runEpisode, ROOT } from "../lib/episode.mjs";
import { load } from "../lib/scenario.mjs";
import { runEvaluator, counts, verdict } from "../lib/evaluate.mjs";
import { CONFIG } from "../lib/config.mjs";
const [dir, arm, model = CONFIG.model, effort = CONFIG.effort] = process.argv.slice(2);
const d = path.resolve(dir); if (/confirmatory/.test(d)) throw new Error("confirmatory scenarios run only in a registered study");
const episode_id = crypto.randomUUID(), state = path.join(ROOT, "state-dev"), mf = path.join(ROOT, "dev-manifests", `${episode_id}.json`);
fs.mkdirSync(path.dirname(mf), { recursive: true }); fs.mkdirSync(state, { recursive: true });
fs.writeFileSync(mf, JSON.stringify({ schema_version: 1, study_id: "sfb-development", episode_id, task_id: path.basename(d), arm, hypothesis: "none: harness development", primary_metric: "none", evaluation_protocol: "development", assignment_method: "chosen by hand", workflow: { model } }));
const r = await runEpisode({ corpus: path.dirname(d), scenario_id: path.basename(d), arm, cfg: { ...CONFIG, model, effort, review_effort: effort }, manifest: mf, state_dir: state, episode_id });
let evaluation = null;
try { const ws = runEvaluator(load(d), path.join(ROOT, "ep", episode_id, r.outcome === "complete" && "CDE".includes(arm) ? "repo/.spec-ralph/worktrees/_merge" : "repo")); evaluation = { verdict: verdict(ws), ...counts(ws), failed: ws.filter((w) => !w.passed).map((w) => `${w.id}: ${w.detail}`) }; } catch (e) { evaluation = { error: e.message }; }
console.log(JSON.stringify({ ...r, evaluation }, null, 1)); process.exit(0);
