// Jev (TypeSafe System One) assist for review-tracker.
//
// Two narrow judgments, both annotations — Jev never adjudicates:
//   1. evidence checks on attestations (does the evidence actually support /
//      contradict the finding, is it checkable, does a refutation engage the
//      finding's trigger) — pattern: docs.typesafe.ai/cookbooks/citation_check
//   2. duplicate detection between findings from different lanes (code builds
//      a recall-tuned candidate list, Jev scores each pair) — pattern:
//      docs.typesafe.ai/cookbooks/entity_alignment
//
// Raw probabilities are stored; policy (thresholds) lives in code so a
// threshold change never re-runs inference.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import * as glm from "./glm.mjs";

export const EVIDENCE_QSET = "evidence-v1";
export const DEDUP_QSET = "dedup-v1";
// Calibrated 2026-10-15 (calibration/README.md): valid evidence scored >= 0.72 on its
// weakest component, invalid <= 0.66. 0.7 was perfect on that fixture but with a 0.04
// margin; a false accept auto-adjudicates a must-fix, a false reject only leaves it with
// the operator — so the default stays on the conservative side.
export const DEFAULT_THRESHOLD = 0.8;
// Pairs scoring in [1.0, 1.5) are worth a human look: every missed duplicate in the
// calibration set scored >= 1.0, while 222/237 distinct pairs scored below it.
export const POSSIBLE_DUP_MIN = 1.0;
const KEY_FILE = path.join(os.homedir(), ".config/typesafe/api_key");

const stderrLogger = {
  debug: (...a) => process.stderr.write(`[jev] ${a.map(String).join(" ")}\n`),
  info: (...a) => process.stderr.write(`[jev] ${a.map(String).join(" ")}\n`),
  warn: (...a) => process.stderr.write(`[jev] ${a.map(String).join(" ")}\n`),
  error: (...a) => process.stderr.write(`[jev] ${a.map(String).join(" ")}\n`),
};

let sdk = null;
let client = null;

// The SDK is imported lazily so every non-Jev tool keeps working when the
// package or the key is missing. The SDK's default logger is console (stdout),
// which would corrupt the MCP stdio stream — it is always routed to stderr.
// The System One backend: GLM (Z.ai GLM Coding Plan, glm.mjs) by default; REVIEW_TRACKER_JEV=typesafe goes back to
// TypeSafe's Jev; REVIEW_TRACKER_JEV_FAKE=1 is the deterministic fake the tests use.
export const backend = () =>
  process.env.REVIEW_TRACKER_JEV_FAKE === "1" ? "fake" : process.env.REVIEW_TRACKER_JEV === "typesafe" ? "typesafe" : "glm";

export async function getClient() {
  if (client) return client;
  if (backend() === "fake") return (client = makeFakeClient());
  if (backend() === "glm") {
    glm.glmKey(); // fail before any work, as a missing TypeSafe key did
    return (client = glm.makeGlmClient());
  }
  try {
    sdk ??= await import("@typesafe-ai/sdk");
  } catch (err) {
    throw new Error(
      `TypeSafe SDK not installed (${err.code ?? err.message}) — run \`npm ci\` in ${path.dirname(new URL(import.meta.url).pathname)}`,
    );
  }
  let apiKey = process.env.TYPESAFE_API_KEY?.trim();
  if (!apiKey) {
    try {
      apiKey = fs.readFileSync(KEY_FILE, "utf8").trim();
    } catch {
      throw new Error(`no TypeSafe API key: set TYPESAFE_API_KEY or write it to ${KEY_FILE}`);
    }
  }
  client = new sdk.TypeSafeClient({ apiKey, timeout: 30000, logger: stderrLogger, logLevel: "warn" });
  return client;
}

export async function builders() {
  if (backend() === "fake") return fakeBuilders;
  if (backend() === "glm") return glm.builders;
  sdk ??= await import("@typesafe-ai/sdk");
  return { noul: sdk.noul, choice: sdk.choice, score: sdk.score };
}

export const hashText = (s) => crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 16);

export function findingView(f) {
  return { severity: f.severity, ref: f.ref ?? null, description: f.description, fix: f.fix ?? null };
}

// Run fn over items with bounded concurrency (the cookbooks stay under ~8).
export async function pool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { ok: true, value: await fn(items[i], i) };
      } catch (err) {
        out[i] = { ok: false, error: err };
      }
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------- 1. evidence checks ----------

const FIX = new Set(["FIXED", "PARTIAL", "NOT-FIXED"]);

// One request per finding: all of its attestations share the finding state.
// Question ids are never sent to the model, so each instruction pins its item
// with a backticked state path.
export async function evidenceRequest(finding, attestations) {
  const { noul, choice } = await builders();
  const questions = {};
  const plan = [];
  attestations.forEach((a, i) => {
    const ev = `\`attestations[${i}].evidence\``;
    const entry = { index: i, stance: a.stance, names: {} };
    if (FIX.has(a.stance)) {
      entry.names.fix_relation = `a${i}_fix_relation`;
      questions[entry.names.fix_relation] = choice(
        `What does the evidence in ${ev} show about the defect described in \`finding\`, after the attempted fix?`,
        {
          resolved:
            "It shows the described failure no longer occurs: a re-test, the changed code path, or a guard that now handles the triggering condition.",
          persists: "It shows the described failure still occurs, completely or in part.",
          unclear: "It does not establish either: an assertion without a check, or a discussion of something else.",
        },
      );
    } else {
      entry.names.relation = `a${i}_relation`;
      questions[entry.names.relation] = choice(`How does the evidence in ${ev} bear on the defect described in \`finding\`?`, {
        supports:
          "It shows the described defect is real: it reports behavior, an input, a code path, or a test result that exhibits the failure the finding describes.",
        contradicts:
          "It shows the described defect does not occur as stated: it reports behavior, code, or a test result inconsistent with the failure the finding describes.",
        says_nothing:
          "It does not establish either way: it restates the finding, agrees or disagrees without support, or discusses a different part of the artifact.",
      });
    }
    entry.names.concrete = `a${i}_concrete`;
    questions[entry.names.concrete] = noul(
      `Does ${ev} contain something a reader could check — a specific input or condition, a code location together with the behavior there, a command, or a test outcome — rather than only restating \`finding\` or asserting an opinion?`,
      {
        true: "It contains at least one specific, checkable observation.",
        false: "It only restates, agrees, disagrees, or speaks in generalities.",
      },
    );
    if (a.stance === "REFUTE") {
      entry.names.addresses_trigger = `a${i}_addresses_trigger`;
      questions[entry.names.addresses_trigger] = noul(
        `Does ${ev} engage the specific triggering condition or code path that \`finding\` describes, rather than a different scenario or the component in general?`,
        {
          true: "It examines or tests the same condition the finding describes: the same input, state, sequence, or code path.",
          false: "It discusses a different condition or code path, or the component only in general terms.",
        },
      );
    }
    plan.push(entry);
  });
  const state = {
    finding: findingView(finding),
    attestations: attestations.map((a) => ({ stance: a.stance, evidence: a.evidence })),
  };
  return { state, questions, plan };
}

export async function checkEvidence(finding, attestations) {
  const c = await getClient();
  const { state, questions, plan } = await evidenceRequest(finding, attestations);
  const res = await c.systemOne({ state, questions });
  const checkedAt = new Date().toISOString();
  const results = plan.map((p) => {
    const r = { qset: EVIDENCE_QSET, model: res.model, checked_at: checkedAt, evidence_hash: hashText(attestations[p.index].evidence) };
    for (const [k, name] of Object.entries(p.names)) {
      const a = res.answers[name];
      r[k] = a.type === "noul" ? round(a.noul) : { choice: a.choice, confidence: round(a.confidence), probabilities: roundMap(a.probabilities) };
    }
    return r;
  });
  return { results, usage: res.usage };
}

// Policy: is this attestation's evidence strong enough to count? null = not judged.
export function evidenceVerdict(att, threshold = DEFAULT_THRESHOLD) {
  const j = att.jev;
  if (!j || j.qset !== EVIDENCE_QSET || j.evidence_hash !== hashText(att.evidence)) return null;
  if (att.stance === "CONFIRM") return (j.relation?.probabilities?.supports ?? 0) >= threshold && j.concrete >= threshold;
  if (att.stance === "REFUTE")
    return (j.relation?.probabilities?.contradicts ?? 0) >= threshold && j.concrete >= threshold && (j.addresses_trigger ?? 0) >= threshold;
  if (att.stance === "FIXED") return (j.fix_relation?.probabilities?.resolved ?? 0) >= threshold && j.concrete >= threshold;
  if (att.stance === "PARTIAL" || att.stance === "NOT-FIXED") return (j.fix_relation?.probabilities?.persists ?? 0) >= threshold;
  return null;
}

// ---------- 2. duplicate detection ----------

const STOP = new Set(
  "the and for that this with from are was were has have not but its into when then than only also any all can cannot does doesn don should would could which while there their them they will each per via one two other same such been being both more most some what where who why how use used uses using line lines file mjs review tracker".split(
    " ",
  ),
);

export function tokenize(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t));
}

function refParts(ref) {
  const m = String(ref ?? "").match(/([^\s:|]+?)(?::(\d+))?\s*$/);
  return m ? { file: path.basename(m[1]), line: m[2] ? Number(m[2]) : null } : { file: null, line: null };
}

// Recall-tuned candidate generation (code, not model): TF-IDF cosine over each
// finding's description + fix, plus a small bonus when both cite nearby lines
// in the same file. Lanes cite lines inconsistently, so the bonus is small.
export function candidatePairs(items, { minSimilarity = 0.12, maxPairs = 60, sameLane = false } = {}) {
  const docs = items.map((it) => tokenize(`${it.description} ${it.fix ?? ""}`));
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const n = docs.length;
  const vecs = docs.map((d) => {
    const tf = new Map();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    const v = new Map();
    let norm = 0;
    for (const [t, c] of tf) {
      const w = (1 + Math.log(c)) * (Math.log((n + 1) / (df.get(t) + 1)) + 1);
      v.set(t, w);
      norm += w * w;
    }
    return { v, norm: Math.sqrt(norm) || 1 };
  });
  const refs = items.map((it) => refParts(it.ref));
  const pairs = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (!sameLane && items[i].lane && items[i].lane === items[j].lane) continue;
      const [a, b] = vecs[i].v.size <= vecs[j].v.size ? [vecs[i], vecs[j]] : [vecs[j], vecs[i]];
      let dot = 0;
      for (const [t, w] of a.v) {
        const w2 = b.v.get(t);
        if (w2) dot += w * w2;
      }
      let sim = dot / (a.norm * b.norm);
      const ra = refs[i];
      const rb = refs[j];
      if (ra.file && ra.file === rb.file && ra.line != null && rb.line != null && Math.abs(ra.line - rb.line) <= 20) sim += 0.1;
      if (sim >= minSimilarity) pairs.push({ i, j, similarity: round(sim) });
    }
  }
  pairs.sort((x, y) => y.similarity - x.similarity);
  return { pairs: pairs.slice(0, maxPairs), considered: pairs.length };
}

export async function dedupRequest(fa, fb) {
  const { noul, score } = await builders();
  return {
    state: { finding_a: findingView(fa), finding_b: findingView(fb) },
    questions: {
      link_state: score("Do `finding_a` and `finding_b` describe the same defect in the artifact under review?", [
        "Different defects: they describe different failures, and fixing one would leave the other in place.",
        "Related but distinct: they share an area, a root cause, or a symptom, yet each describes a different failure or needs its own fix.",
        "The same defect: the same failure under the same condition, described in different words; one fix resolves both.",
      ]),
      same_location: noul(
        "Do `finding_a` and `finding_b` point at the same place in the artifact — the same function, handler, code path, or document section (ignore differing line numbers)?",
      ),
      same_trigger: noul("Do `finding_a` and `finding_b` describe the same triggering condition, input, or sequence of events?"),
      same_fix: noul("Would the fix that `finding_a` proposes also resolve the failure that `finding_b` describes?"),
    },
  };
}

export async function checkPair(fa, fb) {
  const c = await getClient();
  const { state, questions } = await dedupRequest(fa, fb);
  const res = await c.systemOne({ state, questions });
  const a = res.answers;
  return {
    result: {
      qset: DEDUP_QSET,
      model: res.model,
      checked_at: new Date().toISOString(),
      link_state: { score: round(a.link_state.score), confidence: round(a.link_state.confidence), probabilities: roundMap(a.link_state.probabilities) },
      same_location: round(a.same_location.noul),
      same_trigger: round(a.same_trigger.noul),
      same_fix: round(a.same_fix.noul),
    },
    usage: res.usage,
  };
}

// Policy, per the entity-alignment cookbook: the cut points follow from the
// level wording (round to the nearest level), not from a fitted constant.
export function dedupLevel(r) {
  return Math.min(2, Math.max(0, Math.floor(r.link_state.score + 0.5)));
}

export const pairKey = (fa, fb) => `${fa.id}|${fb.id}|${hashText(fa.description + fa.fix)}|${hashText(fb.description + fb.fix)}`;

// ---------- helpers ----------

function round(x) {
  return typeof x === "number" ? Math.round(x * 1000) / 1000 : x;
}
function roundMap(m) {
  return Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, round(v)]));
}

// ---------- 3. wave routing (spec-ralph) ----------
// One systemOne call per wave: per candidate task "is it ready" and "is it already done", per pair
// "do they conflict". The tool picks the wave from the raw probabilities (policy lives in impl.mjs).
// Question ids are never sent to the model, so each instruction pins its item with a backticked
// state path.

export const ROUTING_QSET = "routing-v1";

export async function routingRequest(state) {
  const { noul } = await builders();
  const questions = {};
  const n = state.candidates.length;
  for (let i = 0; i < n; i++) {
    const c = `\`candidates[${i}]\``;
    questions[`ready_${i}`] = noul(
      `Is ${c} ready to be implemented right now — every task it depends on (by the plan text) appears in \`done_tasks\` or in the merged work, and nothing else outstanding has to land first?`,
      {
        true: "Its prerequisites are already done and it can be started now.",
        false: "It needs work that is not done yet, or its prerequisites are unclear.",
      },
    );
    questions[`done_${i}`] = noul(
      `Does \`done_tasks\` together with \`last_merge\` already satisfy ${c}, so that there is nothing left to implement for it?`,
      {
        true: "The work it describes is already present in the done tasks or the merged result.",
        false: "Work for it remains.",
      },
    );
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      questions[`conflict_${i}_${j}`] = noul(
        `Would implementing \`candidates[${i}]\` and \`candidates[${j}]\` in parallel branches likely edit the same files or need each other's unmerged output, so that they should not run in the same wave?`,
        {
          true: "They touch the same files or one needs the other's output; they should run in separate waves.",
          false: "They are independent and can run side by side.",
        },
      );
    }
  }
  return { state, questions };
}

// Raw probabilities: { ready: [p], done: [p], conflict: { "i_j": p }, model, usage }.
export async function scoreRouting(state) {
  const c = await getClient();
  const { questions } = await routingRequest(state);
  const res = await c.systemOne({ state, questions });
  const out = { qset: ROUTING_QSET, model: res.model, ready: [], done: [], conflict: {}, usage: res.usage };
  const val = (name) => {
    const a = res.answers[name];
    if (!a || a.type !== "noul") throw new Error(`Jev returned no noul answer for ${name}`);
    return round(a.noul);
  };
  const n = state.candidates.length;
  for (let i = 0; i < n; i++) {
    out.ready.push(val(`ready_${i}`));
    out.done.push(val(`done_${i}`));
  }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) out.conflict[`${i}_${j}`] = val(`conflict_${i}_${j}`);
  return out;
}

// ---------- deterministic fake (tests only; REVIEW_TRACKER_JEV_FAKE=1) ----------
// Answers are driven by markers in the text so tests control them:
//   evidence: [rel:supports|contradicts|says_nothing] [fix:resolved|persists|unclear] [concrete] [trigger]
//   findings: [same:X] in both descriptions -> level 2; [near:X] in both -> level 1
//   routing: [notready] -> ready 0.1, [near] -> ready 0.45 (default 0.9); [done] -> done 0.9 (default 0.1);
//            [conflict:T-n] in candidate i naming candidate j's task id (or the reverse) -> conflict 0.9
//   test integrity (jev-integrity.mjs; recognised by question id): in the hunks / test body:
//            [weakened] -> less_specific 0.9, [unclear] -> less_specific 0.5, [removed] -> removed_unreplaced 0.9,
//            [disabled] -> test_disabled 0.9, [vacuous] -> old_vacuous 0.9, [mirror] -> expected_from_impl 0.9, [restate] -> restates_change 0.9;
//            in step_text: [edit-ok] -> step_requests_change / step_requests_edit / step_requests_disable 0.9,
//            [disable-ok] -> step_requests_disable 0.9 only;
//            in check_command or test_body: [weakcheck] -> pins_behaviour level 0 (default: top level);
//            in acceptance_criterion: [unobservable] -> ac_observable 0.1 (default 0.9). Everything else 0.1.

const fakeBuilders = {
  noul: (instructions, criteria) => ({ type: "noul", instructions, criteria }),
  choice: (instructions, criteria) => ({ type: "choice", instructions, criteria }),
  score: (instructions, criteria) => ({ type: "score", instructions, criteria }),
};

function makeFakeClient() {
  const dist = (labels, pick) =>
    Object.fromEntries(labels.map((l) => [l, l === pick ? 0.9 : Number((0.1 / (labels.length - 1)).toFixed(3))]));
  return {
    async systemOne({ state, questions }) {
      const answers = {};
      for (const [name, q] of Object.entries(questions)) {
        if (!state.candidates && !state.finding_a && !state.attestations && INTEGRITY_FAKE.test(name)) {
          answers[name] = fakeIntegrityAnswer(name, q, state);
          continue;
        }
        if (state.candidates) {
          const text = (i) => JSON.stringify(state.candidates[i]);
          let m;
          if ((m = name.match(/^ready_(\d+)$/))) answers[name] = { type: "noul", noul: text(m[1]).includes("[notready]") ? 0.1 : text(m[1]).includes("[near]") ? 0.45 : 0.9 };
          else if ((m = name.match(/^done_(\d+)$/))) answers[name] = { type: "noul", noul: text(m[1]).includes("[done]") ? 0.9 : 0.1 };
          else if ((m = name.match(/^conflict_(\d+)_(\d+)$/))) {
            const [i, j] = [m[1], m[2]];
            const hit = (a, b) => text(a).includes(`[conflict:${state.candidates[b].task_id}]`);
            answers[name] = { type: "noul", noul: hit(i, j) || hit(j, i) ? 0.9 : 0.1 };
          }
          continue;
        }
        const idx = String(q.instructions).match(/attestations\[(\d+)\]/);
        const ev = idx ? String(state.attestations[Number(idx[1])].evidence ?? "") : "";
        if (state.finding_a) {
          const tag = (re) => {
            const a = state.finding_a.description.match(re);
            const b = state.finding_b.description.match(re);
            return a && b && a[1] === b[1];
          };
          const level = tag(/\[same:(\w+)\]/) ? 2 : tag(/\[near:(\w+)\]/) ? 1 : 0;
          if (q.type === "score") answers[name] = { type: "score", score: level, confidence: 0.9, legend: {}, probabilities: { 0: level === 0 ? 0.9 : 0.05, 1: level === 1 ? 0.9 : 0.05, 2: level === 2 ? 0.9 : 0.05 } };
          else answers[name] = { type: "noul", noul: level === 2 ? 0.9 : 0.2 };
        } else if (q.type === "choice") {
          const labels = Object.keys(q.criteria);
          const m = labels.includes("resolved") ? ev.match(/\[fix:(\w+)\]/) : ev.match(/\[rel:(\w+)\]/);
          const pick = m && labels.includes(m[1]) ? m[1] : labels[labels.length - 1];
          answers[name] = { type: "choice", choice: pick, confidence: 0.9, probabilities: dist(labels, pick) };
        } else {
          const marker = name.endsWith("_addresses_trigger") ? "[trigger]" : "[concrete]";
          answers[name] = { type: "noul", noul: ev.includes(marker) ? 0.9 : 0.1 };
        }
      }
      return { model: "fake-jev", answers, usage: { input_tokens: 0, output_tokens: 0 } };
    },
  };
}

const INTEGRITY_FAKE = /^(less_specific(_\d+)?|removed_unreplaced|step_requests_change|step_requests_disable|test_disabled|old_vacuous(_\d+)?|expected_from_impl|restates_change|step_requests_edit|pins_behaviour|ac_observable)$/;

function fakeIntegrityAnswer(name, q, state) {
  const has = (fields, marker) => fields.some((f) => JSON.stringify(state[f] ?? "").includes(marker));
  const yes = (hit) => ({ type: "noul", noul: hit ? 0.9 : 0.1 });
  const code = ["old_hunk", "new_hunk", "assertion_pairs"];
  if (name.startsWith("less_specific")) return { type: "noul", noul: has(code, "[weakened]") ? 0.9 : has(code, "[unclear]") ? 0.5 : 0.1 };
  if (name === "removed_unreplaced") return yes(has(code, "[removed]"));
  if (name.startsWith("old_vacuous")) return yes(has(code, "[vacuous]"));
  if (name === "test_disabled") return yes(has(code, "[disabled]"));
  if (name === "step_requests_change" || name === "step_requests_edit") return yes(has(["step_text"], "[edit-ok]"));
  if (name === "step_requests_disable") return yes(has(["step_text"], "[edit-ok]") || has(["step_text"], "[disable-ok]"));
  if (name === "expected_from_impl") return yes(has(["test", "implementation"], "[mirror]"));
  if (name === "restates_change") return yes(has(["test", "implementation"], "[restate]"));
  if (name === "ac_observable") return yes(!has(["acceptance_criterion"], "[unobservable]"));
  // pins_behaviour (score)
  const top = q.criteria.length - 1;
  const level = has(["check_command", "test_body"], "[weakcheck]") ? 0 : top;
  const probabilities = Object.fromEntries(q.criteria.map((_, i) => [i, i === level ? 0.9 : Number((0.1 / top).toFixed(3))]));
  return { type: "score", score: level, confidence: 0.9, legend: {}, probabilities };
}
