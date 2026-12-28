import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { cmdProblem, creditProblem, evidenceDigest, reproClaim } from "./repro-evidence.mjs";
import { isTestPath } from "./test-paths.mjs";

export function resolveReproContainer({ rules2, workspace, handoff, services, checks, requested }) {
  if (requested !== undefined && (!rules2 || workspace || !handoff || !services.includes(requested)))
    throw new Error("repro_service must be a listed service of an approved single-repo reproduction build");
  if (!rules2 || workspace || !handoff)
    return { on: false, service: null, reason: !rules2 ? "legacy rules" : workspace ? "workspace build" : "handoff disabled" };
  const checked = [...new Set(Object.values(checks ?? {}).map((c) => c.service))];
  const service = requested ?? (services.length === 1 ? services[0] : checked.length === 1 && services.includes(checked[0]) ? checked[0] : null);
  return { on: true, service, reason: service ? null : "no reproduction service: pass repro_service at create_impl_run" };
}

export function expectFor(s, task, rep, target, phase, attempt, pass = true) {
  return {
    claim: reproClaim(task, rep.id), oracle_path: rep.file, oracle_sha256: rep.content_sha256, heads: target.heads,
    phase, attempt, pass, environment_sha256: s.environment?.repo ?? null,
  };
}

export function creditFor(s, rep, expect, store) {
  const record = rep.runs?.findLast((run) => run.phase === expect.phase && isDeepStrictEqual(run.attempt, expect.attempt));
  return creditProblem({ record, expect, receiptBytes: record ? store.evidenceBytes(s.run_id, record.evidence_id) : null });
}

export function overlayFor(reproductions) {
  const entries = [];
  const mismatched = [];
  for (const repro of reproductions) {
    let bytes;
    try { bytes = fs.readFileSync(repro.content_file); } catch {}
    if (!bytes || evidenceDigest(bytes) !== repro.content_sha256) mismatched.push(repro.id);
    else entries.push({ path: repro.file, bytes });
  }
  return { overlay: entries, mismatched };
}

export async function runSet({ s, task, target, reps, phase, attempt, outDir, store, git, deploy, environmentHash }) {
  const results = [];
  if (!reps.length) return results;
  const monotonicGate = s.monotonic_gate === true;
  const repo = target.repos[0];
  const clean = repo && target.heads && git(repo.dir, ["rev-parse", "HEAD"], { allowFail: true }) === repo.head
    && git(repo.dir, ["status", "--porcelain", "--untracked-files=normal"], { allowFail: true }) === "";
  for (const rep of reps) {
    const input = {
      task, id: rep.id, phase, attempt, cmd: rep.cmd, service: s.repro_container.service,
      oracle: { path: rep.file, sha256: rep.content_sha256 }, requested_heads: target.heads,
      environment_sha256: environmentHash, timeout_sec: s.check_timeout_sec, ...(monotonicGate ? { monotonic_gate: true } : {}),
    };
    const kind = (unresolved_kind) => (monotonicGate ? { unresolved_kind } : {});
    const { overlay, mismatched } = overlayFor([rep]);
    const infraProblem = !clean ? "worktree not clean at the requested head"
      : !input.service ? s.repro_container.reason
      : mismatched.length > 0 ? "stored bytes do not match content_sha256"
      : null;
    const commandProblem = infraProblem ? null : cmdProblem(rep.cmd, rep.file, {
      isTest: (file) => isTestPath(file, s.test_paths ?? []),
      exists: (file) => fs.existsSync(path.resolve(repo.dir, file)),
    });
    let proof;
    let log;
    if (infraProblem) proof = store.blockedRepro(s.run_id, { ...input, reason: infraProblem, ...kind("infra") });
    else if (commandProblem) proof = store.blockedRepro(s.run_id, { ...input, reason: commandProblem, ...kind("command_shape") });
    else {
      let deployment;
      try {
        deployment = await deploy(s, target, { overlay });
        if (deployment.status !== "ready" || deployment.environment_sha256 !== environmentHash
          || !isDeepStrictEqual(deployment.source?.heads, target.heads)) throw new Error("deployment does not match the requested head and approved environment");
        log = path.join(outDir, `repro-container-${rep.id}-${randomUUID()}.log`);
        proof = await store.runRepro(s.run_id, { ...input, deployment_id: deployment.deployment_id, log_file: log, source: overlay[0].bytes.toString("utf8") }, s.claim_check_ceiling_sec);
      } catch {
        proof = store.blockedRepro(s.run_id, { ...input, reason: "approved environment deployment or reproduction execution failed", ...kind("infra") });
      } finally {
        if (deployment) await store.stop(s.run_id, deployment.deployment_id);
      }
    }
    const { receipt, receipt_sha256 } = proof;
    results.push({
      id: rep.id, evidence_id: receipt.evidence_id, receipt_sha256, oracle_sha256: receipt.repro.oracle_sha256,
      heads: receipt.source?.heads, attempt, phase, class: receipt.repro.class, reason: receipt.reason,
      ...(monotonicGate && receipt.repro.unresolved_kind ? { unresolved_kind: receipt.repro.unresolved_kind } : {}),
      ...(log && fs.existsSync(log) ? { log_file: log } : {}),
    });
  }
  return results;
}

export function openRisks(s) {
  return [
    ...s.tasks.flatMap((task) => (task.repros ?? []).filter((rep) => rep.status === "unresolved" && !rep.converged_note_id).map((rep) => ({
      kind: "unresolved", task: task.id, id: rep.id, reason: rep.unresolved_reason,
      evidence_id: rep.runs?.at(-1)?.evidence_id, ...(rep.cites ? { citation: rep.cites } : {}),
    }))),
    ...s.tasks.flatMap((task) => (task.repro_notes ?? []).map((note) => ({
      kind: "not_kept", task: task.id, id: note.id, lane: note.from_lane, note: note.why,
      ...((note.cites ?? note.citation) ? { citation: note.cites ?? note.citation } : {}),
      ...(note.cites_stakes === true ? { cites_stakes: true } : {}),
    }))),
    ...s.lanes.flatMap((lane) => (lane.history ?? []).flatMap((entry) => (entry.repros?.notes ?? []).map((note) => ({
      kind: "not_kept", task: lane.task_id, lane: lane.id, attestation: entry.snapshot,
      note: typeof note === "string" ? note : note.note, ...((note.cites ?? note.citation) ? { citation: note.cites ?? note.citation } : {}),
    })))),
  ];
}
