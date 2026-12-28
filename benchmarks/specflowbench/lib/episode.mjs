// One episode: materialize, run the arm, archive what it cost.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { load, materializeBase } from "./scenario.mjs";
import { loadTracker, PLUGIN } from "./tracker.mjs";
import { ARMS } from "./arms.mjs";
import { adjudicate, attestCarried } from "./gate.mjs";

export const ROOT = process.env.SFB_ROOT || "/srv/sfb";
const HERE = path.dirname(new URL(import.meta.url).pathname);

// Raw results of every model call of an episode. A call without a parseable result has null usage, never zero.
export function callsOf(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".args")).sort().map((f) => {
    const b = path.join(dir, f.slice(0, -5)), read = (x) => { try { return fs.readFileSync(b + x, "utf8"); } catch { return ""; } };
    let r = null; try { r = JSON.parse(read(".out")); } catch {}
    const u = r?.usage, start = Number(read(".start")), end = Number(read(".end"));
    return { cost_usd: r?.total_cost_usd ?? null, turns: r?.num_turns ?? null, input_tokens: u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : null, output_tokens: u?.output_tokens ?? null,
      elapsed_sec: start && end ? end - start : null, is_error: r ? r.is_error === true : true, models: r ? Object.keys(r.modelUsage ?? {}) : null, api_error_status: r?.api_error_status ?? null };
  });
}
const sum = (rows, k) => (rows.length && rows.every((r) => Number.isFinite(r[k])) ? rows.reduce((a, r) => a + r[k], 0) : null);

export async function runEpisode({ corpus, scenario_id, arm, cfg, manifest, state_dir, episode_id }) {
  const scenario = load(path.join(corpus, scenario_id));
  const dir = path.join(ROOT, "ep", episode_id), calls = path.join(ROOT, "calls", episode_id);
  if (fs.existsSync(dir)) throw new Error(`episode ${episode_id} already ran`);
  fs.mkdirSync(dir, { recursive: true });
  const repo = path.join(dir, "repo");
  const base_sha = materializeBase(scenario, repo);
  fs.appendFileSync(path.join(repo, ".git/info/exclude"), "/.spec-ralph/\n");
  process.env.REVIEW_TRACKER_STATE_DIR = state_dir;
  const m = await import(pathToFileURL(path.join(PLUGIN, "review-tracker/server/experiment.mjs")).href);
  const experiment = m.enrollExperiment(manifest, state_dir);
  const env = { ...process.env, CLAUDE_BIN: path.join(HERE, "claude-isolated.sh"), SFB_EPISODE: dir, SFB_CALLS: calls, SFB_CLAUDE: process.env.SFB_FAKE_CLAUDE || fs.realpathSync("/opt/node22/bin/claude"), SFB_CALL_USD: String(cfg.call_usd),
    SFB_HIDE: [ROOT, "/srv/sfb-confirmatory", "/home/user", "/root/.claude/projects", "/tmp/claude-0", state_dir].join(":") };
  const ep = { scenario, dir, repo, base_sha, cfg, manifest, experiment, env, spec: fs.readFileSync(path.join(scenario.dir, "spec.md"), "utf8"), plan: fs.readFileSync(path.join(scenario.dir, "plan.md"), "utf8"), adjudicate: null };
  if ("CDE".includes(arm)) { ep.call = await loadTracker(state_dir); ep.parseReview = ep.call.parseReview; ep.adjudicate = (a) => adjudicate(ep, a); ep.attestCarried = (a) => attestCarried(ep, a); }
  const started = Date.now();
  const result = await ARMS[arm](ep);
  const rows = callsOf(calls);
  const cost = { model_calls: rows.length, cost_usd: sum(rows, "cost_usd"), input_tokens: sum(rows, "input_tokens"), output_tokens: sum(rows, "output_tokens"), turns: sum(rows, "turns"), model_sec: sum(rows, "elapsed_sec"), wall_sec: (Date.now() - started) / 1000, call_errors: rows.filter((r) => r.is_error).length, models: [...new Set(rows.flatMap((r) => r.models ?? []))], operator_interventions: 0 };
  // An infrastructure failure of the model API is recorded as such, so it can be told from a failed attempt.
  const infra = rows.length > 0 && rows.every((r) => r.is_error && !(r.output_tokens > 0));
  const evidence = [...fs.readdirSync(calls).filter((f) => /\.(out|args)$/.test(f)).map((f) => path.join(calls, f)), path.join(dir, "driver.log")].filter((f) => fs.existsSync(f));
  m.recordObservation(experiment, { kind: "checkpoint", source: "harness", data: { episode_result: result, cost, infrastructure_failure: infra }, evidence_files: evidence });
  return { episode_id, scenario_id, arm, ...result, cost, infrastructure_failure: infra };
}
