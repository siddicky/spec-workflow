// The two sequences the proof turned up, on the real tools; the gate must be HELD on every line.
//   node repro.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gate-repro-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, { HOME: path.join(root, "home"), REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: path.join(root, "state"), SPEC_ROUTING: "off" });
const { tools } = await import("../../server/review-tracker.mjs");
let n = 0;
async function start(args) {
  const base = path.join(root, `b${n++}`);
  fs.mkdirSync(base);
  spawnSync("git", ["-C", base, "init", "-q"]);
  const lanes = ["claude", "codex"];
  const { run_id } = await tools.create_run.run({ name: `r${n}`, lanes: lanes.map((lane) => ({ lane, role: "discover" })), base_dir: base, ephemeral: true, confirmation_scope: "full", review_contract_version: 0, snapshot: "s1", ...args });
  const call = (tool, a) => tools[tool].run({ run_id, ...a });
  const review = async () => {
    for (const lane of lanes) {
      const prompt_file = path.join(base, `p${n++}.md`);
      fs.writeFileSync(prompt_file, "review");
      const t = await call("assign_task", { lane, prompt_file });
      fs.writeFileSync(t.output_file, "VERDICT: SHIP\n");
      await call("record_result", { lane, exit_code: 0 });
    }
  };
  const gate = async (label, a = {}) => { const g = await call("gate_status", a); console.log(`  ${label}: ${g.gate}${g.reasons.length ? ` (${g.reasons.join("; ")})` : ""}`); };
  return { call, review, gate };
}
const critical = (lane, extra = {}) => ({ severity: "CRITICAL", description: "d", evidence: "e", lane, ...extra });
const variant = (id) => ({ variant_id: id, mechanism: `m-${id}`, falsifier: { observable: "o", kills_after: 1 }, payload: `payload ${id}` });

console.log("1. cycle_scope=variant: a CRITICAL reported on variant v2 as a duplicate of a finding of v1");
for (const how of ["duplicate_of", "own finding"]) {
  const { call, review, gate } = await start({ cycle_scope: "variant" });
  await call("register_variant", variant("v1"));
  const f = await call("ledger_add", critical("claude"));
  await call("adjudicate", { finding_id: f.id, disposition: "ADJUDICATED-INVALID", note: "n" });
  await call("register_variant", variant("v2"));
  await review();
  await call("ledger_add", critical("codex", how === "duplicate_of" ? { duplicate_of: f.id } : {}));
  await gate(`reported with ${how}, unadjudicated`);
}

console.log("2. a CRITICAL fixed in cycle 2 and attested on s2, while the gated revision is s3");
for (const cycle_fixed of [2, 1]) {
  const { call, review, gate } = await start({});
  await review();
  const f = await call("ledger_add", critical("claude"));
  await call("next_cycle", { snapshot: "s2" });
  await call("adjudicate", { finding_id: f.id, disposition: "ADOPTED", evidence: "e", cycle_fixed });
  await call("attest", { lane: "codex", attestations: [{ finding_id: f.id, stance: "FIXED", evidence: "e", snapshot: "s2" }] });
  await review();
  await gate(`recorded with cycle_fixed=${cycle_fixed}`, { snapshot: "s3" });
}
