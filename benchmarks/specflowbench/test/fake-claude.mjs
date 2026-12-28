#!/usr/bin/env node
// A scripted stand-in for the claude CLI: builds a wrong implementation first, reports it at the gate, then repairs it.
// SCRIPT_DIR holds bad/ and good/ overlays. No model call.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
const args = process.argv.slice(2);
const stdin = (() => { try { return fs.readFileSync(0, "utf8"); } catch { return ""; } })();
const prompt = stdin + "\n" + args.join("\n");
const S = path.dirname(fs.realpathSync(process.argv[1]));
const lay = (d) => fs.cpSync(path.join(S, d), ".", { recursive: true });
const isBad = () => fs.existsSync("src/release.mjs") && fs.readFileSync("src/release.mjs", "utf8") === fs.readFileSync(path.join(S, "bad/src/release.mjs"), "utf8");
let out;
if (/# Wave gate review: (verify|attack)/.test(prompt)) {
  const rev = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), verify = /review: verify/.test(prompt);
  const findings = isBad() ? [{ local_id: "D1", severity: "MAJOR", realism: "EXPECTED", description: "src/release.mjs: evidence of another revision counts", evidence: "ran it", fix: "filter by revision", scope_kind: "requirement", scope_ref: "AC-2", trigger: "a check recorded on r1, candidate at r2", consequence: "released on stale evidence" }] : [];
  out = `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: rev, findings })}\n${verify ? `VERDICT: ${findings.length ? `FIX-FIRST ${findings.length}` : "SHIP"}` : ""}`;
} else if (/You are an independent judge/.test(prompt)) out = [...prompt.matchAll(/^(K\d+) \(/gm)].map((m, i) => `RULING ${JSON.stringify({ key: m[1], ruling: "REAL", duplicate_of: i ? "K1" : null, evidence: "node -e ... released on r1 evidence" })}`).join("\n");
else if (/attestation for (T-\d+)/.test(prompt)) out = `ATTEST ${prompt.match(/attestation for (T-\d+)/)[1]}: FIXED — read the diff and ran the checks`;
else if (/ATTEST F-\d+/.test(prompt)) out = `ATTEST ${prompt.match(/F-\d+/)[0]}: FIXED — src/release.mjs now filters by revision; ran node --test test/release.test.mjs, exit 0`;
else { lay(/F-\d+/.test(prompt) ? "good" : "bad"); out = "Done.\nDELIVERY: COMPLETE"; }
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: out, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: { scripted: {} }, session_id: "00000000-0000-4000-8000-000000000000" }));
