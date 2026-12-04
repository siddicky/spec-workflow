#!/usr/bin/env node
// Offline replay and export of a run's routing decisions (model-routing plan step 9). Reads an implement-run or a review-run
// tracker.json (never writes, never creates a client):
//   node bin/routing.mjs replay <tracker.json | run-dir> [--policy <file>]
//   node bin/routing.mjs export <tracker.json | run-dir>
// replay recomputes each decision with replayDecision under the stored policy and prints {decisions, agree, differ, differing_ids};
// it exits 1 when a stored `routed`, `ran` or `fallback` reason differs from the recomputed one. With --policy (a JSON object of
// policy fields laid over the stored policy) it prints the counterfactual choices and the count that differ, and exits 0.
// export writes each stored decision, whole, as one JSON line.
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
const routing = state?.routing;
const decisions = Array.isArray(routing?.decisions) ? routing.decisions : null;
if (!decisions) fail(`${target} holds no routing decisions (no routing.decisions list)`);

if (cmd === "export") {
  for (const d of decisions) process.stdout.write(`${JSON.stringify(d)}\n`);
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
console.log(JSON.stringify(out, null, 2));
process.exit(policyFile || !differing.length ? 0 : 1);
