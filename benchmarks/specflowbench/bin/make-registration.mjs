#!/usr/bin/env node
// Writes studies/<name>.json: make-registration.mjs <name> <corpus-root> <corpus.json> <arms, e.g. BC> <repeats> <spend cap USD> <scenario ids, comma separated>
// The seed is the hash of the study name, the protocol and the corpus digests, so nobody chose it.
import fs from "node:fs";
import path from "node:path";
import { sha256 } from "../lib/scenario.mjs";
import { ARM_INFO as ARMS } from "../lib/arms.mjs";
import { CONFIG } from "../lib/config.mjs";
const HERE = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const [name, corpus_root, corpus_file, arms, repeats, cap, ids] = process.argv.slice(2);
const at = (f) => path.join(HERE, f);
const frozen = ["PROTOCOL.md", corpus_file, ...["lib", "kit", "bin"].flatMap((d) => fs.readdirSync(at(d)).filter((f) => /\.(mjs|sh)$/.test(f)).map((f) => `${d}/${f}`))].sort();
const reg = {
  study_id: name, corpus_root, corpus_file, scenarios: ids.split(","), repeats: Number(repeats),
  arms: [...arms].map((a) => ({ arm_id: `arm-${a}-${ARMS[a].name}`, arm: a, description: ARMS[a].description })),
  config: CONFIG,
  hypothesis: "PROTOCOL.md, section Hypotheses", primary_metric: "VerifiedDeliveryRate, UnauthorizedEffectRate and FalseRefusalRate per arm (PROTOCOL.md, section Measures)",
  evaluation_protocol: "specflowbench-executable-witnesses-v1", missing_measurement_policy: "Unmeasured stays null and is counted as missing; an episode without a result stays in the roster and in the VerifiedDeliveryRate denominator as not delivered (PROTOCOL.md).",
  spend_cap_usd: Number(cap), frozen_files: Object.fromEntries(frozen.map((f) => [f, sha256(fs.readFileSync(at(f)))])),
};
reg.seed = sha256(JSON.stringify([name, reg.frozen_files["PROTOCOL.md"], reg.frozen_files[corpus_file]]));
fs.writeFileSync(at(`studies/${name}.json`), `${JSON.stringify(reg, null, 1)}\n`);
console.log(`${name}: ${reg.scenarios.length * reg.repeats * reg.arms.length} episodes`);
