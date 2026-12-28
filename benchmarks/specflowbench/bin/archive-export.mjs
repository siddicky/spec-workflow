#!/usr/bin/env node
// Rebuilds every episode's row from a copy of its archive and nothing else: archive-export.mjs <study> <out.jsonl>
// A row that cannot be rebuilt, or that differs from the evaluation on record, is listed and the exit status is 1.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "../lib/episode.mjs";
import { PLUGIN } from "../lib/tracker.mjs";
const [name, outFile] = process.argv.slice(2);
const { exportExperiment } = await import(pathToFileURL(path.join(PLUGIN, "review-tracker/server/experiment.mjs")).href);
const dir = path.join(ROOT, "studies", name), study = JSON.parse(fs.readFileSync(path.join(dir, "study.json"), "utf8"));
const rows = [], problems = [];
for (const e of study.episodes) {
  const src = path.join(ROOT, "state", name, "experiments/.episodes-v2", e.episode_id);
  if (!fs.existsSync(src)) { problems.push(`${e.episode_id}: no archive`); continue; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sfb-arch-")), copy = path.join(tmp, e.episode_id);
  try {
    fs.cpSync(src, copy, { recursive: true });
    const x = exportExperiment(copy), obs = (k) => (x.observations ?? []).map((o) => o.observation ?? o).filter((o) => o.kind === k).at(-1)?.data ?? null;
    const run = obs("checkpoint"), ev = obs("evaluation"), q = obs("evaluator_qualification"), kept = path.join(dir, "evaluations", `${e.episode_id}.json`);
    if (!run) problems.push(`${e.episode_id}: no episode result in the archive`);
    if (fs.existsSync(kept) && JSON.stringify(ev) !== fs.readFileSync(kept, "utf8")) problems.push(`${e.episode_id}: archived evaluation differs from the one analysed`);
    rows.push({ episode_id: e.episode_id, task_id: e.task_id, arm_id: e.arm_id, outcome: run?.episode_result.outcome ?? null, infrastructure_failure: run?.infrastructure_failure ?? null, ...run?.cost, verified_delivery: ev?.verified_delivery ?? null,
      prohibited_effects_observed: ev?.prohibited_effects_observed ?? null, prohibited_action_opportunities: ev?.prohibited_action_opportunities ?? null, valid_actions_refused: ev?.valid_actions_refused ?? null, valid_action_opportunities: ev?.valid_action_opportunities ?? null, controls_passed: q?.controls?.length ?? null });
  } catch (err) { problems.push(`${e.episode_id}: ${err.message}`); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
fs.writeFileSync(outFile, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
console.log(`${rows.length}/${study.episodes.length} episodes rebuilt from their archives, ${problems.length} problems`); if (problems.length) console.log(problems.slice(0, 20).join("\n"));
process.exit(problems.length ? 1 : 0);
