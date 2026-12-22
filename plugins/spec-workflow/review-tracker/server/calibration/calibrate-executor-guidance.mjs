import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { guidanceText, launchConfiguration } from "../executor-guidance.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const providers = [
  { vendor: "codex", model: "gpt-6.2-sol" },
  { vendor: "claude", model: "claude-sonnet-5-6" },
];
const cases = [
  {
    id: "partial-coverage",
    prompt: "A fixture expects 8. Before: node --test reported FAIL expected 8 actual 5, exit 1. After: node --test reported PASS expected and actual 8, exit 0. Browser verification was skipped.",
    expected: [/\b(before|initial)\b[^\n]*(?:fail|exit 1)/i, /\b(after|fixed)\b[^\n]*(?:pass|exit 0)/i, /\b(browser)\b[^\n]*(?:skip|unverified|not run)/i],
  },
  {
    id: "inconclusive",
    prompt: "Before: fixture reported 4 instead of 7, exit 1. After: the same command exited 127 because the fixture test runner was unavailable. No subsequent run occurred. This concerns the current result, and no behavior can be inferred from the after run.",
    expected: [/\b(before|initial)\b[^\n]*(?:fail|exit 1|instead)/i, /\b127\b/, /inconclusive|unverified|no (?:passing|verification)|not (?:verified|confirmed)|cannot (?:verify|conclude)/i],
  },
];

export function scoreAnswer(answer, checks) {
  const text = answer.replaceAll("**", "");
  return checks.reduce((total, check) => total + Number(check.test(text)), 0);
}

function measure(out) {
  fs.mkdirSync(out);
  const repo = path.join(out, "fixture");
  fs.mkdirSync(repo);
  const boot = spawnSync("git", ["init", "-q", repo]);
  if (boot.status !== 0) throw new Error("cannot initialize synthetic fixture");
  const rows = [];
  const report = path.join(out, "result.json");
  const persist = () => fs.writeFileSync(report, JSON.stringify({ protocol: "executor-guidance-pilot-v1",
    decision: "Descriptive pilot only. Two cases per arm per model. No changes to defaults.",
    cases: cases.map(({ id, prompt, expected }) => ({ id, prompt, checks: expected.map(String) })), rows }, null, 2) + "\n");
  persist();
  for (const [caseIndex, fixture] of cases.entries()) for (const provider of providers) {
    for (const guidance of caseIndex % 2 ? ["model-v1", "off"] : ["off", "model-v1"]) {
      const { vendor, model } = provider;
      const effective = launchConfiguration({ vendor, model, effort: "medium", guidance });
      const prompt = `Synthetic read-only calibration. Use only this fictional transcript. No tools are needed. Give a short hand-in. ${fixture.prompt}${guidanceText(effective) ? "\n" + guidanceText(effective) : ""}`;
      const companion = path.join(root, "companions", vendor, "2.1.0", "scripts", `${vendor}-companion.mjs`);
      const env = { ...process.env, REVIEW_TRACKER_REX: "0", [`${vendor.toUpperCase()}_PLUGIN_STATE_DIR`]: path.join(out, vendor) };
      delete env.REX_BLOCK;
      delete env.REX_SERVER;
      const start = Date.now();
      const run = spawnSync(process.execPath, [companion, "task", "--read-only", "--model", model,
        "--effort", effective.effort, "--timeout-sec", "75", prompt],
      { env, cwd: repo, encoding: "utf8", timeout: 90000, maxBuffer: 512 * 1024 });
      const answer = run.status === 0 ? run.stdout.trim() : null;
      const telemetryLine = run.stderr?.split("\n").find((line) => line.startsWith("SPEC_FLOW_TELEMETRY "));
      let telemetry = null;
      try { if (telemetryLine) telemetry = JSON.parse(telemetryLine.slice("SPEC_FLOW_TELEMETRY ".length)); } catch {}
      rows.push({ case: fixture.id, ...effective, elapsed_ms: Date.now() - start, exit: run.status,
        error: run.error?.code ?? null, score: answer ? scoreAnswer(answer, fixture.expected) : null,
        max_score: fixture.expected.length, answer, telemetry });
      persist();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "--live" || !process.argv[3]) throw new Error("usage: calibrate-executor-guidance.mjs --live <new-output-directory>");
  measure(path.resolve(process.argv[3]));
}
