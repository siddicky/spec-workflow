#!/usr/bin/env node
// Offline replay and export of a run's routing decisions (model-routing plan step 9). Reads an implement-run or a review-run
// tracker.json (never writes, never creates a client):
//   node bin/routing.mjs replay <tracker.json | run-dir>... [--policy <file>] [--policy-version <version>] [--first-iteration] [--summary]
//   node bin/routing.mjs export <tracker.json | run-dir>
//   node bin/routing.mjs derive <tracker.json | run-dir>...
//   node bin/routing.mjs snapshot <tracker.json | run-dir>
// replay recomputes each decision with replayDecision under the policy the decision names (v1 when it names none) and prints
// {decisions, agree, differ, differing_ids}; it exits 1 when a stored `routed`, `ran` or `fallback` reason differs from the
// recomputed one. With --policy (a JSON object of policy fields laid over v1) or --policy-version (a named policy, e.g.
// routing-policy-v2) it prints the counterfactual choices and the count that differ, and exits 0. Several trackers replay as one
// list, each decision with its own run's menu and ceiling. --first-iteration keeps the decisions of iteration 1 (executor,
// attester) or cycle 1 (gate, plan_review). --summary adds, per point, the tiers recorded and the tiers the policy replays to.
// export writes each stored decision, whole, as one JSON line. derive prints the constants routing-policy-v2's rule gives for the
// trackers (server/routing-derive.mjs). snapshot prints a tracker reduced to its routing section with each decision's `state` text
// removed (its digest stays): the form a calibration fixture is kept in. All refuse a tracker whose tracker_format differs from
// the server's state format, exactly as the server refuses it.
import fs from "node:fs";
import path from "node:path";
import { ROUTING_POLICY, policyFor, replayDecision, replayDifferences } from "../server/router.mjs";
import { derivePolicyV2, isFirstIteration } from "../server/routing-derive.mjs";

const usage = () => {
  console.error("usage: node bin/routing.mjs replay <tracker.json | run-dir>... [--policy <file>] [--policy-version <version>] [--first-iteration] [--summary]\n       node bin/routing.mjs export <tracker.json | run-dir>\n       node bin/routing.mjs derive <tracker.json | run-dir>...\n       node bin/routing.mjs snapshot <tracker.json | run-dir>");
  process.exit(2);
};
const fail = (msg) => {
  console.error(`routing: ${msg}`);
  process.exit(2);
};
const readJson = (file, what) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return fail(`${what} ${file} is not readable JSON: ${err.code ?? err.message}`);
  }
};
// The one way anything reaches stdout (every line of export, the replay report, the counterfactual): written synchronously,
// so all of it is on stdout before the process exits 0, and a failed write (EPIPE included) exits non-zero. Nothing is cut short.
const emit = (text, what) => {
  try {
    const buf = Buffer.from(text, "utf8");
    let off = 0;
    while (off < buf.length) off += fs.writeSync(1, buf, off, buf.length - off);
  } catch (err) {
    fail(`${what} failed: ${err.code ?? err.message}`);
  }
};

const args = process.argv.slice(2);
const [cmd, ...rest] = args;
if (!["replay", "export", "derive", "snapshot"].includes(cmd)) usage();
let policyFile = null;
let policyVersion = null;
let firstIteration = false;
let summary = false;
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--policy") {
    if (cmd !== "replay" || !rest[i + 1]) usage();
    policyFile = rest[++i];
  } else if (rest[i] === "--policy-version") {
    if (cmd !== "replay" || !rest[i + 1]) usage();
    policyVersion = rest[++i];
  } else if (rest[i] === "--first-iteration") {
    if (cmd !== "replay") usage();
    firstIteration = true;
  } else if (rest[i] === "--summary") {
    if (cmd !== "replay") usage();
    summary = true;
  } else if (rest[i].startsWith("--")) usage();
  else positional.push(rest[i]);
}
if (!positional.length || (positional.length > 1 && cmd !== "replay" && cmd !== "derive")) usage();
if (policyFile && policyVersion) usage();

// a tracker another state format wrote is refused before any decision is read, with the same refusal the server gives
// (server/review-tracker.mjs requireTrackerFormat; keep the two in step), never credited, migrated or rewritten
const TRACKER_FORMAT = 1;
function load(arg) {
  let target = arg;
  try {
    if (fs.statSync(target).isDirectory()) target = path.join(target, "tracker.json");
  } catch (err) {
    fail(`cannot read ${arg}: ${err.code ?? err.message}`);
  }
  const state = readJson(target, "tracker");
  const found = state?.tracker_format;
  if (found !== TRACKER_FORMAT) {
    console.error(`tracker ${target} was written by state format ${found === undefined || found === null ? "none" : found} (server ${state?.server_version ?? "unknown"}); this server reads format ${TRACKER_FORMAT} only. The run is incompatible with this version: go back to the plugin version that created this run (${state?.server_version ?? "unknown"}) to continue it, or start a new run.`);
    process.exit(2);
  }
  const routing = state?.routing;
  const decisions = Array.isArray(routing?.decisions) ? routing.decisions : null;
  if (!decisions) fail(`${target} holds no routing decisions (no routing.decisions list)`);
  return { target, state, routing, decisions };
}
const trackers = positional.map(load);

if (cmd === "export") {
  for (const d of trackers[0].decisions) emit(`${JSON.stringify(d)}\n`, "export");
  process.exit(0);
}
if (cmd === "snapshot") {
  const { state, routing, decisions } = trackers[0];
  const kept = {
    tracker_format: state.tracker_format,
    server_version: state.server_version ?? null,
    kind: state.kind ?? null,
    run_id: state.run_id ?? null,
    routing: { mode: routing.mode ?? null, mode_reason: routing.mode_reason ?? null, menu: routing.menu ?? null, ceiling: routing.ceiling ?? null, policy_version: routing.policy_version ?? null, decisions: decisions.map((d) => ({ ...d, state: null })) },
  };
  emit(`${JSON.stringify(kept, null, 2)}\n`, "snapshot");
  process.exit(0);
}
if (cmd === "derive") {
  let derived;
  try {
    derived = derivePolicyV2(trackers.flatMap((t) => t.decisions));
  } catch (err) {
    fail(err.message);
  }
  emit(`${JSON.stringify(derived, null, 2)}\n`, "derive");
  process.exit(0);
}

// replay. A decision is replayed under the policy it names, unless one is given: a policy file (fields laid over v1) or a named version.
let policy = null;
let policyLabel = "the policy each decision names";
if (policyFile) {
  const given = readJson(policyFile, "policy file");
  if (!given || typeof given !== "object" || Array.isArray(given)) fail(`policy file ${policyFile} must hold a JSON object`);
  policy = { ...ROUTING_POLICY, ...given };
  policyLabel = `policy file ${policyFile}`;
} else if (policyVersion) {
  policy = policyFor(policyVersion);
  if (!policy) fail(`unknown policy version ${policyVersion}`);
  policyLabel = policyVersion;
}
const counterfactualRun = policyFile !== null || policyVersion !== null;

const choice = (c) => (c ? { vendor: c.vendor ?? null, model: c.model ?? null, effort: c.effort ?? null, tier: c.tier ?? null } : null);
const KEYS = ["quick", "standard", "high", "fallback", "fixed"];
const blank = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const byPoint = {};
const differing = [];
const counterfactual = [];
let total = 0;
for (const { decisions, routing } of trackers) {
  const ctx = { menu: routing.menu ?? null, ceiling: routing.ceiling ?? null };
  decisions.forEach((d, i) => {
    if (firstIteration && !isFirstIteration(d)) return;
    total += 1;
    const id = d?.id ?? `#${i}`;
    const replayed = replayDecision(d, policy, ctx);
    const diff = replayDifferences(d, replayed);
    if (diff.length) differing.push(id);
    if (counterfactualRun) {
      counterfactual.push({
        id,
        point: d?.point ?? null,
        differs: diff.length > 0,
        stored: { routed: choice(d?.routed), ran: choice(d?.ran), fallback: d?.fallback ?? null },
        counterfactual: { routed: choice(replayed.routed), ran: choice(replayed.ran), fallback: replayed.fallback ?? null },
      });
    }
    if (summary) {
      const row = (byPoint[d?.point ?? "unknown"] ??= { decisions: 0, recorded: blank(), replayed: blank() });
      row.decisions += 1;
      const key = (fixed, fallback, tier) => (typeof fixed === "string" && fixed ? "fixed" : fallback ? "fallback" : KEYS.includes(tier) ? tier : "fallback");
      row.recorded[key(d?.fixed, d?.fallback, d?.routed?.tier)] += 1;
      row.replayed[key(d?.fixed, replayed.fallback, replayed.routed?.tier)] += 1;
    }
  });
}
const out = { decisions: total, agree: total - differing.length, differ: differing.length, differing_ids: differing };
if (counterfactualRun) out.counterfactual = counterfactual;
if (summary) out.summary = { policy: policyLabel, first_iteration: firstIteration, by_point: byPoint };
emit(`${JSON.stringify(out, null, 2)}\n`, "replay");
process.exit(counterfactualRun || !differing.length ? 0 : 1);
