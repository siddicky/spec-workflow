import { createHash } from "node:crypto";
import path from "node:path";
import { setupTestEnv } from "./env.mjs";
import { installFakeDocker, makeRepo, planText, read, write } from "./realign.mjs";

export const PIN = "P-1.1";
export const PLAN_NAME = "body.plan.md";
export const PINS_SECTION = `\n## Pins\n\n- ${PIN} GET / serves the body\n`;
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
export const lineCount = (text) => text.split("\n").length - 1;
export const lineOf = (text, line) => text.split("\n").indexOf(line) + 1;

// `body` is line 3, which `planText` leaves blank.
export function reviewPlan({ body = "GET / answers with the body.", extra = PINS_SECTION } = {}) {
  const lines = planText({ steps: 1, extra }).split("\n");
  lines[2] = body;
  return lines.join("\n");
}

const CLAIM = {
  scope_kind: "requirement",
  scope_ref: "AC-1",
  trigger: "GET /",
  consequence: "the response has no body",
  evidence: "read the plan",
};

export async function setupPlanReviews(prefix) {
  const env = setupTestEnv(prefix);
  const saved = { PATH: process.env.PATH, REVIEW_TRACKER_REX: process.env.REVIEW_TRACKER_REX };
  process.env.REVIEW_TRACKER_REX = "0";
  const docker = installFakeDocker(env.root);
  const { tools } = await import("../../server/review-tracker.mjs");
  const call = async (name, args) => tools[name].run(args);
  let prompts = 0;

  const writePrompt = () => {
    const file = path.join(env.root, "prompts", `${++prompts}.md`);
    write(file, "read the plan and answer\n");
    return file;
  };

  const startReview = async (name, { text = reviewPlan(), plan, repo, lanes = ["codex", "claude"], ...params } = {}) => {
    const dir = repo ?? makeRepo(env.root, name, { stateDir: env.stateDir, files: { "src/server.js": "export const body = null;\n" } });
    const file = plan ?? path.join(dir, ".claude", "specs", PLAN_NAME);
    write(file, text);
    const run = await call("create_run", {
      name, lanes, base_dir: path.join(env.root, "reviews", name), artifact_path: file, snapshot: sha256(text),
      runtime: {}, runtime_repo: dir, confirmation_scope: "full", convergence_check: false, ...params,
    });
    if (run.runtime_skipped) throw new Error(`the review has no deployment: ${run.runtime_skipped.reason}`);
    return { run_id: run.run_id, carried: run.carried, repo: dir, plan: file };
  };

  const addFinding = async (run_id, params = {}) =>
    (await call("ledger_add", { run_id, severity: "MAJOR", description: "the plan names no body", ...CLAIM, ...params })).id;

  const claimCheck = async (run_id, claim, { verdict = "verified", printed = `${claim}: no body` } = {}) => {
    const argv = ["node", "probe.mjs", claim];
    docker.setControl({ exec: [{ when: argv.join(" "), stdout: `${printed}\n` }] });
    const { deployment_id } = await call("start_deployment", { run_id });
    const receipt = await call("run_claim_check", { run_id, deployment_id, claim, verdict, service: "web", argv, expected: printed, observation: printed });
    await call("stop_deployment", { run_id, deployment_id });
    if (receipt.outcome !== verdict) throw new Error(`the claim check is ${receipt.outcome}: ${receipt.reason}`);
    return receipt.evidence_id;
  };

  const adopt = (run_id, finding_id, params) =>
    call("adjudicate", { run_id, finding_id, disposition: "ADOPTED", note: "the plan has to change", cycle_fixed: 1, ...params });
  const adoptOnReceipt = async (run_id, finding_id, params = {}) =>
    adopt(run_id, finding_id, { evidence: await claimCheck(run_id, finding_id), ...params });
  const adoptOnPin = (run_id, finding_id, params = {}) => adopt(run_id, finding_id, { runtime_obligation: PIN, ...params });

  const adoptedFindings = async (run_id, count, adoptOne, params) => {
    const ids = [];
    for (let i = 0; i < count; i++) {
      const id = await addFinding(run_id, params);
      await adoptOne(run_id, id);
      ids.push(id);
    }
    return ids;
  };

  const assignAttest = (run_id, finding_ids, params = {}) =>
    call("assign_task", { run_id, lane: "codex", kind: "attest", finding_ids, ...params });
  const recordAttest = (run_id, task, verdicts, params = {}) => {
    const lines = verdicts.map(([id, stance, evidence]) => `ATTEST ${id}: ${stance}${evidence ? ` — ${evidence}` : ""}`);
    write(task.output_file, `${lines.join("\n")}\n`);
    return call("record_result", { run_id, lane: task.lane, kind: "attest", task_id: task.task_id, exit_code: 0, ...params });
  };

  return {
    env,
    docker,
    tools,
    call,
    writePrompt,
    startReview,
    addFinding,
    claimCheck,
    adoptOnReceipt,
    adoptOnPin,
    assignAttest,
    recordAttest,
    receiptFindings: (run_id, count, params) => adoptedFindings(run_id, count, adoptOnReceipt, params),
    pinnedFindings: (run_id, count, params) => adoptedFindings(run_id, count, adoptOnPin, params),
    recordAttestOutput: async (run_id, verdicts) => recordAttest(run_id, await assignAttest(run_id, verdicts.map(([id]) => id)), verdicts),
    attest: (run_id, finding_id, stance, evidence, { lane = "codex", force, snapshot } = {}) =>
      call("attest", {
        run_id,
        lane,
        ...(force ? { force } : {}),
        attestations: [{ finding_id, stance, ...(evidence === undefined ? {} : { evidence }), ...(snapshot === undefined ? {} : { snapshot }) }],
      }),
    attestationsOf: async (run_id, id) =>
      (await call("get_run", { run_id })).findings.find((f) => f.id === id).attestations.filter((a) => !a.superseded),
    recordRevision: (run_id, plan, text) => {
      write(plan, text);
      return call("gate_status", { run_id, snapshot: sha256(text), artifact_path: plan });
    },
    returnReviews: async (run_id, snapshot, lanes = ["codex", "claude"]) => {
      for (const lane of lanes) {
        const task = await call("assign_task", { run_id, lane, prompt_file: writePrompt() });
        write(task.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: snapshot, findings: [] })}\nVERDICT: SHIP\n`);
        await call("record_result", { run_id, lane, exit_code: 0 });
      }
    },
    editState: async (run_id, edit) => {
      const file = (await call("get_run", { run_id })).tracker_file;
      const state = read(file);
      edit(state);
      write(file, state);
    },
    cleanup: () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      env.cleanup();
    },
  };
}
