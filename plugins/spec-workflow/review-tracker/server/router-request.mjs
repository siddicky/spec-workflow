// The one place a routing request leaves the tracker (PD-17). router.mjs runs this file as a child process (process.execPath,
// spawnSync, a deadline) so the three assignment tools stay synchronous.
//
// stdin : {"state": {...}, "questions": {...}, "timeout_ms": n}     (the state is already built and validated by router.mjs)
// stdout: one JSON object, exit 0 for every handled failure (IC-8):
//           {"ok": true,  "answers": {...}, "model", "usage", "latency_ms"}      answers exactly as received, never reshaped
//           {"ok": false, "error": "timeout" | "missing key" | "missing sdk" | "error: <message>"}
//
// Test double (PD-2): REVIEW_TRACKER_JEV_FAKE=1 answers from REVIEW_TRACKER_ROUTING_FAKE (JSON, read on every request):
//   {complexity: 0..4, capability: 0..4, deep: 0..1, stakes: 0..1, confidence: 0..1, confidence_complexity, confidence_capability,
//    delay_ms, latency_ms, throw, raw_answers}; defaults 2, 2, 0.1, 0, 0.9, no delay, no throw. `raw_answers`, when present, is
//    returned verbatim as the answers object and every other key is ignored. A key that is present is used as given (an
//    explicit null is a null answer, not the default). `latency_ms` only sets the latency the decision records.
// When REVIEW_TRACKER_ROUTING_FAKE_LOG names a file, one line holding the full request ({state, questions}) is appended to it
// before the delay or the throw, so a request that timed out still counts.
// With REVIEW_TRACKER_JEV_TEST=1 the child also reads REVIEW_TRACKER_JEV_BASE_URL (the SDK client's baseURL) and
// REVIEW_TRACKER_ROUTING_SDK_MODULE (the module it imports instead of @typesafe-ai/sdk).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const NAMES = ["complexity", "capability_deserved", "needs_deep_reasoning", "touches_stakes"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readStdin() {
  let s = "";
  process.stdin.setEncoding("utf8");
  for await (const c of process.stdin) s += c;
  return s;
}

function fakeScore(position, confidence, criteria) {
  const levels = criteria.length;
  const at = Math.min(levels - 1, Math.max(0, Math.round(position)));
  const rest = Number(((1 - 0.9) / (levels - 1)).toFixed(3));
  const probabilities = {};
  const legend = {};
  for (let i = 0; i < levels; i++) {
    probabilities[i] = i === at ? 0.9 : rest;
    legend[i] = criteria[i];
  }
  return { type: "score", score: position, confidence, legend, probabilities };
}

async function fakeRequest(req) {
  const cfg = process.env.REVIEW_TRACKER_ROUTING_FAKE ? JSON.parse(process.env.REVIEW_TRACKER_ROUTING_FAKE) : {};
  const logFile = process.env.REVIEW_TRACKER_ROUTING_FAKE_LOG;
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify({ state: req.state, questions: req.questions })}\n`);
  const t0 = performance.now();
  if (cfg.delay_ms) await sleep(Number(cfg.delay_ms));
  if (cfg.throw) throw new Error("fake routing failure");
  const opt = (key, dflt) => (Object.prototype.hasOwnProperty.call(cfg, key) ? cfg[key] : dflt);
  const conf = opt("confidence", 0.9);
  const q = req.questions;
  const answers = Object.prototype.hasOwnProperty.call(cfg, "raw_answers")
    ? cfg.raw_answers
    : {
        complexity: fakeScore(opt("complexity", 2), opt("confidence_complexity", conf), q.complexity.criteria),
        capability_deserved: fakeScore(opt("capability", 2), opt("confidence_capability", conf), q.capability_deserved.criteria),
        needs_deep_reasoning: { type: "noul", noul: opt("deep", 0.1) },
        touches_stakes: { type: "noul", noul: opt("stakes", 0) },
      };
  return { answers, model: "fake-routing", usage: { input_tokens: 0, output_tokens: 0 }, latency_ms: cfg.latency_ms ?? Math.round(performance.now() - t0) };
}

const stderrLogger = Object.fromEntries(["debug", "info", "warn", "error"].map((l) => [l, (...a) => process.stderr.write(`[jev] ${a.map(String).join(" ")}\n`)]));

function apiKey() {
  const fromEnv = process.env.TYPESAFE_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    return fs.readFileSync(path.join(os.homedir(), ".config/typesafe/api_key"), "utf8").trim();
  } catch {
    return "";
  }
}

async function realRequest(req) {
  const key = apiKey();
  if (!key) return { fail: "missing key" };
  const testing = process.env.REVIEW_TRACKER_JEV_TEST === "1";
  const moduleName = (testing && process.env.REVIEW_TRACKER_ROUTING_SDK_MODULE) || "@typesafe-ai/sdk";
  let sdk;
  try {
    sdk = await import(moduleName);
  } catch {
    return { fail: "missing sdk" };
  }
  const config = { apiKey: key, timeout: req.timeout_ms, logger: stderrLogger, logLevel: "warn" };
  if (testing && process.env.REVIEW_TRACKER_JEV_BASE_URL) config.baseURL = process.env.REVIEW_TRACKER_JEV_BASE_URL;
  const client = new sdk.TypeSafeClient(config);
  const questions = {};
  for (const name of NAMES) {
    const q = req.questions[name];
    questions[name] = q.type === "score" ? sdk.score(q.instructions, q.criteria) : sdk.noul(q.instructions, q.criteria);
  }
  const deadline = performance.now() + req.timeout_ms;
  const t0 = performance.now();
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      // the SDK's own retries are off: the single 429/529 retry below is the only one (PD-17)
      res = await client.systemOne({ state: req.state, questions }, { retry: { maxRetries: 0 } });
      break;
    } catch (err) {
      const status = err?.status ?? err?.statusCode;
      if (attempt === 0 && (status === 429 || status === 529) && performance.now() + 400 < deadline) {
        await sleep(300);
        continue;
      }
      throw err;
    }
  }
  // The answers go back exactly as the SDK returned them: nothing is reshaped, copied or coerced here. router.mjs checks them
  // (IC-4) and a violation is its `invalid answer` fallback.
  return { answers: res?.answers, model: typeof res?.model === "string" ? res.model : null, usage: res?.usage && typeof res.usage === "object" ? res.usage : null, latency_ms: Math.round(performance.now() - t0) };
}

async function main() {
  let out;
  try {
    const req = JSON.parse(await readStdin());
    const res = process.env.REVIEW_TRACKER_JEV_FAKE === "1" ? await fakeRequest(req) : await realRequest(req);
    out = res.fail ? { ok: false, error: res.fail } : { ok: true, ...res };
  } catch (err) {
    out = { ok: false, error: `error: ${String(err?.message ?? err).slice(0, 300)}` };
  }
  let text;
  try {
    text = JSON.stringify(out);
  } catch (err) {
    text = JSON.stringify({ ok: false, error: `error: unserializable answer: ${String(err?.message ?? err).slice(0, 200)}` });
  }
  process.stdout.write(text, () => process.exit(0));
}

main();
