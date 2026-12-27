#!/usr/bin/env node
// Writes the .cfg files of this directory from the configuration `tiny` of machine/model.mjs, runs TLC through spec-guard's
// tlc-check.sh (the rules, a witness, and one broken variant per rule that TLC must reject), and compares TLC's number of distinct
// states with the JavaScript checker's (both without symmetry reduction). The same broken variants go through the JavaScript checker.
//   node machine/tla/gen.mjs            write the .cfg files only
//   node machine/tla/gen.mjs --check    also run both; exit 1 on a difference
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config, FIXES } from "../model.mjs";
import { check } from "../check.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES = { P2Done: ["DropAttestVerdict", "attest-verdict", "P2-done"], P2Gate: ["DropGateVerdict", "gate-verdict", "P2-gate"], P2Finding: ["DropGateFinding", "gate-finding", "P2-finding"], P2Complete: ["DropCloseUnverified", "close-unverified", "P2-complete"] };
const cfg = config("tiny");
// Build.tla knows no other shape: refuse to write constants for one it would silently get wrong
const SHAPE = { tasks: [[]], lane: ["pass", "fail", "crash"], attest: ["fixed", "partial"], resolve: ["waived", "on_base"], propose: true, mergeCrash: false, stragglers: false, drift: false, move: false, remote: false, contract: false, docker: false, pause: false, planAdherence: false, races: false, cap: 0, clash: [], drop: [], fix: Object.keys(FIXES) };
for (const [k, v] of Object.entries(SHAPE)) if (JSON.stringify([].concat(cfg[k] ?? false).sort()) !== JSON.stringify([].concat(v).sort()) && (cfg[k] || (Array.isArray(v) ? v.length : v))) throw new Error(`Build.tla does not describe the configuration tiny any more: ${k} is ${JSON.stringify(cfg[k])}`);

const text = (broken) => `SPECIFICATION Spec\n${Object.keys(RULES).map((r) => `INVARIANT ${r}`).join("\n")}\nCONSTANTS\n  Iters = ${cfg.iters}\n  Extra = ${cfg.extra}\n  MaxLanes = ${cfg.maxLanes}\n${Object.values(RULES).map(([c]) => `  ${c} = ${c === broken ? "TRUE" : "FALSE"}`).join("\n")}\n`;
fs.writeFileSync(path.join(HERE, "Normal.cfg"), text(null));
Object.entries(RULES).forEach(([r, [c]], i) => fs.writeFileSync(path.join(HERE, i ? `Broken.${r}.cfg` : "Broken.cfg"), text(c)));

if (process.argv.includes("--check")) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tla-")), model = path.join(tmp, "model"), out = path.join(tmp, "out");
  fs.mkdirSync(model); fs.mkdirSync(out);
  for (const f of fs.readdirSync(HERE).filter((f) => /\.(tla|cfg|md)$/.test(f))) fs.copyFileSync(path.join(HERE, f), path.join(model, f));
  const ran = spawnSync("sh", [path.join(HERE, "../../../skills/spec-guard/scripts/tlc-check.sh"), "P-2.1", model], { encoding: "utf8", env: { ...process.env, TLC_EVIDENCE_DIR: out }, maxBuffer: 1e8 });
  console.log(`${ran.stdout}${ran.stderr}`.trim());
  const file = path.join(out, "P-2.1.normal.out"), log = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const tlc = Number([...log.matchAll(/([\d,]+) distinct states found/g)].at(-1)?.[1].replaceAll(",", "") ?? NaN);
  if (ran.status) console.log(log.slice(-3000));
  fs.rmSync(tmp, { recursive: true, force: true });
  const js = check("tiny", {}, { symmetry: false });
  console.log(`distinct states: TLC ${tlc}, check.mjs --no-symmetry ${js.states}: ${tlc === js.states ? "equal" : "DIFFERENT"}`);
  let bad = ran.status !== 0 || tlc !== js.states;
  for (const [, drop, prop] of Object.values(RULES)) {
    const v = check("tiny", { drop: [drop] }).verdicts.find((x) => x.id === prop);
    bad ||= v.holds;
    console.log(`check.mjs without ${drop}: ${prop} ${v.holds ? "HOLDS (the check is vacuous)" : `rejected in ${v.example.steps.length} steps`}`);
  }
  process.exitCode = bad ? 1 : 0;
}
