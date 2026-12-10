import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, makeWorkspace, installFakeDocker, write, planText } from "./helpers/realign.mjs";

// reviewRuntimeStatus asks planObligation about every defect; the plan is read and parsed once per gate_status call, not once
// per defect, and each claim's status is what it was.
test("gate_status reads the plan once for any number of plan-obligation findings, with unchanged claims", async () => {
  const root = tmpRoot("rt-plan-obligation-");
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const { ws, repos } = makeWorkspace(root, "workspace", ["alpha"], { stateDir });
  installFakeDocker(root, { model: { services: { "web-alpha": { build: { context: "alpha" } } } } });
  const plan = path.join(ws, ".claude", "specs", "single.plan.md");
  write(plan, planText({ steps: 1, extra: "\n## Pins\n\n- P-1.1 GET / serves the body\n" }));
  const snapshot = createHash("sha256").update(fs.readFileSync(plan)).digest("hex");
  const { tools } = await import("../server/review-tracker.mjs");
  const created = await tools.create_run.run({
    name: "obligations", workspace: ws, base_dir: path.join(ws, ".spec-ralph", "reviews", "single"), artifact_path: plan, snapshot,
    lanes: ["codex"], runtime: {}, runtime_repo: repos.alpha, confirmation_scope: "full", convergence_check: false, review_contract_version: 0,
  });
  const run_id = created.run_id;
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const f = await tools.ledger_add.run({ run_id, severity: "MAJOR", description: `Plan must verify behavior ${i}` });
    await tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "ADOPTED", runtime_obligation: "P-1.1", cycle_fixed: 1 });
    ids.push(f.id);
  }
  await tools.attest.run({ run_id, lane: "codex", attestations: ids.map((finding_id) => ({ finding_id, stance: "FIXED", evidence: "P-1.1 names the response" })) });

  const real = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (p, ...rest) { if (String(p) === plan) reads++; return real.call(this, p, ...rest); };
  let gate;
  try { gate = await tools.gate_status.run({ run_id }); } finally { fs.readFileSync = real; }
  const claims = gate.runtime_claims.filter((c) => ids.includes(c.claim));
  assert.equal(claims.length, 4);
  for (const c of claims) assert.equal(c.build_obligation, "P-1.1");
  assert.ok(reads <= 1, `plan read ${reads} times`);
  await tools.close_run.run({ run_id, reason: "test" });
});
