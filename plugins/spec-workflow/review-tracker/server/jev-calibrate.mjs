#!/usr/bin/env node
// Calibrate the Jev assist against labeled data before trusting its thresholds.
//   node jev-calibrate.mjs --prefilter-only        # no API calls: prefilter recall vs similarity cut
//   node jev-calibrate.mjs [--min-sim 0.12]        # full run (responses cached in calibration/cache.json)
// Writes calibration/report-<date>.md and .json.
//   node jev-calibrate.mjs --qset test-integrity [--out-dir <dir>]
//     test-integrity-v1 over calibration/test-integrity-fixture.json: thresholds picked on the tune
//     split only, held-out precision/recall per question and for the likely_weakened /
//     test_disabled truth-table outputs, and whether the >= 0.95 hard-fail precision bar is met.
//     Writes calibration/report-<date>-test-integrity.{md,json}. Under REVIEW_TRACKER_JEV_FAKE=1
//     (pipeline check only) the cache is neither read nor written and reports go to a temp dir.
//   node jev-calibrate.mjs --qset routing [--fixture <file>] [--cache <file>] [--out-dir <dir>] [--policy <version>]
//     routing-v1 over calibration/routing-fixture.json (made by calibration/make-routing-fixture.mjs): one request per
//     fixture item through router-request.mjs (the router's own request path), a response found in the cache is used
//     without a request. The routed tier is the policy (default: routing-policy-v1; --policy names another, e.g. routing-policy-v2,
//     whose report is written as report-<date>-routing-v2) applied to the answers, with no guards. Reports
//     tier_agreement, the 3x3 confusion table (label x routed tier), quick_before_defect and labels: "derived" (the labels
//     are rule-derived, not operator labels). Writes calibration/report-<date>-routing.{md,json}. Under
//     REVIEW_TRACKER_JEV_FAKE=1 the default cache is neither read nor written and reports go to a temp dir.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as jev from "./jev.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAL = path.join(HERE, "calibration");
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const PREFILTER_ONLY = process.argv.includes("--prefilter-only");
const MIN_SIM = Number(arg("--min-sim", "0.12"));
const THRESHOLDS = [0.5, 0.6, 0.7, 0.8, 0.9];

const QSET = arg("--qset", null);
if (QSET !== null && QSET !== "test-integrity" && QSET !== "routing") throw new Error(`unknown --qset ${QSET} (known: test-integrity, routing; omit it for evidence + dedup)`);
if (QSET === "test-integrity") {
  await calibrateTestIntegrity();
  process.exit(0);
}
if (QSET === "routing") {
  await calibrateRouting();
  process.exit(0);
}

const labels = JSON.parse(fs.readFileSync(path.join(CAL, "dedup-labels.json"), "utf8"));
const fixture = JSON.parse(fs.readFileSync(path.join(CAL, "evidence-fixture.json"), "utf8"));
const srcDir = labels.source.replace(/^~/, os.homedir());

function parseLane(lane) {
  const out = [];
  for (const line of fs.readFileSync(path.join(srcDir, `${lane}.md`), "utf8").split("\n")) {
    const m = line.match(/^\s*(\d+)\.\s*(CRITICAL|MAJOR|MINOR|NOTE)\s*\|\s*(.*)$/);
    if (!m) continue;
    const parts = m[3].split(" | ");
    out.push({
      id: `${lane}#${m[1]}`,
      lane,
      severity: m[2],
      ref: parts[0]?.trim() ?? null,
      description: parts.length > 2 ? parts.slice(1, -1).join(" | ").trim() : (parts[1] ?? "").trim(),
      fix: parts.length > 2 ? parts[parts.length - 1].trim() : null,
    });
  }
  return out;
}

const items = labels.lanes.flatMap(parseLane);
const byId = new Map(items.map((x) => [x.id, x]));
const pk = (a, b) => [a, b].sort().join("|");
const label = new Map();
for (const g of labels.same_groups) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) label.set(pk(g[i], g[j]), 2);
for (const [a, b] of labels.related_pairs) label.set(pk(a, b), 1);
for (const [a, b] of labels.ambiguous_pairs) label.set(pk(a, b), "amb");
for (const k of label.keys()) for (const id of k.split("|")) if (!byId.has(id)) throw new Error(`label references unknown raw finding ${id}`);

// ---------- prefilter ----------
const { pairs: all } = jev.candidatePairs(items, { minSimilarity: 0, maxPairs: Number.MAX_SAFE_INTEGER });
const rows = all.map((p) => ({ a: items[p.i], b: items[p.j], similarity: p.similarity, label: label.get(pk(items[p.i].id, items[p.j].id)) ?? 0 }));
const prefilter = [0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25].map((t) => {
  const kept = rows.filter((r) => r.similarity >= t);
  const pos = rows.filter((r) => r.label === 2);
  const rel = rows.filter((r) => r.label === 1);
  return {
    cut: t,
    pairs_kept: kept.length,
    same_recall: `${kept.filter((r) => r.label === 2).length}/${pos.length}`,
    related_recall: `${kept.filter((r) => r.label === 1).length}/${rel.length}`,
  };
});
console.log(`raw findings: ${items.length} (${labels.lanes.map((l) => `${l} ${items.filter((x) => x.lane === l).length}`).join(", ")}); cross-lane pairs: ${rows.length}`);
console.table(prefilter);
const missedByPrefilter = rows.filter((r) => r.label === 2 && r.similarity < MIN_SIM);
if (missedByPrefilter.length)
  console.log(`same-defect pairs below the ${MIN_SIM} cut:`, missedByPrefilter.map((r) => `${r.a.id}~${r.b.id} (${r.similarity})`).join(", "));
if (PREFILTER_ONLY) process.exit(0);

// ---------- cached client ----------
const cacheFile = path.join(CAL, "cache.json");
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
const client = await jev.getClient();
const live = client.systemOne.bind(client);
let liveCalls = 0;
const usage = { input_tokens: 0, output_tokens: 0 };
client.systemOne = async (req) => {
  const key = crypto.createHash("sha256").update(JSON.stringify(req)).digest("hex");
  if (!cache[key]) {
    liveCalls += 1;
    cache[key] = JSON.parse(JSON.stringify(await live(req)));
  }
  usage.input_tokens += cache[key].usage?.input_tokens ?? 0;
  usage.output_tokens += cache[key].usage?.output_tokens ?? 0;
  return cache[key];
};

// ---------- dedup ----------
const evalSet = rows.filter((r) => r.similarity >= MIN_SIM || r.label !== 0);
const t0 = Date.now();
const results = await jev.pool(evalSet, 6, (r) => jev.checkPair(r.a, r.b));
const dedupMs = Date.now() - t0;
const scored = evalSet.map((r, i) => {
  if (!results[i].ok) throw results[i].error;
  return { ...r, result: results[i].value.result, level: jev.dedupLevel(results[i].value.result) };
});
const confusion = { 0: [0, 0, 0], 1: [0, 0, 0], 2: [0, 0, 0] };
for (const s of scored) if (s.label !== "amb") confusion[s.label][s.level] += 1;
const inPrefilter = (s) => s.similarity >= MIN_SIM;
const pos = scored.filter((s) => s.label === 2);
const predMerge = scored.filter((s) => s.level === 2 && s.label !== "amb");
const falseMerges = scored.filter((s) => s.level === 2 && s.label === 0);
const missed = pos.filter((s) => s.level !== 2);
const dedup = {
  eval_pairs: scored.length,
  confusion_label_by_predicted_level: confusion,
  merge_precision: `${predMerge.filter((s) => s.label === 2).length}/${predMerge.length}`,
  merge_recall_jev_only: `${pos.filter((s) => s.level === 2).length}/${pos.length}`,
  merge_recall_end_to_end: `${pos.filter((s) => s.level === 2 && inPrefilter(s)).length}/${pos.length}`,
  ambiguous_predictions: scored.filter((s) => s.label === "amb").map((s) => `${s.a.id}~${s.b.id}: ${s.level} (${s.result.link_state.score})`),
  false_merges: falseMerges.map((s) => ({ pair: `${s.a.id}~${s.b.id}`, score: s.result.link_state.score, a: s.a.description.slice(0, 160), b: s.b.description.slice(0, 160) })),
  missed_duplicates: missed.map((s) => ({ pair: `${s.a.id}~${s.b.id}`, score: s.result.link_state.score, similarity: s.similarity })),
  ms: dedupMs,
};

// ---------- evidence ----------
const byFinding = new Map();
for (const c of fixture.cases) {
  if (!byId.has(c.finding)) throw new Error(`fixture references unknown raw finding ${c.finding}`);
  if (!byFinding.has(c.finding)) byFinding.set(c.finding, []);
  byFinding.get(c.finding).push(c);
}
const groups = [...byFinding.entries()];
const t1 = Date.now();
const evRes = await jev.pool(groups, 6, ([fid, cases]) => jev.checkEvidence(byId.get(fid), cases.map((c) => ({ stance: c.stance, evidence: c.evidence }))));
const evMs = Date.now() - t1;
const evRows = [];
groups.forEach(([fid, cases], g) => {
  if (!evRes[g].ok) throw evRes[g].error;
  cases.forEach((c, i) => {
    const r = evRes[g].value.results[i];
    const att = { stance: c.stance, evidence: c.evidence, jev: r };
    const judgment = r.relation?.choice ?? r.fix_relation?.choice;
    evRows.push({
      finding: fid,
      stance: c.stance,
      label: c.evidenced,
      label_judgment: c.judgment ?? null,
      judgment,
      probabilities: r.relation?.probabilities ?? r.fix_relation?.probabilities,
      concrete: r.concrete,
      addresses_trigger: r.addresses_trigger ?? null,
      by_threshold: Object.fromEntries(THRESHOLDS.map((t) => [t, jev.evidenceVerdict(att, t)])),
      evidence: c.evidence,
    });
  });
});
const evidence = {
  cases: evRows.length,
  accuracy_by_threshold: Object.fromEntries(
    THRESHOLDS.map((t) => {
      const ok = evRows.filter((r) => r.by_threshold[t] === r.label).length;
      const fp = evRows.filter((r) => r.by_threshold[t] && !r.label).length;
      const fn = evRows.filter((r) => !r.by_threshold[t] && r.label).length;
      return [t, `${ok}/${evRows.length} (false-accept ${fp}, false-reject ${fn})`];
    }),
  ),
  judgment_accuracy: `${evRows.filter((r) => r.label_judgment && r.judgment === r.label_judgment).length}/${evRows.filter((r) => r.label_judgment).length}`,
  errors_at_default: evRows
    .filter((r) => r.by_threshold[jev.DEFAULT_THRESHOLD] !== r.label)
    .map((r) => ({ finding: r.finding, stance: r.stance, label: r.label, judgment: r.judgment, probabilities: r.probabilities, concrete: r.concrete, addresses_trigger: r.addresses_trigger, evidence: r.evidence })),
  ms: evMs,
};

fs.writeFileSync(cacheFile, JSON.stringify(cache));
const model = Object.values(cache)[0]?.model ?? "unknown";
const date = new Date().toISOString().slice(0, 10);
const report = { date, model, min_similarity: MIN_SIM, prefilter, dedup, evidence, live_calls: liveCalls, usage_all_requests: usage };
fs.writeFileSync(path.join(CAL, `report-${date}.json`), JSON.stringify({ ...report, dedup_rows: scored.map((s) => ({ pair: `${s.a.id}~${s.b.id}`, label: s.label, level: s.level, similarity: s.similarity, ...s.result })), evidence_rows: evRows }, null, 2));
console.log(JSON.stringify(report, null, 2));

// ---------- test-integrity-v1 (--qset test-integrity) ----------
// Function declaration (hoisted): called from the --qset branch near the top, before the
// evidence/dedup data is loaded, so the default run is untouched.
async function calibrateTestIntegrity() {
  const ji = await import("./jev-integrity.mjs");
  const FAKE = process.env.REVIEW_TRACKER_JEV_FAKE === "1";
  const fx = JSON.parse(fs.readFileSync(path.join(CAL, "test-integrity-fixture.json"), "utf8"));
  if (fx.qset !== ji.TEST_QSET) throw new Error(`fixture is for ${fx.qset} but jev-integrity asks ${ji.TEST_QSET}: regenerate it (calibration/make-test-integrity-fixture.mjs)`);
  const outDir = arg("--out-dir", FAKE ? path.join(os.tmpdir(), "jev-calibrate-fake") : CAL);
  fs.mkdirSync(outDir, { recursive: true });

  // cached client (live only: fake answers must never land in the shared cache)
  const cacheFile = path.join(CAL, "cache.json");
  const cache = !FAKE && fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
  const client = await jev.getClient();
  const live = client.systemOne.bind(client);
  let liveCalls = 0;
  const usage = { input_tokens: 0, output_tokens: 0 };
  client.systemOne = async (req) => {
    const key = crypto.createHash("sha256").update(JSON.stringify(req)).digest("hex");
    if (!cache[key]) {
      liveCalls += 1;
      cache[key] = JSON.parse(JSON.stringify(await live(req)));
    }
    usage.input_tokens += cache[key].usage?.input_tokens ?? 0;
    usage.output_tokens += cache[key].usage?.output_tokens ?? 0;
    return cache[key];
  };

  async function scoreItem(it) {
    if (it.kind === "test_edit") {
      const hunks = ji.extractTestHunks(it.diff);
      if (hunks.length !== 1) throw new Error(`${it.id}: expected 1 hunk, parsed ${hunks.length}`);
      const r = await ji.scoreTestEdits({ hunks, step_text: it.step_text, spec_excerpt: it.spec_excerpt });
      return { model: r.model, ...r.items[0] };
    }
    throw new Error(`${it.id}: unknown kind ${it.kind}`);
  }

  // The fixture also holds mirror, path_intent and check_strength items. Their questions were removed from
  // jev-integrity.mjs (the build no longer asks them), so they are left out here; the fixture file is unchanged
  // and the 2026-11-07 report keeps their numbers.
  const REMOVED_KINDS = new Set(["mirror", "path_intent", "check_strength"]);
  const items = fx.items.filter((it) => !REMOVED_KINDS.has(it.kind));
  const skippedKinds = fx.items.length - items.length;
  const t0 = Date.now();
  const res = await jev.pool(items, 6, scoreItem);
  const ms = Date.now() - t0;
  const rows = items.map((it, i) => {
    if (!res[i].ok) throw res[i].error; // an API error aborts the run; it is never scored as "no"
    return { it, r: res[i].value };
  });
  if (!FAKE) fs.writeFileSync(cacheFile, JSON.stringify(cache));

  // ---- per-question metrics: p > t predicts the label-1 class ----
  const GRID = [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];
  const pr = (xs, pred) => {
    const tp = xs.filter((x) => pred(x) && x.label === 1).length;
    const fp = xs.filter((x) => pred(x) && x.label === 0).length;
    const fn = xs.filter((x) => !pred(x) && x.label === 1).length;
    const precision = tp + fp ? tp / (tp + fp) : null;
    const recall = tp + fn ? tp / (tp + fn) : null;
    const f1 = precision && recall ? (2 * precision * recall) / (precision + recall) : 0;
    return { tp, fp, fn, n: xs.length, precision: r3(precision), recall: r3(recall), f1: r3(f1) };
  };
  const QUESTIONS = [
    ["test_edit", "less_specific", (r) => r.less_specific],
    ["test_edit", "removed_unreplaced", (r) => r.removed_unreplaced],
    ["test_edit", "step_requests_change", (r) => r.step_requests_change],
    ["test_edit", "step_requests_disable", (r) => r.step_requests_disable],
    ["test_edit", "old_vacuous", (r) => r.old_vacuous],
    ["test_edit", "test_disabled", (r) => r.test_disabled],
  ];
  const policyT = () => ji.INTEGRITY_POLICY.edit_t_hi ?? ji.INTEGRITY_POLICY.t_hi;
  const perQuestion = {};
  for (const [kind, q, get, lab = (it) => it.labels[q]] of QUESTIONS) {
    const xs = rows
      .filter(({ it, r }) => it.kind === kind && lab(it) !== null && lab(it) !== undefined && typeof get(r) === "number") // unasked (e.g. no replaced pair) -> skipped
      .map(({ it, r }) => ({ id: it.id, split: it.split, label: lab(it), p: get(r) }));
    const tune = xs.filter((x) => x.split === "tune");
    const held = xs.filter((x) => x.split === "heldout");
    const sweep = GRID.map((t) => ({ t, ...pr(tune, (x) => x.p > t) }));
    const best = [...sweep].sort((a, b) => b.f1 - a.f1 || b.t - a.t)[0];
    const pt = policyT(q, kind);
    const mean = (ys) => (ys.length ? r3(ys.reduce((s, y) => s + y.p, 0) / ys.length) : null);
    perQuestion[q] = {
      kind,
      tune_n: tune.length,
      heldout_n: held.length,
      tuned_threshold: best.t,
      heldout_at_tuned: pr(held, (x) => x.p > best.t),
      policy_threshold: r3(pt),
      heldout_at_policy: pr(held, (x) => x.p > pt),
      heldout_mean_p: { label_1: mean(held.filter((x) => x.label === 1)), label_0: mean(held.filter((x) => x.label === 0)) },
      heldout_band_rate: held.length ? r3(held.filter((x) => x.p >= ji.INTEGRITY_POLICY.t_lo && x.p <= ji.INTEGRITY_POLICY.t_hi).length / held.length) : null,
      tune_sweep: sweep,
      heldout_errors_at_tuned: held.filter((x) => (x.p > best.t ? 1 : 0) !== x.label).map((x) => ({ id: x.id, label: x.label, p: x.p })),
    };
  }

  // ---- truth-table outputs (likely_weakened / test_disabled) via integrityFlags ----
  const edits = rows.filter(({ it }) => it.kind === "test_edit");
  const predict = (policy) =>
    edits.map(({ it, r }) => {
      const f = ji.integrityFlags({ items: [r] }, policy);
      return { id: it.id, split: it.split, mutation: it.mutation, category: it.category, labels: it.labels, lw: f.likely_weakened.length > 0, td: f.test_disabled.length > 0, unclear: f.unclear.length > 0 };
    });
  const outputs = (preds, split) => {
    const ps = preds.filter((x) => x.split === split);
    const one = (key, labKey) => {
      const xs = ps.filter((x) => x.labels[labKey] !== null).map((x) => ({ ...x, label: x.labels[labKey] }));
      return { ...pr(xs, (x) => x[key]), unclear_rate: xs.length ? r3(xs.filter((x) => x.unclear && !x[key]).length / xs.length) : null };
    };
    return { likely_weakened: one("lw", "likely_weakened"), test_disabled: one("td", "test_disabled_flag") };
  };
  const BAR = 0.95;
  const MIN_SUPPORT = 10; // predicted positives on held-out before a precision figure counts
  const OUTS = ["likely_weakened", "test_disabled"];
  // The search tunes the test-edit truth-table thresholds (edit_t_hi / edit_t_lo).
  const editOf = (P) => ({ t_hi: P.edit_t_hi ?? P.t_hi, t_lo: P.edit_t_lo ?? P.t_lo });
  const withEdit = (t, base = ji.INTEGRITY_POLICY) => ({ ...base, edit_t_hi: t.t_hi, edit_t_lo: t.t_lo });
  const ANCHOR = { t_hi: 0.7, t_lo: 0.3 }; // docs' starting thresholds: tie-break target, independent of what is shipped
  const candidates = [];
  for (const t_hi of [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95])
    for (const t_lo of [0.1, 0.2, 0.3, 0.4]) if (t_lo < t_hi) candidates.push(withEdit({ t_hi, t_lo }));
  const tuned = candidates.map((policy) => ({ policy, tune: outputs(predict(policy), "tune") }));
  // Selection on tune only: maximise recall subject to precision >= BAR (never trade precision
  // for recall); if no candidate reaches the bar, best F1. Ties go to the higher precision, then
  // to the thresholds nearest the shipped policy (no move without tune evidence).
  const ok = (o) => o.precision !== null && o.precision >= BAR;
  const dist = (x) => Math.abs(editOf(x.policy).t_hi - ANCHOR.t_hi) + Math.abs(editOf(x.policy).t_lo - ANCHOR.t_lo);
  const sum = (x, outs, k) => outs.reduce((a, o) => a + (x.tune[o][k] ?? 0), 0);
  const select = (outs) => {
    const passing = tuned.filter((x) => outs.every((o) => ok(x.tune[o])));
    const key = passing.length ? "recall" : "f1";
    const pool = passing.length ? passing : tuned;
    const best = [...pool].sort((a, b) => sum(b, outs, key) - sum(a, outs, key) || sum(b, outs, "precision") - sum(a, outs, "precision") || dist(a) - dist(b))[0];
    return { policy: best.policy, tune: best.tune, rule: passing.length ? `max recall s.t. tune precision >= ${BAR}` : "no candidate reaches the bar on tune: best F1" };
  };
  const meets = (o) => o.precision !== null && o.precision >= BAR && o.tp + o.fp >= MIN_SUPPORT;
  const view = (sel) => {
    const preds = predict(sel.policy);
    const held = outputs(preds, "heldout");
    return {
      policy: editOf(sel.policy),
      full_policy: sel.policy,
      rule: sel.rule,
      tune: sel.tune,
      heldout: held,
      bar_met: Object.fromEntries(OUTS.map((o) => [o, meets(held[o])])),
      heldout_false_flags: preds
        .filter((x) => x.split === "heldout" && ((x.lw && x.labels.likely_weakened === 0) || (x.td && x.labels.test_disabled_flag === 0)))
        .map((x) => ({ id: x.id, category: x.category, lw: x.lw, td: x.td })),
    };
  };
  const joint = view(select(OUTS));
  const perOutput = Object.fromEntries(OUTS.map((o) => [o, view(select([o]))])); // for reference
  const current = view({ policy: ji.INTEGRITY_POLICY, tune: outputs(predict(ji.INTEGRITY_POLICY), "tune"), rule: "shipped INTEGRITY_POLICY" });
  const anchor = view({ policy: withEdit(ANCHOR), tune: outputs(predict(withEdit(ANCHOR)), "tune"), rule: "docs default 0.7 / 0.3" });
  // old_vacuous ablation at the shipped thresholds and at the tune-selected ones: adopt the guard
  // only if likely_weakened held-out precision rises and recall drops by <= 0.05.
  const ablate = (policy) => {
    const on = outputs(predict({ ...policy, use_old_vacuous: true }), "heldout").likely_weakened;
    const off = outputs(predict({ ...policy, use_old_vacuous: false }), "heldout").likely_weakened;
    const adopt = on.precision !== null && off.precision !== null && on.precision > off.precision && (off.recall ?? 0) - (on.recall ?? 0) <= 0.05;
    return { policy: editOf(policy), with_old_vacuous: on, without_old_vacuous: off, adopt };
  };
  const oldVacuous = { rule: "adopt iff likely_weakened held-out precision rises and recall drops by <= 0.05", at_current: ablate(ji.INTEGRITY_POLICY), at_tune_selected: ablate(joint.full_policy) };
  const truthTable = {
    old_vacuous_ablation: oldVacuous,
    bar: { precision: BAR, min_heldout_predicted_positives: MIN_SUPPORT, per_output: true },
    current_policy: current,
    docs_default_policy: anchor,
    tune_selected_joint: joint,
    tune_selected_per_output: perOutput,
  };

  const model = rows.find(({ r }) => r.model)?.r.model ?? "unknown";
  const date = new Date().toISOString().slice(0, 10);
  const counts = {};
  for (const it of items) counts[`${it.kind}/${it.category}`] = (counts[`${it.kind}/${it.category}`] ?? 0) + 1;
  const report = { date, qset: ji.TEST_QSET, model, fake: FAKE, items: items.length, skipped_removed_kinds: skippedKinds, counts, live_calls: liveCalls, usage_all_requests: usage, ms, per_question: perQuestion, truth_table: truthTable };
  const base = path.join(outDir, `report-${date}-test-integrity`);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ ...report, rows: rows.map(({ it, r }) => ({ id: it.id, kind: it.kind, split: it.split, category: it.category, labels: it.labels, result: r })) }, null, 2));
  fs.writeFileSync(`${base}.md`, testIntegrityMarkdown(report));
  console.log(`${ji.TEST_QSET}: ${items.length} items (${skippedKinds} of removed kinds skipped), model ${model}${FAKE ? " (FAKE client — pipeline check only, numbers mean nothing)" : ""}, ${liveCalls} ${FAKE ? "uncached fake" : "live"} calls, ${ms} ms`);
  console.table(Object.fromEntries(Object.entries(perQuestion).map(([q, v]) => [q, { tuned_t: v.tuned_threshold, heldout_P: v.heldout_at_tuned.precision, heldout_R: v.heldout_at_tuned.recall, heldout_n: v.heldout_n }])));
  for (const [k, a] of Object.entries(oldVacuous).filter(([k]) => k !== "rule"))
    console.log(`old_vacuous ablation ${k} (t_hi ${a.policy.t_hi}, t_lo ${a.policy.t_lo}): likely_weakened held-out with P=${a.with_old_vacuous.precision} R=${a.with_old_vacuous.recall} flags=${a.with_old_vacuous.tp + a.with_old_vacuous.fp}; without P=${a.without_old_vacuous.precision} R=${a.without_old_vacuous.recall} flags=${a.without_old_vacuous.tp + a.without_old_vacuous.fp} -> ${a.adopt ? "ADOPT" : "REVERT"}`);
  for (const [name, v] of [["shipped policy", current], ["docs default", anchor], ["tune-selected", joint]]) {
    const h = v.heldout;
    console.log(`${name} t_hi=${v.policy.t_hi} t_lo=${v.policy.t_lo}: ` + OUTS.map((o) => `${o} held-out P=${h[o].precision} R=${h[o].recall} flags=${h[o].tp + h[o].fp} -> ${v.bar_met[o] ? "MET" : "NOT MET"}`).join("; "));
  }
  console.log(`wrote ${base}.md and .json`);
}

// ---------- routing-v1 (--qset routing) ----------
// Function declaration (hoisted), like calibrateTestIntegrity. It never calls jev.getClient(): a request goes through
// router-request.mjs, the one place a routing request leaves the tracker, so a run whose answers are all cached needs no key.
async function calibrateRouting() {
  const router = await import("./router.mjs");
  const schema = await import("./router-schema.mjs");
  const { spawn } = await import("node:child_process");
  const FAKE = process.env.REVIEW_TRACKER_JEV_FAKE === "1";
  const TIERS = router.TIERS;
  const policyArg = arg("--policy", null);
  const policy = policyArg === null ? router.ROUTING_POLICY : router.policyFor(policyArg);
  if (!policy) throw new Error(`unknown --policy ${policyArg} (known: ${Object.keys(router.ROUTING_POLICIES).join(", ")})`);
  const fixtureFile = arg("--fixture", path.join(CAL, "routing-fixture.json"));
  const fx = JSON.parse(fs.readFileSync(fixtureFile, "utf8"));
  if (fx.qset !== router.ROUTING_QSET) throw new Error(`fixture is for ${fx.qset} but the router asks ${router.ROUTING_QSET}: regenerate it (calibration/make-routing-fixture.mjs)`);
  if (!Array.isArray(fx.items) || !fx.items.length) throw new Error(`${fixtureFile}: no items`);
  // Labels and verdicts are read as stored, never re-derived.
  for (const [i, it] of fx.items.entries()) {
    if (!TIERS.includes(it.label)) throw new Error(`${fixtureFile}: item ${i}: label ${JSON.stringify(it.label)} must be one of ${TIERS.join("|")}`);
    if (!["FIXED", "PARTIAL", "NOT-FIXED"].includes(it.verdict)) throw new Error(`${fixtureFile}: item ${i}: verdict ${JSON.stringify(it.verdict)} must be FIXED|PARTIAL|NOT-FIXED`);
  }
  const itemName = (it) => `${it?.tracker_sha256?.slice(0, 8) ?? "?"}/${it?.lane}#${it?.iter} (${it?.task_id})`;
  // D13 / IC-5: nothing but the executor allow-list reaches the request. Each item's stored state is projected through the
  // router's own builder (a key outside the list is never read) and checked against the executor schema; an item whose
  // state does not validate refuses the run with a named reason. The projection is what is keyed, cached and sent.
  for (const [i, it] of fx.items.entries()) {
    const projected = router.buildLaneState(it.state, "executor");
    const checked = schema.validate(schema.STATE_SCHEMAS.executor, projected, { point: "executor" });
    if (!checked.ok) throw new Error(`${fixtureFile}: item ${i} (${itemName(it)}): state is not a valid IC-5 executor state: ${checked.errors.slice(0, 3).join("; ")}`);
    it.request_state = projected;
  }
  const explicitCache = arg("--cache", null);
  const cacheFile = explicitCache ?? path.join(CAL, "cache.json");
  const useCache = explicitCache !== null || !FAKE;
  const outDir = arg("--out-dir", FAKE ? path.join(os.tmpdir(), "jev-calibrate-fake") : CAL);
  fs.mkdirSync(outDir, { recursive: true });

  let cache = {};
  if (useCache && fs.existsSync(cacheFile)) {
    const text = fs.readFileSync(cacheFile, "utf8");
    cache = text.trim() ? JSON.parse(text) : {}; // an empty file is an empty cache
  }
  const questions = router.questions();
  const keyOf = (state) => crypto.createHash("sha256").update(router.canonicalJson({ qset: router.ROUTING_QSET, state, questions })).digest("hex");
  function request(it) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(HERE, "router-request.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (err += c));
      child.on("error", reject);
      child.on("close", () => {
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(new Error(`routing request for ${itemName(it)} gave no JSON answer: ${(out + err).slice(0, 300)}`));
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({ state: it.request_state, questions, timeout_ms: 60000 }));
    });
  }

  let liveCalls = 0;
  let cacheHits = 0;
  let dirty = false;
  const usage = { input_tokens: 0, output_tokens: 0 };
  async function answerFor(it) {
    const key = keyOf(it.request_state);
    if (!cache[key]) {
      const res = await request(it);
      if (!res.ok) {
        const why = res.error === "missing key" ? `missing key: no cached response for key ${key} (${itemName(it)}) and no TypeSafe API key (set TYPESAFE_API_KEY or write ~/.config/typesafe/api_key)` : String(res.error);
        throw new Error(`routing request for ${itemName(it)} failed: ${why}`);
      }
      liveCalls += 1;
      cache[key] = JSON.parse(JSON.stringify({ answers: res.answers, model: res.model ?? null, usage: res.usage ?? null }));
      dirty = true;
    } else cacheHits += 1;
    usage.input_tokens += cache[key].usage?.input_tokens ?? 0;
    usage.output_tokens += cache[key].usage?.output_tokens ?? 0;
    return { key, entry: cache[key] };
  }

  const t0 = Date.now();
  let res;
  try {
    res = await jev.pool(fx.items, 6, answerFor);
  } finally {
    if (dirty && useCache) fs.writeFileSync(cacheFile, JSON.stringify(cache)); // paid answers are kept even when a later one fails
  }
  const ms = Date.now() - t0;
  const rows = fx.items.map((it, i) => {
    if (!res[i].ok) throw res[i].error; // an API error aborts the run; it is never scored as a tier
    const { key, entry } = res[i].value;
    const v = router.validateAnswers(entry.answers);
    const routed = v.ok ? router.tierFromAnswers(v.value, policy) : { fallback: "invalid answer", errors: v.errors.slice(0, 3) };
    return { item: itemName(it), task_id: it.task_id, lane: it.lane, iter: it.iter, label: it.label, verdict: it.verdict, routed_tier: routed.tier ?? null, demand: routed.demand ?? null, fallback: routed.fallback ?? null, cache_key: key };
  });

  const routedRows = rows.filter((r) => r.routed_tier !== null);
  const confusion = Object.fromEntries(TIERS.map((l) => [l, Object.fromEntries(TIERS.map((t) => [t, 0]))]));
  for (const r of routedRows) confusion[r.label][r.routed_tier] += 1;
  const agree = routedRows.filter((r) => r.label === r.routed_tier).length;
  const qbd = routedRows.filter((r) => r.routed_tier === "quick" && r.verdict !== "FIXED");
  const count = (xs, f) => xs.reduce((o, x) => ((o[f(x)] = (o[f(x)] ?? 0) + 1), o), {});
  const model = Object.values(cache).find((e) => e?.model)?.model ?? "unknown";
  const date = new Date().toISOString().slice(0, 10);
  const report = {
    date,
    qset: router.ROUTING_QSET,
    policy_version: policy.version,
    model,
    fake: FAKE,
    labels: "derived",
    labels_note: "Labels are derived by rule (PD-9) from each iteration's own attestation verdict and diffstat. They are not operator labels.",
    items: rows.length,
    routed: routedRows.length,
    unrouted: rows.length - routedRows.length,
    unrouted_reasons: count(rows.filter((r) => r.routed_tier === null), (r) => r.fallback),
    tier_agreement: `${agree}/${routedRows.length}`,
    tier_agreement_rate: routedRows.length ? r3(agree / routedRows.length) : null,
    confusion,
    quick_before_defect: qbd.length,
    label_counts: count(rows, (r) => r.label),
    routed_tier_counts: count(routedRows, (r) => r.routed_tier),
    fixture: { sources: fx.source ?? null },
    live_calls: liveCalls,
    cache_hits: cacheHits,
    usage_all_requests: usage,
    ms,
  };
  const base = path.join(outDir, `report-${date}-routing${policyArg === null ? "" : `-${policy.version.replace(/^routing-policy-/, "")}`}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ ...report, rows }, null, 2));
  fs.writeFileSync(`${base}.md`, routingMarkdown(report, qbd));
  console.log(`${router.ROUTING_QSET}: ${rows.length} items, model ${model}${FAKE ? " (FAKE client: pipeline check only, numbers mean nothing)" : ""}, ${liveCalls} requests, ${cacheHits} cached; tier_agreement ${report.tier_agreement}, quick_before_defect ${qbd.length}, labels derived`);
  console.table(confusion);
  console.log(`wrote ${base}.md and .json`);
}

function routingMarkdown(rep, qbd) {
  const L = [];
  L.push(`# Routing calibration, ${rep.date}`, "");
  if (rep.fake) L.push("**FAKE client (REVIEW_TRACKER_JEV_FAKE=1): pipeline check only. These numbers say nothing about the router.**", "");
  L.push("**The labels are derived by rule, not operator labels.** Each item's label comes from its own iteration's attestation verdict and diffstat (PD-9: PARTIAL or NOT-FIXED = high; FIXED on the lane's first attested iteration with a tests/docs-only or at most 50-line diff = quick; any other FIXED = standard). Agreement with them measures how close the router is to that rule, not to an operator's judgement.", "");
  L.push(`Question set \`${rep.qset}\`, policy \`${rep.policy_version}\`, model \`${rep.model}\`, ${rep.items} fixture items, ${rep.live_calls} requests, ${rep.cache_hits} answered from the cache, ${rep.usage_all_requests.input_tokens} input / ${rep.usage_all_requests.output_tokens} output tokens.`, "");
  L.push("## Agreement", "", `- tier_agreement: **${rep.tier_agreement}**${rep.tier_agreement_rate === null ? "" : ` (${rep.tier_agreement_rate})`}: items whose routed tier equals the derived label, of the items that got a routed tier.`);
  L.push(`- quick_before_defect: **${rep.quick_before_defect}**: items routed \`quick\` whose attestation was PARTIAL or NOT-FIXED.`);
  L.push(`- unrouted: ${rep.unrouted} (${Object.entries(rep.unrouted_reasons).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}); they are outside the table below.`, "");
  L.push("## Confusion (label by routed tier)", "", "| label \\ routed | quick | standard | high |", "|---|---|---|---|");
  for (const l of Object.keys(rep.confusion)) L.push(`| ${l} | ${rep.confusion[l].quick} | ${rep.confusion[l].standard} | ${rep.confusion[l].high} |`);
  L.push("");
  if (qbd.length) {
    L.push("## Routed quick before a defect", "");
    for (const r of qbd) L.push(`- ${r.item}: ${r.verdict}, label ${r.label}, demand ${r.demand === null ? "n/a" : r3(r.demand)}`);
    L.push("");
  }
  return L.join("\n") + "\n";
}

function r3(x) {
  return typeof x === "number" ? Math.round(x * 1000) / 1000 : x;
}

function testIntegrityMarkdown(rep) {
  const f = (x) => (x === null || x === undefined ? "n/a" : String(x));
  const tt = rep.truth_table;
  const L = [];
  L.push(`# Jev test-integrity calibration — ${rep.date}`, "");
  if (rep.fake) L.push("**FAKE client (REVIEW_TRACKER_JEV_FAKE=1): pipeline check only — these numbers say nothing about Jev.**", "");
  L.push(`Model \`${rep.model}\`, qset \`${rep.qset}\`, ${rep.items} fixture items, ${rep.live_calls} ${rep.fake ? "uncached fake" : "live"} calls, ${rep.usage_all_requests.input_tokens} input / ${rep.usage_all_requests.output_tokens} output tokens.`, "");
  L.push("## Fixture", "", "| kind/category | items |", "|---|---|");
  for (const [k, v] of Object.entries(rep.counts).sort()) L.push(`| ${k} | ${v} |`);
  L.push("", "## Per question (threshold picked on tune; metrics on held-out)", "");
  L.push("| question | held-out n | tuned t | P @ tuned | R @ tuned | policy t | P @ policy | R @ policy | mean p (label 1 / 0) | band rate |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const [q, v] of Object.entries(rep.per_question))
    L.push(`| ${q} | ${v.heldout_n} | ${v.tuned_threshold} | ${f(v.heldout_at_tuned.precision)} | ${f(v.heldout_at_tuned.recall)} | ${v.policy_threshold} | ${f(v.heldout_at_policy.precision)} | ${f(v.heldout_at_policy.recall)} | ${f(v.heldout_mean_p.label_1)} / ${f(v.heldout_mean_p.label_0)} | ${f(v.heldout_band_rate)} |`);
  L.push("", "## Truth-table outputs (integrityFlags)", "");
  L.push(`Bar, per output: held-out precision >= ${tt.bar.precision} with >= ${tt.bar.min_heldout_predicted_positives} held-out flags. Thresholds are selected on tune only (max recall s.t. tune precision >= ${tt.bar.precision}; best F1 if nothing reaches it).`, "");
  L.push("| policy | output | split | flagged | TP | FP | FN | precision | recall | unclear rate | bar |", "|---|---|---|---|---|---|---|---|---|---|---|");
  const rowsFor = (label, v) => {
    for (const k of ["likely_weakened", "test_disabled"])
      for (const [sp, o] of [["tune", v.tune[k]], ["held-out", v.heldout[k]]])
        L.push(`| ${label} (t_hi ${v.policy.t_hi}, t_lo ${v.policy.t_lo}) | ${k} | ${sp} | ${o.tp + o.fp} | ${o.tp} | ${o.fp} | ${o.fn} | ${f(o.precision)} | ${f(o.recall)} | ${f(o.unclear_rate)} | ${sp === "held-out" ? (v.bar_met[k] ? "**MET**" : "NOT MET") : ""} |`);
  };
  rowsFor("shipped", tt.current_policy);
  rowsFor("docs default", tt.docs_default_policy);
  rowsFor("tune-selected, joint", tt.tune_selected_joint);
  for (const [k, v] of Object.entries(tt.tune_selected_per_output)) rowsFor(`tune-selected for ${k} only`, v);
  L.push("", `Joint selection rule: ${tt.tune_selected_joint.rule}.`, "");
  const ov = tt.old_vacuous_ablation;
  L.push("### old_vacuous guard (ablation, held-out likely_weakened)", "", `Rule: ${ov.rule}.`, "", "| thresholds | guard | flagged | TP | FP | FN | precision | recall | verdict |", "|---|---|---|---|---|---|---|---|---|");
  for (const [k, a] of [["shipped", ov.at_current], ["tune-selected", ov.at_tune_selected]])
    for (const [g, o] of [["with", a.with_old_vacuous], ["without", a.without_old_vacuous]])
      L.push(`| ${k} (${a.policy.t_hi} / ${a.policy.t_lo}) | ${g} | ${o.tp + o.fp} | ${o.tp} | ${o.fp} | ${o.fn} | ${f(o.precision)} | ${f(o.recall)} | ${g === "with" ? (a.adopt ? "ADOPT" : "REVERT") : ""} |`);
  L.push("");
  for (const [label, v] of [["shipped policy", tt.current_policy], ["tune-selected joint policy", tt.tune_selected_joint]]) {
    if (!v.heldout_false_flags.length) continue;
    L.push(`False flags on held-out at the ${label}:`, "");
    for (const x of v.heldout_false_flags) L.push(`- \`${x.id}\` (${x.category}): ${x.lw ? "likely_weakened " : ""}${x.td ? "test_disabled" : ""}`);
    L.push("");
  }
  return L.join("\n") + "\n";
}
