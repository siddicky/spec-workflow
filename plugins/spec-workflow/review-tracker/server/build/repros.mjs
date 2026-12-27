// Reproductions: storing, verifying, crediting them on a lane and at the merge.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import * as RE from "../repro-container.mjs";
import path from "node:path";
import crypto from "node:crypto";
import { globToRe, isTestPath } from "../test-paths.mjs";
import { create, fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  REPRO_MAX, REPRO_MAX_BYTES, normaliseReproPath, parseCite, parseRepros, reproCiteProblem, reproCmdProblem,
  reproContract, reproFactLines, reproRealism, sha256, withRepo,
} from "./base.mjs";

export function installRepros(C) {
  const { H } = C;
  // ---------- reproductions (the finding-to-test handoff): the parts that need run state ----------
  // A run created before repro_handoff existed has none: it counts as on.
  const reproOn = (s) => s.repro_handoff !== false;
  const reproEnvironment = (s) => Orb.environmentHash(s.environment, C.multi(s));
  const runRepros = (s, task, target, reps, phase, attempt, outDir) => RE.runSet({
    s, task: task.id, target, reps, phase, attempt, outDir, store: H.runtimeStore, git: C.git, deploy: C.startDeployment,
    environmentHash: reproEnvironment(s),
  });
  const reproCredit = (s, task, rep, target, phase, attempt, pass = true) =>
    RE.creditFor(s, rep, RE.expectFor(s, task.id, rep, target, phase, attempt, pass), H.runtimeStore);
  const fixAttempt = (lane, iter) => ({ lane: lane.id, iter, attempt_id: lane.attempt_id });
  const verifiedRepros = (task) => (task.repros ?? []).filter((rep) => rep.status === "verified");
  const appendReproRun = (rep, run) => { (rep.runs ??= []).push(run); };
  const isConvergeableUnconfirmed = (rep) => rep.status === "rejected" ||
    (rep.status === "unresolved" && ["command_shape", "test_shape"].includes(rep.unresolved_kind) && !rep.cites_stakes && parseCite(rep.cites).id !== "STAKES");
  const priorVerifiedPass = (s, lane, task, fresh) => {
    try {
      const target = C.implRuntimeTarget(s, lane.id);
      const headIter = lane.history.findLast((entry) => entry.head_sha === lane.last_head_sha && Number.isInteger(entry.iter))?.iter;
      return verifiedRepros(task).filter((rep) => !fresh.has(rep)).every((rep) => !reproCredit(s, task, rep, target, "fix", fixAttempt(lane, headIter)));
    } catch { return false; }
  };
  const carriedConvergeable = (task, fresh) =>
    (task.repros ?? []).filter((rep) => !fresh.has(rep) && !["verified", "rejected", "retired"].includes(rep.status))
      .every((rep) => rep.status === "unresolved" && isConvergeableUnconfirmed(rep));
  const runtimeClaimsReady = (s, lane, task) => {
    if (!s.runtime) return true;
    try {
      const claims = C.needsReceipt(s, C.withoutFinalManual(s, C.recordedRowClaims(s, lane, task)));
      return !claims.length || !C.runtimeReceiptSet(s, C.implRuntimeTarget(s, lane.id), claims).missing.length;
    } catch { return false; }
  };
  // Citations: only a run created with them. The contract a block is held against, or null when this task has none
  // (no AC of its own): then every block is kept.
  const reproCiteOn = (s) => reproOn(s) && s.repro_cite === true;
  const citeContract = (s, task) => {
    if (!reproCiteOn(s)) return null;
    const c = reproContract(s, task);
    return c.some((x) => x.kind !== "stakes") ? c : null;
  };

  // record_lane_attest: the attester's REPRO blocks, validated one by one and stored on the TASK (a lane that is returned
  // takes them with the task into the next lane). A block that cannot be kept becomes a note; this never refuses a verdict.
  // No git call and no file unless the output holds a block.
  // `notesOnly` (a FIXED verdict): nothing becomes a check; with citations on, or on a plan_adherence run, notes are still filed.
  function storeRepros(s, lane, task, text, { notesOnly = false } = {}) {
    const { blocks, notes } = parseRepros(text);
    const stored = [];
    const filed = [];
    const monotonic = s.monotonic_gate === true;
    const blocked = [];
    const withBlocked = (out) => (monotonic ? { ...out, blocked_convergence: blocked } : out);
    if (!blocks.length) return withBlocked({ stored, notes, filed, malformed: [] });
    const contract = citeContract(s, task);
    const planAdherence = s.plan_adherence === true;
    if (notesOnly && !contract && !(planAdherence && blocks.some((b) => reproRealism(b).rating === "EDGE"))) return withBlocked({ stored, notes: ["the verdict is FIXED: the reproductions were ignored"], filed, malformed: [] });
    // With citations on, a task with no contract of its own still holds a STAKES citation against the plan's Stakes lines
    // (D1), and every block is rated: an EDGE one that would be kept is filed as a note unless it cites STAKES (D3). On a plan_adherence run
    // every EDGE block is filed, whatever it cites and with citations off, and a FIXED verdict on a task without a contract files its EDGE blocks only.
    const citeOn = reproCiteOn(s);
    const stakesContract = citeOn && !contract ? reproContract(s, task).filter((x) => x.kind === "stakes") : null;
    const citesStakes = (b) => parseCite(b.cites).id === "STAKES";
    const edgeWhy = (r) => `rated EDGE by the attester (trigger: ${r.trigger ?? "not given"}; signal: ${r.signal ?? "not given"})`;
    const isEdge = (b) => reproRealism(b).rating === "EDGE" && (planAdherence || (citeOn && !citesStakes(b)));
    const edgeRealism = (b) => {
      const r = reproRealism(b);
      return { rating: "EDGE", trigger: r.trigger, signal: r.signal };
    };
    const filedBlocks = new Set();
    const sha = lane.attest.snapshot;
    // A block that is not a check of this task: kept on the task as a note, with its test when it has one.
    const file = (b, why, realism = null, extra = {}) => {
      task.repro_notes ??= [];
      const id = `N-${1 + Math.max(0, ...task.repro_notes.map((n) => Number(String(n.id).slice(2)) || 0))}`;
      let contentFile = null;
      if (b.content !== null && Buffer.byteLength(b.content) <= REPRO_MAX_BYTES) {
        contentFile = C.od(s, "repros", task.id, `${id}.src`);
        try {
          fs.mkdirSync(path.dirname(contentFile), { recursive: true });
          fs.writeFileSync(contentFile, b.content);
        } catch (err) {
          contentFile = null;
          if (monotonic && !notesOnly) blocked.push({ attester_id: b.attester_id, why: `its content could not be saved (${err.code ?? err.message})` });
        }
      }
      const entry = {
        id, attester_id: b.attester_id, from_lane: lane.id, from_iter: lane.attest.iteration ?? lane.iterations, reviewed_sha: sha, by: lane.attest.lane,
        behaviour: b.behaviour.slice(0, 300) || "(not stated)", why, ...(realism ? { realism } : {}), ...(b.cites ? { cites: b.cites.slice(0, 300) } : {}), ...extra,
        ...(b.file ? { file: b.file.slice(0, 300) } : {}), ...(contentFile ? { content_file: contentFile } : {}), filed_at: H.nowIso(),
      };
      task.repro_notes.push(entry);
      filed.push(entry);
      filedBlocks.add(b);
      H.pushEvent(s, `repro note ${task.id}/${id} filed from ${lane.id} (${lane.attest.lane}): ${entry.behaviour.slice(0, 100)}`);
    };
    let ignored = 0;
    const repo = C.repoPath(s, C.laneRepo(s, lane));
    const globs = C.laneTestPaths(s, lane);
    const protectedRes = C.laneProtected(s, lane).map((g) => globToRe(g));
    if (!notesOnly) task.repros ??= [];
    const used = new Set((task.repros ?? []).map((r) => r.id));
    const files = new Set((task.repros ?? []).filter((r) => !["rejected", "unresolved", "retired", "superseded"].includes(r.status)).map((r) => r.file));
    let over = 0;
    // blocks that did not parse well-formed, even those filed as notes for their citation: any one blocks a notes-only close
    const malformed = [];
    const storedBlocks = new Set();
    for (const b of blocks) {
      if (b.problem && !notesOnly) malformed.push(b.attester_id);
      const drop = (why) => notes.push(`${b.attester_id} not kept: ${why}`);
      if (notesOnly && !contract && !isEdge(b)) { ignored++; continue; }
      const citeProblem = contract ? reproCiteProblem(b.cites, contract) : stakesContract && citesStakes(b) ? reproCiteProblem(b.cites, stakesContract) : null;
      if (citeProblem) {
        if (filed.length >= REPRO_MAX) { over++; continue; }
        file(b, citeProblem, planAdherence && reproRealism(b).rating === "EDGE" ? edgeRealism(b) : null);
        continue;
      }
      // an EDGE block rated with a FIXED verdict is still filed for the operator (a malformed one is ignored with the rest)
      const fileEdge = () => {
        if (filed.length >= REPRO_MAX) { over++; return; }
        const stakes = citesStakes(b) ? { cites_stakes: true, stakes_quote: parseCite(b.cites).quote } : {};
        file(b, edgeWhy(reproRealism(b)), edgeRealism(b), stakes);
      };
      if (notesOnly) { if (isEdge(b) && !b.problem) fileEdge(); else ignored++; continue; }
      if (b.problem) { drop(b.problem); continue; }
      const p = normaliseReproPath(b.file);
      if (p.problem) { drop(p.problem); continue; }
      if (files.has(p.file)) { drop(`${p.file} is already a reproduction of ${task.id}`); continue; }
      if (!isTestPath(p.file, globs)) { drop(`${p.file} does not match this run's test paths (the usual test directories and file-name patterns, and the plan's Test paths)`); continue; }
      if (protectedRes.some((re) => re.test(p.file))) { drop(`${p.file} is under a protected path of this run`); continue; }
      if (Buffer.byteLength(b.content) > REPRO_MAX_BYTES) { drop(`its file is over ${REPRO_MAX_BYTES / 1024} KB`); continue; }
      const cmdProblem = reproCmdProblem(b.cmd, p.file);
      if (cmdProblem) { drop(cmdProblem); continue; }
      if (stored.length >= REPRO_MAX && !isEdge(b)) { over++; continue; }
      // `git cat-file -e` prints nothing: "" is a hit, null a miss
      if (C.git(repo, ["cat-file", "-e", `${sha}:${p.file}`], { allowFail: true }) !== null) { drop(`${p.file} already exists at the reviewed commit ${sha.slice(0, 10)}: a reproduction must be a new file`); continue; }
      // a block that would be kept, rated EDGE (and not citing STAKES unless plan_adherence): a note, not a check (D3)
      if (isEdge(b)) { fileEdge(); continue; }
      const id = used.has(b.attester_id) ? `R-${1 + Math.max(0, ...[...used].map((x) => Number(x.slice(2)) || 0))}` : b.attester_id;
      const contentFile = C.od(s, "repros", task.id, s.repro_container?.on ? `${id}-${crypto.randomUUID()}.src` : `${id}.src`);
      try {
        fs.mkdirSync(path.dirname(contentFile), { recursive: true });
        fs.writeFileSync(contentFile, b.content);
      } catch (err) {
        drop(`its content could not be saved (${err.code ?? err.message})`);
        if (monotonic) blocked.push({ attester_id: b.attester_id, why: `its content could not be saved (${err.code ?? err.message})` });
        continue;
      }
      used.add(id);
      files.add(p.file);
      const entry = {
        id,
        ...(id !== b.attester_id ? { attester_id: b.attester_id } : {}),
        from_lane: lane.id,
        from_iter: lane.attest.iteration ?? lane.iterations,
        reviewed_sha: sha,
        by: lane.attest.lane,
        behaviour: b.behaviour.slice(0, 300) || "(not stated)",
        file: p.file,
        cmd: b.cmd.trim(),
        content_sha256: sha256(b.content),
        content_file: contentFile,
        status: create("repro", "stored", { block: b }),
        ...(monotonic && citesStakes(b) ? { cites: b.cites.slice(0, 300), cites_stakes: true } : contract && b.cites ? { cites: b.cites.slice(0, 300) } : {}),
        ...(C.multi(s) ? { repo: C.laneRepo(s, lane) } : {}),
        proposed_at: H.nowIso(),
      };
      task.repros.push(entry);
      stored.push(entry);
      storedBlocks.add(b);
      H.pushEvent(s, `repro ${task.id}/${id} stored from ${lane.id} (${lane.attest.lane}): ${entry.behaviour.slice(0, 100)}`);
    }
    if (over) notes.push(`${over} more reproduction(s) ignored: at most ${REPRO_MAX} are kept per attestation`);
    if (ignored) notes.push(contract ? "the verdict is FIXED: the reproductions that cite a pin, a criterion or the Stakes were ignored" : "the verdict is FIXED: the reproductions were ignored");
    if (monotonic && !notesOnly)
      for (const b of blocks) if (citesStakes(b) && !storedBlocks.has(b) && !(isEdge(b) && filedBlocks.has(b))) blocked.push({ attester_id: b.attester_id, why: "it cites STAKES and was not stored as a reproduction" });
    return withBlocked({ stored, notes, filed, malformed });
  }

  // assign_lane_iteration: the reproductions of the task, as lane-iter reads them (--repros-file). Proposed ones are verified
  // there, verified ones put back and run, rejected ones shown in prose. A workspace run's command carries its repo like a plan check.
  function writeReprosFile(s, task, lane, outDir) {
    if (!reproOn(s)) return null;
    const reps = (task.repros ?? []).filter((r) => ["verified", "rejected"].includes(r.status) || (!s.repro_container?.on && r.status === "proposed"));
    if (!reps.length) return null;
    const lr = C.laneRepo(s, lane);
    const rows = reps.map((r) => ({
      id: r.id, file: r.file, cmd: withRepo(C.multi(s) ? (r.repo ?? lr) : null, r.cmd), behaviour: r.behaviour, status: r.status,
      reviewed_sha: r.reviewed_sha, from_lane: r.from_lane, content_file: r.content_file, content_sha256: r.content_sha256,
      last_run: r.last_run ?? null, reject_reason: r.reject_reason ?? null,
    }));
    const file = path.join(outDir, "repros.json");
    // judge "container": the tracker reruns verified reproductions in the approved service (runRepros), so lane-iter never
    // runs them on the host, whose runtime may not be the recipe's (a host PHP 7.4 for a PHPUnit that needs 8.4)
    fs.writeFileSync(file, JSON.stringify({ judge: s.repro_container?.on ? "container" : "host", repros: rows }, null, 2) + "\n");
    const ids = (st) => reps.filter((r) => r.status === st).map((r) => r.id);
    return { file, to_verify: ids("proposed"), carried: ids("verified"), not_kept: ids("rejected") };
  }

  // record_lane_iteration: what lane-iter did with the reproductions (result.json `repros` and the `repro` check rows) goes onto
  // the task's repros: verified or rejected, how each check ended, and an edit or deletion of a verified file, which is held
  // for the attester until an attestation answers it (attestFlags). Returns {history, answer} or null when there is nothing to say.
  function applyReproResults(s, lane, task, r) {
    if (!reproOn(s) || !Array.isArray(r.repros) || !r.repros.length) return null;
    const out = { verified: [], rejected: [], restored: [], passed: [], failed: [], blocked: [], edited: [], deleted: [] };
    for (const x of r.repros) {
      const rep = (task.repros ?? []).find((q) => q.id === x.id);
      // a rejected, retired or superseded reproduction keeps that status: the run's result mentions it, the operator's decision stands
      if (!rep || ["rejected", "retired", "superseded"].includes(rep.status)) continue;
      const tag = `${task.id}/${rep.id}`;
      // only a proposed reproduction is handed to the runner to verify: an outcome for any other is not its to give
      const unasked = ["verified", "rejected"].includes(x.outcome) && rep.status !== "proposed" && !s.repro_container?.on;
      if (unasked) H.pushEvent(s, `repro ${tag}: ${lane.id} iteration ${r.iter} reports it ${x.outcome}, but it is ${rep.status} and was not handed to the runner to verify: ignored`);
      if (!unasked && x.outcome === "rejected" && !s.repro_container?.on) {
        fire("repro", rep, "rejected_on_host", { lane, r, outcome: x.outcome });
        rep.reject_reason = x.reason ?? "rejected";
        rep.rejected_at = H.nowIso();
        out.rejected.push({ id: rep.id, reason: rep.reject_reason });
        H.pushEvent(s, `repro ${tag} rejected: ${rep.reject_reason}`);
        continue;
      }
      if (!unasked && x.outcome === "verified" && !s.repro_container?.on) {
        fire("repro", rep, "verified_on_host", { lane, r, outcome: x.outcome });
        rep.verified_on = { sha: x.base_sha, lane: lane.id, iter: r.iter, same_commit: x.same_commit === true, exit: x.exit ?? null, at: H.nowIso() };
        out.verified.push(rep.id);
        H.pushEvent(s, `repro ${tag} verified: it fails on ${String(x.base_sha).slice(0, 10)}${x.same_commit === true ? "" : ` (the lane's own base; the reviewer examined ${String(rep.reviewed_sha).slice(0, 10)})`}`);
      }
      if (rep.status !== "verified") continue;
      if (x.restored) out.restored.push(rep.id);
      const row = (r.checks ?? []).find((c) => c.repro === rep.id);
      if (row?.blocked && !s.repro_container?.on) {
        // it could not start on this machine: no test ran, so it neither passed nor failed (a passing credit stays withdrawn)
        rep.last_run = { lane: lane.id, iter: r.iter, head_sha: r.head_sha, passed: null, blocked: row.blocked };
        rep.passed = null;
        out.blocked.push(rep.id);
      } else if (row && !s.repro_container?.on) {
        const ok = C.checkOk(row);
        rep.last_run = { lane: lane.id, iter: r.iter, head_sha: r.head_sha, passed: ok };
        if (ok) {
          rep.passed = { lane: lane.id, iter: r.iter, head_sha: r.head_sha };
          rep.ever_passed = { lane: lane.id, iter: r.iter };
          out.passed.push(rep.id);
        } else {
          rep.passed = null;
          out.failed.push(rep.id);
        }
      }
      if (x.deleted || x.changed) {
        const kind = x.deleted ? "repro_deleted" : "repro_edited";
        (rep.edits ??= []).push({ lane: lane.id, iter: r.iter, kind, key: `${lane.id}:${r.iter}:${kind}`, answered: false });
        (x.deleted ? out.deleted : out.edited).push(rep.id);
        H.pushEvent(s, `repro ${tag} ${x.deleted ? "deleted" : "edited"} in ${lane.id} iteration ${r.iter} after it was verified: the next attester is asked`);
      }
    }
    const history = Object.fromEntries(Object.entries(out).filter(([, v]) => v.length));
    return Object.keys(history).length ? { history, answer: history } : null;
  }

  // The FLAG rows of the reproductions a lane's task holds: an edit or a deletion no attestation has answered yet.
  const reproEditFlags = (task) =>
    (task?.repros ?? []).filter((rep) => !["retired", "superseded"].includes(rep.status)).flatMap((rep) =>
      (rep.edits ?? []).filter((e) => !e.answered).map((e) => ({
        kind: e.kind, file: rep.file, why: `reproduction ${rep.id} was ${e.kind === "repro_deleted" ? "deleted" : "edited"} in iteration ${e.iter}`,
        repro: rep.id, iter: e.iter, key: e.key, content_file: rep.content_file,
      })));

  // What the attester is told about the reproductions of its task (verified ones with how they stand at this head, rejected ones).
  const reproFacts = reproFactLines;

  // assign_wave_merge: the reproductions that passed on a lane that merges now or merged before are merge checks of this wave
  // (and so regression checks of every later one). A lane that did not merge adds none; a command the plan already lists adds none.
  const TEST_KINDS = new Set(["behavioral_test", "regression_check"]);
  const reproMergeRows = (s, mergingIds, existing) => {
    const rows = [];
    for (const t of s.tasks) {
      if (t.status !== "done") continue;
      for (const rep of t.repros ?? []) {
        if (rep.status !== "verified" || !rep.passed) continue;
        const lane = s.lanes.find((l) => l.id === rep.passed.lane);
        if (!lane || !(mergingIds.has(lane.id) || lane.merged === true || lane.status === "superseded")) continue;
        const cmd = withRepo(C.multi(s) ? (rep.repo ?? C.laneRepo(s, lane)) : null, rep.cmd);
        const have = [...existing, ...rows].filter((m) => m.cmd === cmd);
        if (have.length) {
          // the command is already a merge check: every row that runs it decides the reproduction too, so each becomes strict
          // (a run that executed no test fails it) and names the reproduction; its `ac` and its other fields stay as they are
          for (const h of have) {
            h.require_ran = true;
            if (!TEST_KINDS.has(h.check_kind)) h.check_kind = "behavioral_test";
            if (!(h.repros ??= []).some((x) => x.id === `${t.id}/${rep.id}`)) h.repros.push({ id: `${t.id}/${rep.id}`, lane: lane.id });
          }
          continue;
        }
        // a behavioral test: the row passes only when the command exits 0 and the check runner read a count of at least
        // one test that ran from its output (check-delta's checkResult)
        // container_only: a run that judges reproductions in the container never runs this row on the host (wave-merge reports
        // it unrun); its merge receipt from the approved service alone decides it (reproMergeResults)
        rows.push({ ac: null, cmd, repro: `${t.id}/${rep.id}`, lane: lane.id, repros: [{ id: `${t.id}/${rep.id}`, lane: lane.id }], check_kind: "behavioral_test", require_ran: true,
          ...(s.repro_container?.on ? { container_only: true } : {}) });
      }
    }
    return rows;
  };
  // assign_wave_merge: one entry per reproduction a merge row names ({task, id, lane, carried}); carried: its lane merged in
  // an earlier wave or was superseded, so its reproduction is on every merged head from now on
  const reproRowsOf = (s, rows) => {
    const out = [];
    for (const row of rows) {
      for (const x of row.repros ?? []) {
        const [task, id] = x.id.split("/");
        if (out.some((o) => o.task === task && o.id === id)) continue;
        const lane = s.lanes.find((l) => l.id === x.lane);
        out.push({ task, id, lane: x.lane, carried: Boolean(lane && (lane.merged === true || lane.status === "superseded")) });
      }
    }
    return out;
  };
  // record_wave_merge: the reproductions the merge must answer for, from run state only (no git ref is read): a carried one
  // always; one of a lane assigned in this wave unless the result lists the lane's branch under conflicts or errors (a lane
  // simply missing from merged/already is still required). -> a failing merge check for each required one the result has no
  // row for, and, in a build that runs reproductions in the container, for each that has a row but no merge-phase receipt.
  const requiredReproRows = (s, wave, r) => {
    const unlandedBranches = new Set([...(r.conflicts ?? []), ...(r.errors ?? [])].map((x) => x.branch));
    // record_wave_merge refuses an assignment without the snapshot (assignedReproRows), so a missing one never reads as none
    return assignedReproRows(wave).filter((x) => x.carried || !unlandedBranches.has(s.lanes.find((l) => l.id === x.lane)?.branch));
  };
  // the reproductions stored at assign_wave_merge; an assignment made before repro_rows existed has no snapshot, and treating
  // that as "no reproductions required" would credit a merge without the evidence it claims
  const assignedReproRows = (wave) => {
    const rows = wave.merge_assigned?.repro_rows;
    if (!Array.isArray(rows))
      refuse("merge.assignment_without_repros", `wave ${wave.n} merge was assigned without a repro_rows snapshot (by a tracker from before it was kept), so the reproductions it must answer for are unknown: run assign_wave_merge again, launch its command, then record_wave_merge`);
    return rows;
  };
  const missingReproChecks = (s, wave, r, resultIds) => {
    const assigned = wave.merge_assigned;
    const required = requiredReproRows(s, wave, r);
    const out = [];
    for (const x of required) {
      const key = `${x.task}/${x.id}`;
      const task = s.tasks.find((t) => t.id === x.task);
      const rep = (task?.repros ?? []).find((q) => q.id === x.id);
      const hasRow = resultIds.has(key);
      const noReceipt = hasRow && s.repro_container?.on && rep?.status === "verified"
        && !(rep.runs ?? []).some((run) => run.phase === "merge" && run.attempt?.attempt_id === assigned.attempt_id);
      if (hasRow && !noReceipt) continue;
      const lane = s.lanes.find((l) => l.id === x.lane);
      const cmd = rep ? withRepo(C.multi(s) ? (rep.repo ?? (lane && C.laneRepo(s, lane))) : null, rep.cmd) : key;
      out.push({ ac: null, cmd, repro: key, lane: x.lane, repros: [{ id: key, lane: x.lane }], check_kind: "behavioral_test", require_ran: true,
        exit: 1, acceptance_valid: false, acceptance_reason: `assigned reproduction ${key} has no merge result` });
      if (rep) {
        rep.merge = { wave: wave.n, passed: false, at: H.nowIso() };
        H.pushEvent(s, `repro ${key} FAILED on the merged head (wave ${wave.n}): assigned, but the merge has no result for it`);
      }
    }
    return out;
  };
  // record_wave_merge: a reproduction row whose lane did not land in this merge (it conflicted or failed to merge: its file is
  // not on the merged head) is not a result, and how each of the others ended goes on the reproduction.
  const namedRepros = (row) => row.repros ?? (row.repro ? [{ id: row.repro, lane: row.lane }] : []);
  // requiredLanes: lanes whose reproductions the merge must answer for (requiredReproRows); a row of one counts even when the
  // result leaves out the lane's landing entry, so a present row is judged on its own exit rather than dropped as missing
  const reproMergeResults = (s, wave, rows, proof = null, requiredLanes = new Set()) => {
    const landed = (laneId) => {
      const l = s.lanes.find((x) => x.id === laneId);
      return requiredLanes.has(laneId) || Boolean(l && (l.merged === true || l.status === "superseded"));
    };
    // a row names its reproductions in `repros` ({id, lane}); a plain reproduction row from an older manifest names one in `repro`
    const named = namedRepros;
    const kept = (rows ?? []).filter((c) => !c.repro || named(c).some((x) => landed(x.lane)));
    for (const c of kept) {
      for (const x of named(c).filter((y) => landed(y.lane))) {
        const [tid, rid] = x.id.split("/");
        const task = s.tasks.find((t) => t.id === tid);
        const rep = (task?.repros ?? []).find((q) => q.id === rid);
        if (!rep) continue;
        // a reproduction-only row of a container-judged run is decided by its container receipt alone: its host result (none
        // from a current wave-merge, or a runtime the host lacks from an older one) says nothing
        const containerOnly = Boolean(proof) && s.repro_container?.on === true && !c.ac && Boolean(c.repro);
        if (containerOnly) Object.assign(c, { exit: 0, acceptance_valid: true, host_skipped: c.host_skipped ?? "judged in the container" });
        const hostPassed = containerOnly || C.checkOk(c);
        let reason = null;
        if (proof && rep.status === "verified") {
          const run = proof.runs.get(x.id);
          if (run && !rep.runs?.some((row) => row.evidence_id === run.evidence_id)) appendReproRun(rep, run);
          reason = reproCredit(s, task, rep, proof.target, "merge", proof.attempt);
          if (reason) Object.assign(c, { acceptance_valid: false, exit: c.exit || 1, acceptance_reason: reason, repro_class: run?.class ?? "unresolved" });
        }
        const passed = hostPassed && !reason;
        rep.merge = { wave: wave.n, passed, at: H.nowIso() };
        if (passed && !rep.merge_passed_wave) {
          rep.merge_passed_wave = wave.n;
          H.pushEvent(s, `repro ${x.id} passed on the merged head (wave ${wave.n})`);
        } else if (!passed) H.pushEvent(s, `repro ${x.id} FAILED on the merged head (wave ${wave.n})`);
      }
    }
    return kept;
  };

  Object.assign(C, {
    reproOn, runRepros, reproCredit, fixAttempt, verifiedRepros, appendReproRun, isConvergeableUnconfirmed,
    priorVerifiedPass, carriedConvergeable, runtimeClaimsReady, reproCiteOn, citeContract, storeRepros,
    writeReprosFile, applyReproResults, reproEditFlags, reproFacts, reproMergeRows, reproRowsOf,
    requiredReproRows, assignedReproRows, missingReproChecks, namedRepros, reproMergeResults,
  });
}
