#!/usr/bin/env node
// Offline replay and export of a run's routing decisions (model-routing plan step 9). Reads an implement-run or a review-run
// tracker.json (never writes, never creates a client):
//   node bin/routing.mjs replay <tracker.json | run-dir> [--policy <file>]
//   node bin/routing.mjs export <tracker.json | run-dir>
// replay recomputes each decision with replayDecision under the stored policy and prints {decisions, agree, differ, differing_ids};
// it exits 1 when a stored `routed`, `ran` or `fallback` reason differs from the recomputed one. With --policy (a JSON object of
// policy fields laid over the stored policy) it prints the counterfactual choices and the count that differ, and exits 0.
// export writes each stored decision, whole, as one JSON line. Both refuse a tracker whose tracker_format differs from the
// server's state format, exactly as the server refuses it.
import fs from "node:fs";
import path from "node:path";
import { ROUTING_POLICY, replayDecision, replayDifferences } from "../server/router.mjs";

const usage = () => {
  console.error("usage: node bin/routing.mjs replay <tracker.json | run-dir> [--policy <file>]\n       node bin/routing.mjs export <tracker.json | run-dir>");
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
if (cmd !== "replay" && cmd !== "export") usage();
let policyFile = null;
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--policy") {
    if (cmd !== "replay" || !rest[i + 1]) usage();
    policyFile = rest[++i];
  } else if (rest[i].startsWith("--")) usage();
  else positional.push(rest[i]);
}
if (positional.length !== 1) usage();

let target = positional[0];
try {
  if (fs.statSync(target).isDirectory()) target = path.join(target, "tracker.json");
} catch (err) {
  fail(`cannot read ${positional[0]}: ${err.code ?? err.message}`);
}
const state = readJson(target, "tracker");
// a tracker another state format wrote is refused before any decision is read, with the same refusal the server gives
// (server/review-tracker.mjs requireTrackerFormat; keep the two in step), never credited, migrated or rewritten
const TRACKER_FORMAT = 1;
{
  const found = state?.tracker_format;
  if (found !== TRACKER_FORMAT) {
    console.error(`tracker ${target} was written by state format ${found === undefined || found === null ? "none" : found} (server ${state?.server_version ?? "unknown"}); this server reads format ${TRACKER_FORMAT} only. The run is incompatible with this version: go back to the plugin version that created this run (${state?.server_version ?? "unknown"}) to continue it, or start a new run.`);
    process.exit(2);
  }
}
const routing = state?.routing;
const decisions = Array.isArray(routing?.decisions) ? routing.decisions : null;
if (!decisions) fail(`${target} holds no routing decisions (no routing.decisions list)`);

if (cmd === "export") {
  for (const d of decisions) emit(`${JSON.stringify(d)}\n`, "export");
  process.exit(0);
}

const ctx = { menu: routing.menu ?? null, ceiling: routing.ceiling ?? null };
let policy = ROUTING_POLICY;
if (policyFile) {
  const given = readJson(policyFile, "policy file");
  if (!given || typeof given !== "object" || Array.isArray(given)) fail(`policy file ${policyFile} must hold a JSON object`);
  policy = { ...ROUTING_POLICY, ...given };
}

const choice = (c) => (c ? { vendor: c.vendor ?? null, model: c.model ?? null, effort: c.effort ?? null, tier: c.tier ?? null } : null);
const differing = [];
const counterfactual = [];
decisions.forEach((d, i) => {
  const id = d?.id ?? `#${i}`;
  const replayed = replayDecision(d, policy, ctx);
  const diff = replayDifferences(d, replayed);
  if (diff.length) differing.push(id);
  if (policyFile) {
    counterfactual.push({
      id,
      point: d?.point ?? null,
      differs: diff.length > 0,
      stored: { routed: choice(d?.routed), ran: choice(d?.ran), fallback: d?.fallback ?? null },
      counterfactual: { routed: choice(replayed.routed), ran: choice(replayed.ran), fallback: replayed.fallback ?? null },
    });
  }
});
const out = { decisions: decisions.length, agree: decisions.length - differing.length, differ: differing.length, differing_ids: differing };
if (policyFile) out.counterfactual = counterfactual;
emit(`${JSON.stringify(out, null, 2)}\n`, "replay");
process.exit(policyFile || !differing.length ? 0 : 1);
