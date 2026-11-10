// GLM (Z.ai GLM Coding Plan) as the review-tracker's System One: a drop-in for Jev's
// client.systemOne({ state, questions }) on an Anthropic-compatible Messages endpoint.
//
// Questions are the plain objects jev.mjs's builders make ({ type: "noul"|"choice"|"score", instructions, criteria }).
// One request per systemOne call; the answers come back as structured output through one forced tool call whose
// input_schema has one property per question, and are returned in Jev's answer shapes:
//   noul   -> { type: "noul", noul: p }
//   choice -> { type: "choice", choice, confidence, probabilities: { label: p } }
//   score  -> { type: "score", score: Σ level·p, confidence, probabilities: { "0": p, ... }, legend }
//
// Endpoint and key follow `npx @z_ai/coding-helper` (~/.chelper/config.yaml), overridable:
//   REVIEW_TRACKER_GLM_URL    (default: from the `plan` field; glm_coding_plan_global -> https://api.z.ai/api/anthropic,
//                              any other plan -> https://open.bigmodel.cn/api/anthropic)
//   REVIEW_TRACKER_GLM_MODEL  (default glm-5.3-flash, coding-helper's default)
//   REVIEW_TRACKER_GLM_KEY    (default: `api_key` in ~/.chelper/config.yaml, else ~/.config/review-tracker/glm_key)
// The older REVIEW_TRACKER_ROUTER_{URL,MODEL,KEY} names are still read.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHELPER_FILE = path.join(os.homedir(), ".chelper/config.yaml");
const KEY_FILE = path.join(os.homedir(), ".config/review-tracker/glm_key");
const OLD_KEY_FILE = path.join(os.homedir(), ".config/review-tracker/router_key");
const GLOBAL_URL = "https://api.z.ai/api/anthropic";
const CN_URL = "https://open.bigmodel.cn/api/anthropic";
const DEFAULT_MODEL = "glm-5.3-flash";
// GLM reasons before its tool call: a routing call over ~16 long plan steps ran past 180 s twice (wave 4).
const TIMEOUT_MS = 480_000;
const ATTEMPTS = 3;
// GLM reasons before its tool call, and the reasoning counts against max_tokens: budgets start at MIN_TOKENS.
const MIN_TOKENS = 16_384;
const MAX_TOKENS_CEILING = 65_536;

const env = (...names) => names.map((n) => process.env[n]?.trim()).find(Boolean);

// coding-helper's config is flat `key: value` YAML; two scalar keys are read, so no YAML dependency.
function chelper() {
  let text;
  try {
    text = fs.readFileSync(CHELPER_FILE, "utf8");
  } catch {
    return {};
  }
  const get = (k) => text.match(new RegExp(`^${k}:[ \\t]*['"]?([^'"\\n]*?)['"]?[ \\t]*$`, "m"))?.[1]?.trim() || undefined;
  return { apiKey: get("api_key"), plan: get("plan") };
}

export function glmKey() {
  const k = env("REVIEW_TRACKER_GLM_KEY", "REVIEW_TRACKER_ROUTER_KEY") ?? chelper().apiKey;
  if (k) return k;
  for (const f of [KEY_FILE, OLD_KEY_FILE]) {
    try {
      const v = fs.readFileSync(f, "utf8").split("\n")[0].trim();
      if (v) return v;
    } catch {}
  }
  throw new Error(`no GLM API key: run \`npx @z_ai/coding-helper\` (writes ${CHELPER_FILE}), set REVIEW_TRACKER_GLM_KEY, or write it to ${KEY_FILE}`);
}

export function glmBaseUrl() {
  const u = env("REVIEW_TRACKER_GLM_URL", "REVIEW_TRACKER_ROUTER_URL");
  if (u) return u.replace(/\/+$/, "");
  const plan = chelper().plan;
  return plan && plan !== "glm_coding_plan_global" ? CN_URL : GLOBAL_URL;
}

export const glmModel = () => env("REVIEW_TRACKER_GLM_MODEL", "REVIEW_TRACKER_ROUTER_MODEL") ?? DEFAULT_MODEL;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Structured output on the Anthropic-compatible endpoint: one forced tool call whose input_schema is the shape.
// (Z.ai's documented JSON mode, response_format json_object, is an OpenAI chat/completions parameter; this endpoint
// takes the tool form.) The reply is then checked in code by `parse`, as Z.ai's docs advise; a reply that fails it is
// asked for once more with the error named. Returns { value: parse(input), model, usage }.
export async function callStructured({ system, user, tool, parse, maxTokens = 8192 }) {
  let res = await callTool({ system, user, tool, maxTokens });
  try {
    return { value: parse(res.input), model: res.model, usage: res.usage };
  } catch (err) {
    const retryUser = `${user}\n\nYour previous ${tool.name} call was rejected: ${err.message}. Call ${tool.name} again with every required field present and valid.`;
    res = await callTool({ system, user: retryUser, tool, maxTokens });
    return { value: parse(res.input), model: res.model, usage: res.usage };
  }
}

// One forced tool call; returns { input, model, usage }. Retries a network error, 429 and 5xx (backoff 2s, 6s).
export async function callTool({ system, user, tool, maxTokens = 8192 }) {
  const base = glmBaseUrl();
  const model = glmModel();
  const key = glmKey();
  const body = {
    model,
    max_tokens: Math.min(MAX_TOKENS_CEILING, Math.max(MIN_TOKENS, maxTokens)),
    temperature: 0,
    system,
    tools: [tool],
    tool_choice: { type: "tool", name: tool.name },
    messages: [{ role: "user", content: user }],
  };
  let last;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (attempt > 1 && !last?.budget) await sleep(attempt === 2 ? 2000 : 6000);
    let res;
    try {
      res = await fetch(`${base}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      last = new Error(`GLM request failed: ${err.message}`);
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      last = new Error(`GLM HTTP ${res.status}: ${text.slice(0, 300)}`);
      if (res.status === 429 || res.status >= 500) continue;
      throw last;
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      last = new Error(`GLM returned non-JSON: ${text.slice(0, 200)}`);
      continue;
    }
    const call = (json.content ?? []).find((b) => b.type === "tool_use" && b.name === tool.name);
    if (!call) {
      last = new Error(`GLM returned no ${tool.name} call (stop_reason ${json.stop_reason}, max_tokens ${body.max_tokens})`);
      // GLM reasons before the tool call; a reply cut off by the budget is retried with double the budget.
      if (json.stop_reason === "max_tokens") {
        last.budget = true;
        body.max_tokens = Math.min(MAX_TOKENS_CEILING, body.max_tokens * 2);
      }
      continue;
    }
    return { input: call.input ?? {}, model: json.model ?? model, usage: json.usage ?? null };
  }
  throw last;
}

// ---------- System One over GLM ----------

// Builders with Jev's signatures: noul(instructions, criteria?), choice(instructions, { label: meaning }),
// score(instructions, [level 0 meaning, level 1 meaning, ...]).
export const builders = {
  noul: (instructions, criteria) => ({ type: "noul", instructions, criteria }),
  choice: (instructions, criteria) => ({ type: "choice", instructions, criteria }),
  score: (instructions, criteria) => ({ type: "score", instructions, criteria }),
};

const SYSTEM = `You answer typed questions about a JSON state, one answer per question, each judged independently from the state alone. Questions refer to parts of the state by backticked paths such as \`finding\` or \`candidates[2]\`.

Every answer is a calibrated probability, never a hedge: 0.95 means you would be wrong about 1 time in 20. Use values near 0.5 only when the state genuinely does not decide the question. For a choice or a score question, give a probability for every option; they should sum to 1.

Call submit_answers exactly once, with every question answered.`;

const PROB = { type: "number", minimum: 0, maximum: 1 };

function levelsOf(q) {
  if (Array.isArray(q.criteria)) return q.criteria;
  if (q.criteria && typeof q.criteria === "object") return Object.values(q.criteria);
  return ["no", "partly", "yes"];
}

function describe(q) {
  const lines = [q.instructions];
  if (q.type === "noul") {
    if (q.criteria?.true) lines.push(`Probability of TRUE. True means: ${q.criteria.true}`);
    else lines.push("Probability that the answer is yes.");
    if (q.criteria?.false) lines.push(`False means: ${q.criteria.false}`);
  } else if (q.type === "choice") {
    for (const [label, meaning] of Object.entries(q.criteria ?? {})) lines.push(`- ${label}: ${meaning}`);
    lines.push("Give the probability of each option.");
  } else if (q.type === "score") {
    levelsOf(q).forEach((meaning, i) => lines.push(`- level ${i}: ${meaning}`));
    lines.push("Give the probability of each level.");
  }
  return lines.join("\n");
}

function schemaOf(q) {
  if (q.type === "noul") return { ...PROB, description: describe(q) };
  const keys = q.type === "choice" ? Object.keys(q.criteria ?? {}) : levelsOf(q).map((_, i) => `level_${i}`);
  return {
    type: "object",
    description: describe(q),
    additionalProperties: false,
    required: keys,
    properties: Object.fromEntries(keys.map((k) => [k, PROB])),
  };
}

// Tool property names must be simple identifiers; question ids are mapped onto q1, q2, ... and back.
export function toolFor(questions) {
  const ids = Object.keys(questions);
  const alias = Object.fromEntries(ids.map((id, i) => [id, `q${i + 1}`]));
  const tool = {
    name: "submit_answers",
    description: "Submit the answer to every question.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ids.map((id) => alias[id]),
      properties: Object.fromEntries(ids.map((id) => [alias[id], schemaOf(questions[id])])),
    },
  };
  return { tool, alias };
}

const clamp = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`non-numeric probability ${JSON.stringify(v)}`);
  return Math.min(1, Math.max(0, n));
};

function normalise(raw, keys) {
  const vals = keys.map((k) => clamp(raw?.[k]));
  const sum = vals.reduce((a, b) => a + b, 0);
  return Object.fromEntries(keys.map((k, i) => [k, sum > 0 ? vals[i] / sum : 1 / keys.length]));
}

// Turns the tool input back into Jev's answer shapes; a missing or malformed answer throws.
export function toAnswers(questions, input, alias) {
  const answers = {};
  for (const [id, q] of Object.entries(questions)) {
    const raw = input?.[alias[id]];
    if (raw === undefined || raw === null) throw new Error(`GLM did not answer ${id}`);
    if (q.type === "noul") {
      answers[id] = { type: "noul", noul: clamp(typeof raw === "object" ? (raw.p ?? raw.probability) : raw) };
    } else if (q.type === "choice") {
      const keys = Object.keys(q.criteria ?? {});
      const probabilities = normalise(raw, keys);
      const choice = keys.reduce((a, b) => (probabilities[b] > probabilities[a] ? b : a), keys[0]);
      answers[id] = { type: "choice", choice, confidence: probabilities[choice], probabilities };
    } else if (q.type === "score") {
      const levels = levelsOf(q);
      const p = normalise(raw, levels.map((_, i) => `level_${i}`));
      const probabilities = Object.fromEntries(levels.map((_, i) => [String(i), p[`level_${i}`]]));
      const score = levels.reduce((acc, _, i) => acc + i * probabilities[String(i)], 0);
      const confidence = Math.max(...Object.values(probabilities));
      answers[id] = { type: "score", score, confidence, probabilities, legend: Object.fromEntries(levels.map((m, i) => [String(i), m])) };
    } else {
      throw new Error(`unknown question type ${q.type} for ${id}`);
    }
  }
  return answers;
}

export function makeGlmClient() {
  return {
    async systemOne({ state, questions }) {
      const { tool, alias } = toolFor(questions);
      const n = Object.keys(questions).length;
      const { value, model, usage } = await callStructured({
        system: SYSTEM,
        user: `State (JSON):\n\n${JSON.stringify(state, null, 1)}\n\nAnswer all ${n} questions in submit_answers.`,
        tool,
        parse: (input) => toAnswers(questions, input, alias),
        maxTokens: MIN_TOKENS + n * 400,
      });
      return { model, usage, answers: value };
    },
  };
}
