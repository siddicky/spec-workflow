// Tasks, lanes and waves: lookup, creation, the hand-over of a closed task's obligations, baselines, and loading an older tracker.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as RT from "../ready-time.mjs";
import { create, fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  COMPARATOR_VERSION, acsOf, canonicalRepoPath, checkProperty, classifyObservation, declaredPaths, deliversAcs,
  failureSignatureList, failureSignatures, gateVerdict, hostReproSkipped, judgeDelta, logObservation,
  observationOf, propertySource, sha256, signatureDelta, tail, taskFindings, taskPaths, uniqArr,
  withoutBuildsOn,
} from "./base.mjs";

export function installTasks(C) {
  const { tools, H } = C;
  const attributionLine = (a) =>
    a.method === "single-change"
      ? `Introduced by the change in repo ${a.introduced_by[0]}, the only repo this wave changed.`
      : a.method === "bisect"
        ? `Introduced by the change in repo ${a.introduced_by.join(" and ")}: with ${a.introduced_by.length === 1 ? "that repo" : "either"} put back on its wave base the failure is gone (repos changed in this wave: ${a.changed.join(", ")}).`
        : `Not traced to one repo's change (${a.reason ?? "inconclusive"}; repos changed in this wave: ${a.changed.join(", ")}).`;
  // A plan's path globs ("## Protected paths", "## Test paths") for one repo. In a workspace run an entry tagged with
  // an alias ("api:src/golden/**") belongs to that repo; an untagged one to every repo.
  const pathsFor = (s, list, id = C.SOLO) => {
    if (!C.multi(s)) return list ?? [];
    return (list ?? []).flatMap((g) => {
      const m = String(g).match(/^([A-Za-z0-9._-]+):(.+)$/);
      if (m && Object.hasOwn(s.repos, m[1])) return m[1] === id ? [m[2]] : [];
      return [g];
    });
  };

  // Idempotent: repairs a crash between writing state and creating the ref/exclude entry (F-006). A workspace run
  // keeps its files outside every repo, so no repo needs an exclude entry.
  function ensureIntegration(s) {
    for (const id of C.repoIds(s)) {
      const r = C.repoOf(s, id);
      if (C.git(r.path, ["rev-parse", "--verify", "-q", `refs/heads/${r.integration_branch}`], { allowFail: true }) === null) C.git(r.path, ["branch", r.integration_branch, r.base_sha]);
    }
    if (C.multi(s)) return;
    const ex = path.resolve(s.repo, C.git(s.repo, ["rev-parse", "--git-path", "info/exclude"]));
    fs.mkdirSync(path.dirname(ex), { recursive: true });
    const cur = fs.existsSync(ex) ? fs.readFileSync(ex, "utf8") : "";
    if (!cur.split("\n").includes(".spec-ralph/")) fs.appendFileSync(ex, `${cur && !cur.endsWith("\n") ? "\n" : ""}.spec-ralph/\n`);
  }

  const taskOf = (s, id) => {
    const t = s.tasks.find((x) => x.id === id);
    if (!t) refuse("run.unknown_task", `unknown task_id "${id}"; tasks: ${s.tasks.map((x) => x.id).join(", ")}`);
    return t;
  };
  const laneOf = (s, id) => {
    const l = s.lanes.find((x) => x.id === id);
    if (!l) refuse("run.unknown_lane", `unknown lane_id "${id}"; lanes: ${s.lanes.map((x) => x.id).join(", ") || "(none)"}`);
    return l;
  };
  // where what a task closed in favour of another handed over is now (resolution.held_by, which closeTask keeps
  // current), for the board and the report; null for any other task
  const resolvedTo = (s, t) => {
    const h = t.resolution?.by_task && isClosed(t) ? t.resolution.held_by : null;
    if (!h) return null;
    const x = s.tasks.find((y) => y.id === h);
    return x ? { task_id: x.id, status: x.status, state: x.status === "done" ? "done" : "open" } : { task_id: null, status: null, state: h === WAIVED ? "dropped" : "claimed" };
  };
  const curWave = (s) => s.waves[s.waves.length - 1] ?? null;
  const needWave = (s) => {
    const w = curWave(s);
    if (!w) refuse("run.no_wave", "no wave yet — route_wave first");
    return w;
  };
  const noAbort = (s) => {
    if (C.openRemoteHolds(s).length) refuse("run.remote_held", "publication evidence held — resolve_remote_hold with evidence, then continue");
    if (s.abort_reason) refuse("run.aborted", `run aborted: ${s.abort_reason} — call close_impl_run outcome=aborted`);
  };
  // A paused run hands out no new work: route_wave, the assign_* tools, retry_wave_verification and open_wave_gate refuse
  // (record_*, reset_lane, resolve_task and close_impl_run keep working, so what is running can still be recorded).
  const noPause = (s) => {
    if (s.pause) refuse("run.paused", `run ${s.run_id} is paused${s.pause.reason ? ` (${s.pause.reason})` : ""} since ${s.pause.since}: call unpause_impl_run first`);
  };
  // where a lane keeps its attestation files (attest-<n>.out.md): the places the replan signal reads findings from
  const laneDirOf = (s) => (lane) => C.od(s, "lanes", lane.id);
  // when the worker wrote its output file (mtime, ISO): stored as finished_at on the record that reads it, so the time
  // between the worker finishing and the orchestrator recording it is ready time, not worker time (ready-time.mjs)
  const fileFinishedAt = (file) => {
    try {
      return fs.statSync(file).mtime.toISOString();
    } catch {
      return null;
    }
  };
  const finishedField = (file) => {
    const t = fileFinishedAt(file);
    return t ? { finished_at: t } : {};
  };
  // The one place a task is made after parsing. Its parse-time fields (names_text, files) are never read from a clipped step_text:
  // a task made from another task (`from`) inherits that task's fields, and the text new to it (`own`, by default the whole
  // step_text: text an operator or reviewer wrote) is run through the same functions the parser uses.
  const taskFields = (own, from) => ({
    names_text: [withoutBuildsOn(own), from ? (typeof from.names_text === "string" ? from.names_text : withoutBuildsOn(from.step_text)) : ""].filter(Boolean).join("\n"),
    files: [...new Set([...declaredPaths(own), ...(from ? taskPaths(from) : [])])],
  });
  const addTask = (s, t, { from = null, own = t.step_text ?? "" } = {}) => {
    const task = { attest_only: false, local_checks: [], ac_refs: [], status: create("task", "created"), history: [], ...taskFields(own, from), ...t, id: `T-${++s.task_seq}` };
    s.tasks.push(task);
    return task;
  };
  const note = (task, wave, text) => task.history.push({ ts: H.nowIso(), wave, note: text });
  // A fixed gate finding keeps its reproducing check as a regression check on every later merge (a bundle: one per
  // finding that had a check).
  const addRegressionChecks = (s, task, wave) => {
    for (const c of [...(task.regression_check ? [task.regression_check] : []), ...(task.regression_checks ?? [])]) {
      if (s.merge_checks.some((m) => m.cmd === c.cmd)) continue;
      const fid = isFindingId(c.ac) ? c.ac : (task.finding_id ?? task.id);
      s.merge_checks.push({ ac: c.ac, cmd: c.cmd, regression_for: fid });
      note(task, wave, `regression check added to merge checks: ${c.cmd}`);
      // one more command must pass on the integration head from now on: no merge has run it yet
      stamp(s, { kind: "check_added", task: task.id, what: `the regression check of ${fid} (\`${c.cmd}\`) was added` });
    }
  };
  const convergedNoteFiler = (lane, task, filedAt) => {
    const fileNote = (fields) => {
      task.repro_notes ??= [];
      const id = `N-${1 + Math.max(0, ...task.repro_notes.map((n) => Number(String(n.id).slice(2)) || 0))}`;
      const entry = { id, from_lane: lane.id, from_iter: lane.attest.iteration ?? lane.iterations, reviewed_sha: lane.attest.snapshot, by: lane.attest.lane, ...fields, converged: true, filed_at: filedAt };
      task.repro_notes.push(entry);
      return entry;
    };
    const fileRepro = (rep) => {
      const entry = fileNote({
        from_repro: rep.id, behaviour: rep.behaviour,
        why: `unconfirmed reproduction (${rep.unresolved_kind}): ${rep.unresolved_reason}`,
        ...(rep.file ? { file: rep.file } : {}), ...(rep.cmd ? { cmd: rep.cmd } : {}), ...(rep.content_file ? { content_file: rep.content_file } : {}),
      });
      rep.converged_note_id = entry.id;
      return entry.id;
    };
    return { fileNote, fileRepro };
  };
  const closeOnUnconfirmed = (s, lane, task, historyAt, current, carried, { fileNote, fileRepro }) => {
    const currentIds = current.map(fileRepro);
    const earlier = carried.map(fileRepro);
    const summary = currentIds.length ? [] : [fileNote({
      behaviour: `${lane.attest.stance} without a confirmed reproduction`,
      why: `the reviewer's remaining concern, closed unconfirmed: ${lane.attest.evidence ?? "(no evidence given)"}`,
      evidence: lane.attest.evidence ?? null,
    }).id];
    const accepted = [...currentIds, ...earlier, ...summary];
    lane.attest.accepted_on_unconfirmed = true;
    lane.attest.accepted_on_notes = accepted;
    Object.assign(lane.history[historyAt], { accepted_on_unconfirmed: true, accepted_on_notes: accepted });
    task.accepted_on_unconfirmed = true;
    H.pushEvent(s, `task ${task.id} closed on an unconfirmed ${lane.attest.stance} from ${lane.id}: filed as notes ${accepted.join(", ")}`);
    return accepted;
  };
  const readJson = (file, what) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      refuse("file.unreadable", `${what} not readable at ${file}: ${err.code ?? err.message}`);
    }
  };
  const logTail = (file) => {
    try {
      return tail(fs.readFileSync(file, "utf8"));
    } catch {
      return "(log unavailable)";
    }
  };
  // The tail of a check's log as a task may quote it: the whole log redacted with the run's secret set first, so a value
  // split across the tail's cut is still masked.
  const redactedLogTail = (file, secretModel) => {
    try {
      return tail(Orb.redact(fs.readFileSync(file, "utf8"), secretModel));
    } catch {
      return "(log unavailable)";
    }
  };
  // Environment receipts (check-delta's environmentReceipt, about 2.3 KB) are identical across most rows of a merge
  // and of its retries, and a run keeps one row per check per merge. The tracker stores each receipt once:
  // s.environments = {<sha256-16 of the canonical receipt>: receipt}, and a stored check row carries environment_ref
  // in place of the inline environment (internEnv, at the two places rows are stored: the wave merge and the
  // verification baseline). A row stored before this keeps its inline environment, and is never rewritten on load.
  // Every reader of a stored row's receipt goes through envOf, which reads both forms. Rows still in flight (the
  // runner's result.json, the manifest handed to a runner) keep the receipt inline; withEnv puts it back on a
  // stored row bound for a runner.
  const canonJson = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
  const internEnv = (s, row) => {
    const env = row?.environment;
    if (!env || typeof env !== "object") return row;
    const text = canonJson(env);
    const ref = sha256(text).slice(0, 16);
    const known = (s.environments ??= {});
    if (!Object.hasOwn(known, ref)) known[ref] = env;
    else if (canonJson(known[ref]) !== text) return row; // a 64-bit hash collision keeps this row's own copy
    const { environment: _inline, ...rest } = row;
    return { ...rest, environment_ref: ref };
  };
  const envOf = (s, row) => row?.environment ?? (typeof row?.environment_ref === "string" && Object.hasOwn(s.environments ?? {}, row.environment_ref) ? s.environments[row.environment_ref] : null);
  const withEnv = (s, row) => {
    if (row?.environment_ref === undefined) return row;
    const { environment_ref: _ref, ...rest } = row;
    return { ...rest, environment: envOf(s, row) };
  };
  // The baseline's signatures are re-read from its log with the current matcher, so a matcher change between
  // waves cannot turn the same failure into a "new" one. A baseline recorded before logs were kept falls back
  // to the first wave directory holding baseline-<k>.log, then to the stored signatures. A row that recorded its log's
  // digest is read only from that log, and only while the log still has that digest: otherwise {refused: "baseline changed"}.
  const baselineLog = (s, b, baseline) => {
    const k = baseline.checks.indexOf(b);
    return [b.log, ...s.waves.map((w) => C.od(s, "waves", `w${w.n}`, `baseline-${k + 1}.log`))].find((f) => f && fs.existsSync(f));
  };
  // -> {file} (the log to read, or null when none is kept) | {refused: "baseline changed"}
  const baselineSource = (s, b, baseline = s.verification_baseline) => {
    if (typeof b.digest !== "string") return { file: baselineLog(s, b, baseline) ?? null };
    let bytes = null;
    try { bytes = b.log ? fs.readFileSync(b.log) : null; } catch { bytes = null; }
    return !bytes || sha256(bytes) !== b.digest ? { refused: "baseline changed" } : { file: b.log };
  };
  const baselineSigs = (s, b, baseline = s.verification_baseline) => {
    const source = baselineSource(s, b, baseline);
    if (source.refused) return source;
    return source.file && failureSignatures ? failureSignatures(source.file) : b.sigs;
  };
  const knownSigs = (s, b, baseline) => {
    const known = baselineSigs(s, b, baseline);
    return Array.isArray(known) ? known : [];
  };
  // The fingerprint a host delta compares (spec D21): a row written with the comparator version compares its toolchain
  // fingerprint, which leaves tracked dependency files out; an older row compares its full fingerprint.
  const hostEnvironment = (s, row, b) => (typeof b.comparator === "number" ? envOf(s, row)?.toolchain_fingerprint : envOf(s, row)?.fingerprint) ?? null;
  const TOOLCHAIN_ENTRIES = new Set(["traversal_complete", ".tool-versions", ".node-version"]);
  const dependencyChanges = (s, b, c) => {
    if (Array.isArray(c.dependency_changes)) return c.dependency_changes;
    const before = envOf(s, b)?.dependencies ?? {}, after = envOf(s, c)?.dependencies ?? {};
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((f) => !TOOLCHAIN_ENTRIES.has(f) && !f.includes("node_modules/") && before[f] !== after[f]).sort();
  };
  // A failing Verification row judged by signature delta against `baseline` (the stored one, or on the first merge the
  // result's own baseline before it is stored): null when the row cannot be judged that way, else its new failure lines.
  // A row the shared comparator (judgeDelta) refuses gets no delta credit and, like the container's refused receipt, no
  // new failure lines: `refused` names why, and the row is judged as an ordinary failing check.
  const verificationDelta = (s, baseline, c) => {
    if (c.strategy === "absolute") return null;
    const b = baseline?.checks.find((x) => x.cmd === c.cmd);
    if (!b || b.exit === 0 || c.timed_out || !Array.isArray(c.sigs) || !c.sigs.length) return null;
    if (s.review_contract_version === 0 && !b.failure_evidence && !c.failure_evidence) { const known = knownSigs(s, b, baseline); return { new_sigs: c.sigs.filter((x) => !known.includes(x)), baseline_count: known.length }; }
    const versioned = typeof b.comparator === "number" || typeof b.digest === "string";
    // b is a stored baseline row (interned, or inline if written before environment_ref), c a fresh row from result.json
    if (!versioned && (envOf(s, b)?.dependencies?.traversal_complete === false || envOf(s, c)?.dependencies?.traversal_complete === false || !b.setup_succeeded || !b.failure_evidence?.complete || !c.failure_evidence?.complete || b.failure_evidence.infrastructure_failure || c.failure_evidence.infrastructure_failure)) return null;
    if (versioned && (!b.setup_succeeded || b.failure_evidence?.infrastructure_failure || c.failure_evidence?.infrastructure_failure)) return null;
    const known = baselineSigs(s, b, baseline);
    const refuse = (refused, count = 0) => ({ new_sigs: [], baseline_count: count, refused, ...(versioned ? { dependency_changes: dependencyChanges(s, b, c) } : {}) });
    if (!Array.isArray(known)) return refuse(known.refused);
    // An older row whose full fingerprint moved is outside delta, as it was. A dependency change on a newer row is
    // judged below by its toolchain fingerprint alone (hostEnvironment), so the baseline failure stays pre-existing.
    if (!versioned && envOf(s, b)?.fingerprint !== envOf(s, c)?.fingerprint) return null;
    if (!judgeDelta) return { new_sigs: signatureDelta ? signatureDelta(known, c.sigs) : c.sigs, baseline_count: known.length };
    if (!versioned) {
      // An older row: the guards above already compared environments and completeness, so both sides carry none here.
      const judged = judgeDelta({ sigs: known }, { exit: c.exit, sigs: c.sigs, recognized: true, capped: false, truncated: false, environment: null, comparator: COMPARATOR_VERSION });
      return judged.refused ? refuse(judged.refused, known.length) : { new_sigs: judged.new_sigs, baseline_count: known.length };
    }
    const { record, candidate } = hostObservations(s, b, c, baseline, known);
    const count = record.sigs.length;
    if (classifyObservation(candidate) !== "recognized-failure") return refuse(gateVerdict("baseline-delta", record, candidate).reason, count);
    const judged = judgeDelta(record, candidate);
    if (judged.refused) return refuse(judged.refused, count);
    return { new_sigs: judged.new_sigs, baseline_count: count, dependency_changes: dependencyChanges(s, b, c) };
  };
  // A host row's new failure signatures as they are stored: the shared mapping (Orb.signatureDisplay) over the row's own
  // log, with the run's secret set, exactly as a container receipt stores them.
  const hostDisplayNew = (c, newSigs, secretModel) => {
    if (!newSigs?.length) return newSigs;
    let text = "";
    try { text = fs.readFileSync(c.log, "utf8"); } catch {}
    const shown = Orb.signatureDisplay({ observationOf }, { exit: c.exit, killed: !!c.timed_out, text }, secretModel);
    return shown.displayNew(observationOf({ exit: c.exit, timed_out: !!c.timed_out, output: text }), newSigs);
  };
  // Both sides of a versioned host delta, read from their logs by the comparator's logObservation (the observationOf
  // the container's observation uses), so the same output gives the same signatures and verdict on host and container.
  // A side whose log cannot be read keeps its recorded signatures and completeness.
  const hostObservations = (s, b, c, baseline, known) => {
    const traversalCut = (row) => envOf(s, row)?.dependencies?.traversal_complete === false;
    const incomplete = (row) => !row.failure_evidence?.complete || traversalCut(row);
    const observe = (row, file, environment) =>
      file ? logObservation(file, { exit: row.exit, timed_out: !!row.timed_out, environment, traversalCut: traversalCut(row) }) : null;
    const source = baselineSource(s, b, baseline);
    const bObs = observe(b, source.file, hostEnvironment(s, b, b));
    const record = bObs && bObs.recognized
      ? { sigs: bObs.sigs, capped: bObs.capped, truncated: bObs.truncated, environment: bObs.environment, comparator: b.comparator }
      : { sigs: known, truncated: !bObs ? incomplete(b) : true, environment: hostEnvironment(s, b, b), comparator: b.comparator };
    const candidateList = c.log && failureSignatureList ? (() => { try { return failureSignatureList(c.log); } catch { return null; } })() : null;
    const candidate = observe(c, c.log, hostEnvironment(s, c, b)) ?? { exit: c.exit, sigs: c.sigs, capped: candidateList?.capped ?? false, truncated: incomplete(c),
      recognized: candidateList?.recognized ?? true, infrastructure_failure: false, non_run: null, environment: hostEnvironment(s, c, b), comparator: COMPARATOR_VERSION };
    return { record, candidate };
  };
  // A check generated from a baselined Verification command carries `delta_of` (that command's index in the plan's
  // Verification list). Handed to a runner (lane-iter for the lane's own checks, wave-merge for the later merges) it
  // gets `baseline_sigs`, and the runner passes it when it exits 0 OR fails with no signature beyond those: the
  // task's job is the new failures, the baseline ones stay red. Without a failing baseline the check stays ordinary.
  // What a runner needs beside a stored check: the Verification baseline of a delta check, and the property pins of the
  // check's AC (bound files to compare before it runs, pins whose outcome lines to read). Both are attached here, where
  // checks.json and the merge manifest are written, so a stored check row never carries them.
  const withBaseline = (s, checks) =>
    checks.map((c) => {
      const cmd = Number.isInteger(c.delta_of) ? s.verification?.[c.delta_of]?.cmd : null;
      const b = cmd === c.cmd ? s.verification_baseline?.checks.find((x) => x.cmd === cmd && x.exit !== 0) : null;
      const known = b ? baselineSigs(s, b) : null;
      if (!Array.isArray(known)) return withProperty(s, c);
      const toolchain = envOf(s, b)?.toolchain_fingerprint;
      return withProperty(s, { ...c, baseline_sigs: known, ...(b.comparator !== undefined ? { baseline_comparator: b.comparator } : {}), baseline_complete: (b.failure_evidence?.complete ?? false) && envOf(s, b)?.dependencies?.traversal_complete !== false,
        ...(toolchain ? { baseline_environment: toolchain, baseline_environment_kind: "toolchain" } : { baseline_environment: envOf(s, b)?.fingerprint ?? null }) });
    });
  // The model files a task's worktree starts with: every file listed for the property pins of an AC the task delivers
  // first (its first delivering step, or one handed to it), from the repo the lane works in.
  const modelFilesFor = (s, task, laneRepoId) => {
    const out = [];
    if (s.rules === 2) return out; // a new-rules run has no property pins, whatever its state holds
    for (const a of s.acs ?? []) {
      const pins = (a.pins ?? []).filter((p) => p.property);
      if (!pins.length || (C.multi(s) && a.repo !== laneRepoId)) continue;
      const delivers = (task.source === "plan" && Number(task.plan_step) === firstPropertyStep(s, a)) || (task.delivers_acs ?? []).includes(a.ac);
      if (!delivers) continue;
      for (const f of pins.flatMap((p) => p.property.files))
        if (!out.some((x) => x.dest === f.path)) out.push({ src: propertySource(s.plan_path, C.multi(s) ? a.repo : null, f.path), dest: f.path });
    }
    return out;
  };
  // The step whose lane starts with an AC's model files: its first delivering step in the repo its check runs in.
  const firstPropertyStep = (s, a) =>
    C.multi(s) ? (a.steps.find((n) => s.tasks.find((t) => t.source === "plan" && Number(t.plan_step) === n)?.repo === a.repo) ?? a.steps[0]) : a.steps[0];
  // The property ACs a task answers for: one whose check the task holds, or whose model files it starts with.
  const taskPropertyAcs = (s, task) =>
    s.rules === 2 ? [] : (s.acs ?? []).filter((a) => (a.pins ?? []).some((p) => p.property) &&
      ((task.local_checks ?? []).some((c) => c.ac === a.ac) || (task.source === "plan" && Number(task.plan_step) === firstPropertyStep(s, a)) || (task.delivers_acs ?? []).includes(a.ac)));
  // A bound property file that no longer matches the plan means what success means changed: that is the operator's
  // call, never the next executor's. The run pauses (attended or not) with the files named; unpause_impl_run after
  // the operator decides (restore the files, or revise the plan).
  const pauseOnBinding = (s, rows, where) => {
    const bad = s.rules === 2 ? [] : rows.filter((c) => c.property?.binding?.ok === false);
    if (!bad.length || s.pause) return;
    const reason = `bound property files differ from the approved plan (${where}): ${uniqArr(bad.flatMap((c) => c.property.binding.problems)).join("; ")}. Restore them or revise the plan, then unpause_impl_run`;
    fire("pause", s, "paused_by_binding", { broken: bad, write() { RT.setPause(s, reason.slice(0, 2000), "harness", H.nowIso()); } });
    H.pushEvent(s, `run paused: ${reason.slice(0, 300)}`);
  };
  const oracleCommand = (s, ac) => (s.acs ?? []).find((a) => a.ac === ac)?.check?.cmd ?? null;
  const oracleCommands = (s, ac) => (s.acs ?? []).filter((a) => a.ac === ac && a.check?.cmd).map((a) => a.check.cmd);
  const withOracle = (s, c, approvedEdits = []) => {
    const o = c.repro ? null : (s.reference_oracles ?? []).find((entry) => entry.ac === c.ac);
    if (!o) return c;
    const freeze = s.reference_freeze?.[o.ac] ?? null;
    const approved = new Set(approvedEdits.map(canonicalRepoPath));
    const approvedPaths = (freeze?.files ?? []).map((f) => f.path).filter((file) => approved.has(canonicalRepoPath(file)));
    return { ...c, oracle: { ac: o.ac, files: o.files, corpus: o.corpus, min_cases: o.min_cases, frozen_files: freeze?.files ?? null, frozen_digest: freeze?.digest ?? null, approved_paths: approvedPaths } };
  };
  const approvedEditsAt = (task, base) => (task?.protected_edits ?? []).filter((edit) => edit.base_sha === base).map((edit) => edit.path);
  const withProperty = (s, c) => {
    // a run stamped rules 2 applies no property rule: its check rows are ordinary rows
    const property = c.repro || s.rules === 2 ? null : checkProperty(s, c.ac);
    return property ? { ...c, property } : c;
  };
  // exit 0, or a delta check (see withBaseline) with no failure beyond the baseline's; the runners compute delta_ok
  const checkOk = (c) => c.acceptance_valid !== false && !c.non_run && (c.exit === 0 || c.delta_ok === true);
  // lane-iter's all_passed, without the host reproduction rows that do not judge the iteration
  const hostAllPassed = (s, r) => r.all_passed === true
    || (r.checks.some((c) => hostReproSkipped(s, c)) && r.checks.filter((c) => !hostReproSkipped(s, c)).every(checkOk));
  const SHOW_SIGS = 20;
  const sigList = (sigs) => `${sigs.slice(0, SHOW_SIGS).map((x) => `- ${x}`).join("\n")}${sigs.length > SHOW_SIGS ? `\n- ... and ${sigs.length - SHOW_SIGS} more` : ""}`;

  // ---------- obligations: who holds what, and the one place it changes hands ----------
  //
  // A task holds obligations: acceptance checks (local_checks, a finding's check among them, and their regression
  // copies), gate findings (finding_ids), the ACs whose merge check waits on it (deliversAcs), the tasks that
  // depend on it (their depends_on) and, for a merge-conflict task, the held-back branch it repairs
  // (conflict_branch). Closing a task without its own lane finishing hands every one of them over, in closeTask(),
  // at that moment: to the task it was closed in favour of, to the run (on_base: run_checks, a claim on each
  // finding) or to the waived list. A closed (skipped) task holds nothing afterwards, so no reader follows a
  // resolution to find out who answers for what: `resolution` is a record for the board and the report, and the
  // readers (splitMergeChecks, unlanded, the merge manifest, findingOwner, carriedFindings) look only at what open
  // and done tasks and the run hold now. Three review rounds found the same defect in a different reader each
  // time while resolutions were links to follow at decision time; there is no link left to forget.
  const RUN = "run"; // held_by / handed.to of a task resolved on_base
  const WAIVED = "waived";
  const isClosed = (t) => t.status === "skipped";
  const isFindingId = (x) => /^F-\d+$/.test(x ?? "");
  const uniq = (a) => [...new Set(a)];

  // "Changed since it was last verified" is a recorded fact, not something worked out from what happens to be
  // open: every change to what must hold on the integration branch (a task closed without its lane, with the
  // hand-over or waiver that goes with it; a regression check added) takes the next number of one sequence, and
  // every merge records the number its manifest was built at (assign_wave_merge), so a change the latest
  // recorded merge did not run with is known exactly (unverified), whatever else is open.
  const stamp = (s, change) => {
    s.seq = (s.seq ?? 0) + 1;
    (s.changes ??= []).push({ seq: s.seq, at: H.nowIso(), ...change });
    return s.seq;
  };
  const lastMerge = (s) => [...s.waves].reverse().find((w) => w.merge) ?? null;
  const unverified = (s) => {
    const m = lastMerge(s);
    return (s.changes ?? []).filter((c) => c.seq > (m ? (m.merge.seq ?? 0) : 0));
  };

  // One acceptance check per command on a holder. The same command can arrive with different meanings: an ordinary
  // check must exit 0, a baseline-delta check (`delta_of`) also passes with no failure beyond the baseline's, so the
  // ordinary one is strictly stronger and dominates: a hand-over never weakens a check by landing it next to its
  // delta twin. Returns true when the list changed.
  const isDelta = (c) => Number.isInteger(c.delta_of);
  const addCheck = (list, c) => {
    const i = list.findIndex((x) => x.cmd === c.cmd);
    if (i < 0) list.push(c);
    else if (isDelta(list[i]) && !isDelta(c)) list[i] = c;
    else return false;
    return true;
  };

  const setFindings = (t, ids) => {
    if (ids.length) {
      t.finding_id = ids[0]; // readers that predate bundles see the first finding
      t.finding_ids = ids;
    } else {
      delete t.finding_id;
      delete t.finding_ids;
    }
  };
  // The one place a gate finding gets, changes or loses its owner: a new gate-finding task or bundle, a
  // covers_findings proposal, a hand-over (closeTask) and a reopen all come here. Afterwards exactly one task lists
  // the finding (`to`), or none (to = null: unowned, with why it was let go; an on_base claim is the run's to have
  // attested, see carriedFindings). The finding's own check (ac = the finding id) and its regression copy move with
  // it. `origin` is the task the finding first belonged to, kept for the board (inherited_findings) and for
  // followed_by_task / covered_by.
  function giveFinding(s, id, to, { from = null, kind = null } = {}) {
    let origin = from;
    for (const t of s.tasks) {
      if (t === to || !taskFindings(t).includes(id)) continue;
      origin = t.inherited_findings?.[id] ?? t.id;
      setFindings(t, taskFindings(t).filter((x) => x !== id));
      if (t.inherited_findings) {
        delete t.inherited_findings[id];
        if (!Object.keys(t.inherited_findings).length) delete t.inherited_findings;
      }
      const mine = (c) => c.ac === id;
      const checks = (t.local_checks ?? []).filter(mine);
      const regs = [...(t.regression_check && mine(t.regression_check) ? [t.regression_check] : []), ...(t.regression_checks ?? []).filter(mine)];
      t.local_checks = (t.local_checks ?? []).filter((c) => !mine(c));
      if (t.regression_check && mine(t.regression_check)) delete t.regression_check;
      if (t.regression_checks) {
        t.regression_checks = t.regression_checks.filter((c) => !mine(c));
        if (!t.regression_checks.length) delete t.regression_checks;
      }
      if (to) {
        to.local_checks ??= [];
        for (const c of checks) addCheck(to.local_checks, c);
        for (const c of regs) if (!(to.regression_checks ??= []).some((x) => x.cmd === c.cmd) && to.regression_check?.cmd !== c.cmd) to.regression_checks.push({ ac: c.ac, cmd: c.cmd });
        if (to.local_checks.length) to.attest_only = false;
      }
    }
    if (to) {
      if (!taskFindings(to).includes(id)) {
        setFindings(to, [...taskFindings(to), id]);
        if (origin && origin !== to.id) (to.inherited_findings ??= {})[id] = origin;
      }
      if (s.unowned_findings) delete s.unowned_findings[id];
    } else if (from ?? origin) (s.unowned_findings ??= {})[id] = { task_id: from ?? origin, ...(origin && origin !== (from ?? origin) ? { origin } : {}), kind: kind ?? "skipped", at: H.nowIso() };
    return origin;
  }

  // The one function that closes a task without its own lane finishing: resolve_task, a covers_findings proposal
  // taking over an open gate-finding task, the gate closing a finding task that landed elsewhere, and (legacy) the
  // normalisation of a tracker written before the hand-over model. It validates everything first and writes nothing
  // when it refuses.
  //   gate (the gate attested every finding of a gate-finding task FIXED on the merged head): the task becomes
  //     done and stays the holder of its findings and checks, as any done task; only the record and its
  //     regression checks are added. Its checks have not run at a merge with the task done, so this is a change.
  //   superseded_by / landed_by X: X takes over the acceptance checks (they are X's own checks from now on: its
  //     lane runs them, and every merge once X is done), the findings (X is the single owner), the ACs whose
  //     merge check waited on the task, and its dependents (they depend on X now). X must be open or done: a
  //     closed task cannot hold anything. If X itself depended on the task, that edge is dropped (X stands for
  //     the task's work now, it cannot wait for it); a cycle through other tasks (X waits on T-b, which waits on
  //     the closed task) is refused, naming it.
  //   on_base: the acceptance checks become the run's (run_checks: every merge runs them), each finding is
  //     unowned with a claim the gate must attest, dependents are released.
  //   waived: the acceptance checks are dropped and listed (waived_checks), each finding is unowned (the gate
  //     makes work for it again if it is still unresolved), dependents are released.
  // A merge-conflict task also answers for a held-back branch. Closing it retires that branch (the lane becomes
  // superseded: it is never merged), and the task the branch belonged to (done, never landed) is closed with it
  // in the same way, so what the branch was to deliver goes where the repair's obligations went. A done branch
  // of the closed task itself that never merged (it failed to merge, then the task was reopened) is retired too.
  // The closed task keeps a record only: resolution {kind, by_task, reason, at, seq, handed (what it held and
  // where that went), held_by (where that is now: updated here when the holder is closed in turn)}.
  function closeTask(s, task, { kind, by = null, reason, auto = false, wave = s.wave, lane = null, gate = null, legacy = false, covers = null }) {
    if (gate) {
      fire("task", task, "gate_landed", { fixed: gate.fixed });
      task.gate_closed = { cycle: gate.cycle, snapshot: gate.snapshot };
      task.resolution = { kind, by_task: by?.id ?? null, auto: true, reason, at: H.nowIso() };
      note(task, wave, `closed without a lane: ${reason}${by ? `; landed by ${by.id} per the adjudication note` : ""}`);
      // a done task's acceptance checks run at every merge, and no merge has run these with the task done (its
      // lane never did, or the task was reopened since): the run is unverified until the next one
      if ((task.local_checks ?? []).length) stamp(s, { kind: "resolved", task: task.id, what: `${task.id} was closed by the gate with ${task.local_checks.length} acceptance check(s) no merge has run for it` });
      addRegressionChecks(s, task, wave);
      return { group: [task] };
    }
    // ---- validate ----
    if (!legacy) {
      if (task.status === "done" || isClosed(task)) refuse("task.already_closed", `${task.id} is already ${task.status}${task.resolution ? ` (${task.resolution.kind})` : ""}`);
      if (by && by.id === task.id) refuse("task.stands_for_itself", `${task.id} cannot be ${kind} itself`);
      if (by && isClosed(by)) {
        const r = by.resolution; // read for the message only
        const now = r?.held_by;
        refuse("task.receiver_closed",
          `${task.id} cannot be ${kind} ${by.id}: ${by.id} is closed itself (${r?.kind ?? "skipped"}${r?.by_task ? ` ${r.by_task}` : ""}) and holds nothing any more${
            now === task.id
              ? `; what it stood for is with ${task.id} now, so this would be a cycle — name the task that really carries the work`
              : now && now !== RUN && now !== WAIVED
                ? ` — name ${now}, which carries its work now`
                : ` — name a task that is open or done, or resolve ${task.id} on_base / waived`
          }`,
        );
      }
    }
    // the tasks closed together: the task, and the done tasks whose never-merged branch it (or one of them) repairs
    const group = [task];
    const retire = [];
    for (const g of group) {
      if (!g.conflict_branch) continue;
      const mine = (l) => l.branch === g.conflict_branch && !l.merged && (l.status === "done" || (legacy && l.status === "superseded" && (l.superseded_task === g.id || String(l.superseded_by ?? "").startsWith(`resolve_task ${g.id} `))));
      for (const l of s.lanes.filter(mine)) {
        retire.push(l);
        const o = s.tasks.find((x) => x.id === l.task_id);
        const last = o ? s.lanes.filter((x) => x.task_id === o.id && (x.status === "done" || x.status === "superseded")).pop() : null;
        if (o && o.status === "done" && last === l && !group.includes(o) && !(legacy && o === by)) group.push(o);
      }
    }
    // a branch of a closed task that never merged is not merged later either (a retry would land work the operator
    // replaced, claimed on the base, or dropped)
    for (const g of group) for (const l of s.lanes.filter((x) => x.task_id === g.id && x.status === "done" && !x.merged)) if (!retire.includes(l)) retire.push(l);
    if (by && group.includes(by)) refuse("task.repair_stands_for_itself", `${task.id} repairs the branch of ${by.id}, which has not landed: ${by.id} cannot stand for its own repair — name another task, or resolve ${task.id} on_base / waived`);
    const closing = new Set(group.map((g) => g.id));
    // dependents: re-pointed at `by`, or released
    const rewired = [];
    const dropped = [];
    for (const t of s.tasks) {
      const deps = t.depends_on ?? [];
      if (closing.has(t.id) || isClosed(t) || !deps.some((d) => closing.has(d))) continue;
      const via = { ...(t.depends_via ?? {}) };
      const nd = [];
      for (const d of deps) {
        if (!closing.has(d)) {
          nd.push(d);
          continue;
        }
        const origin = via[d] ?? d;
        delete via[d];
        if (!by) continue;
        if (t.id === by.id) dropped.push(d);
        else if (!nd.includes(by.id)) {
          nd.push(by.id);
          if (!deps.includes(by.id)) via[by.id] ??= origin;
        }
      }
      rewired.push({ t, deps: uniq(nd), via });
    }
    if (by) {
      // the combined dependency graph after the hand-over: every new edge points at `by`, so a cycle it creates
      // passes through `by`
      const depsOf = (id) => rewired.find((r) => r.t.id === id)?.deps ?? s.tasks.find((x) => x.id === id)?.depends_on ?? [];
      const cycle = () => {
        const seen = new Set();
        const walk = (id) => {
          for (const d of depsOf(id)) {
            if (d === by.id) return [id];
            if (seen.has(d) || closing.has(d)) continue;
            seen.add(d);
            const p = walk(d);
            if (p) return [...p, id];
          }
          return null;
        };
        return walk(by.id)?.reverse() ?? null; // [by, ..., the dependent whose new edge closes the cycle]
      };
      for (let c = cycle(); c; c = cycle()) {
        if (!legacy)
          refuse("task.receiver_waits_on_it",
            `${task.id} cannot be ${kind} ${by.id}: ${c[c.length - 1]} depends on ${[...closing].join(" / ")} and ${by.id} waits on ${c.length > 2 ? `${c.slice(1, -1).join(", ")}, which wait${c.length > 3 ? "" : "s"} on ` : ""}${c[c.length - 1]}, so handing ${task.id}'s dependents to ${by.id} would leave ${by.id} waiting on itself (${[...c, by.id].join(" -> ")}) — close ${c.slice(1).join(", ")} in favour of ${by.id} first, or name a task that does not depend on ${task.id}`,
          );
        // a tracker that already held this deadlock (written before the check existed): release the edge
        const r = rewired.find((x) => x.t.id === c[c.length - 1]);
        r.deps = r.deps.filter((d) => d !== by.id);
        delete r.via[by.id];
        note(r.t, wave, `no longer waits on ${[...closing].join(", ")}: it was resolved to ${by.id}, which waits on ${r.t.id}`);
      }
    }
    // ---- write ----
    const at = H.nowIso();
    const to = by ? by.id : kind === "waived" ? WAIVED : RUN; // "skipped" (a 1.9.0 skip, legacy only) is held like on_base, without the claim
    const seq = legacy ? (task.resolution?.seq ?? null) : stamp(s, { kind: "resolved", task: task.id, what: `${task.id} was resolved ${kind}${by ? ` ${by.id}` : ""}` });
    if (lane) {
      fire("lane", lane, "retired_with_task", { reason });
      lane.retired_by = `resolve_task ${kind}`;
      lane.history.push({ ts: at, retired: `task ${task.id} resolved ${kind}` });
    }
    for (const l of retire) {
      fire("lane", l, "retired_branch");
      l.superseded_by ??= `resolve_task ${task.id} ${kind}`;
      l.superseded_task ??= task.id; // a record: the task whose closing retired this branch
    }
    // the task a branch belonged to goes first, so a check it shares with its repair keeps its name
    for (const g of [...group].reverse()) {
      const handed = { to, checks: [], findings: [...taskFindings(g)], acs: acsOf(g), ...(g.conflict_branch ? { branch: g.conflict_branch } : {}) };
      for (const c of g.local_checks ?? []) {
        handed.checks.push({ ac: c.ac ?? null, cmd: c.cmd });
        const from = c.from ?? g.id;
        if (by) {
          by.local_checks ??= [];
          // a finding's check is known by its finding; any other check keeps the task it came from
          addCheck(by.local_checks, isFindingId(c.ac) ? { ...c } : { ...c, from });
        } else if (to === RUN) {
          addCheck((s.run_checks ??= []), { ...c, from });
        } else (s.waived_checks ??= []).push({ ac: c.ac ?? null, cmd: c.cmd, from, by: task.id, at });
      }
      if (by) {
        for (const c of [...(g.regression_check ? [g.regression_check] : []), ...(g.regression_checks ?? [])])
          if (!(by.regression_checks ??= []).some((x) => x.cmd === c.cmd) && by.regression_check?.cmd !== c.cmd) by.regression_checks.push({ ac: c.ac, cmd: c.cmd });
        if (by.regression_checks && !by.regression_checks.length) delete by.regression_checks;
        if (by.local_checks?.length) by.attest_only = false;
        const own = deliversAcs(by);
        const add = handed.acs.filter((a) => !own.includes(a));
        if (add.length) by.delivers_acs = [...(by.delivers_acs ?? []), ...add];
      }
      for (const id of handed.findings) giveFinding(s, id, by, { from: g.id, kind });
      // reproductions follow the task: landed_by / superseded_by move them to the receiving task (its next executor
      // prompt lists them as its own); on_base / waived leave them on the closed task, named as not handed over
      if (by && (g.repros ?? []).length) {
        by.repros ??= [];
        const used = new Set(by.repros.map((r) => r.id));
        handed.repros = [];
        for (const rep of g.repros) {
          let id = rep.id;
          if (used.has(id)) { let n = 1; while (used.has(`R-${n}`)) n++; id = `R-${n}`; }
          used.add(id);
          by.repros.push({ ...rep, id, moved_from: `${g.id}/${rep.id}` });
          handed.repros.push(id);
        }
        delete g.repros;
      } else if (!by && (g.repros ?? []).length) handed.repros_not_handed = g.repros.map((r) => r.id);
      if (by && (g.repro_notes ?? []).length) {
        by.repro_notes ??= [];
        for (const n of g.repro_notes) by.repro_notes.push({ ...n, id: `N-${by.repro_notes.length + 1}`, moved_from: `${g.id}/${n.id}` });
        delete g.repro_notes;
      }
      g.local_checks = [];
      g.ac_refs = [];
      for (const k of ["regression_check", "regression_checks", "delivers_acs", "inherited_findings", "conflict_branch", "depends_via"]) delete g[k];
      const was = g.status;
      fire("task", g, g !== task ? "closed_with_repair" : legacy ? "normalised" : auto ? "bundled" : { on_base: "claimed_on_base", waived: "waived" }[kind] ?? "handed_over",
        { s, reason, by, kind, group, covers, findings: handed.findings });
      // a task a 1.9.0 server skipped has no record, and gets none
      if (g === task && legacy) {
        if (g.resolution) Object.assign(g.resolution, { handed, held_by: to });
      } else g.resolution =
        g === task
          ? { kind, by_task: by?.id ?? null, reason, at, seq, ...(auto ? { auto: true } : {}), handed, held_by: to }
          : { kind, by_task: by?.id ?? null, reason: `its branch never merged, and its repair ${task.id} was resolved ${kind}${by ? ` ${by.id}` : ""}`, at, ...(seq ? { seq } : {}), auto: true, with: task.id, handed, held_by: to };
      if (g !== task) note(g, wave, `closed with its repair ${task.id} (${kind}${by ? ` ${by.id}` : ""}): its branch ${handed.branch ?? retire.find((l) => l.task_id === g.id)?.branch ?? ""} is retired${was === "done" ? " and never merged" : ""}`);
    }
    // whatever earlier closed tasks handed to a task closed now is with `to` from here on
    for (const t of s.tasks) if (isClosed(t) && !closing.has(t.id) && closing.has(t.resolution?.held_by)) t.resolution.held_by = to;
    for (const r of rewired) {
      r.t.depends_on = r.deps;
      if (Object.keys(r.via).length) r.t.depends_via = r.via;
      else delete r.t.depends_via;
    }
    if (by && dropped.length) note(by, wave, `no longer waits on ${uniq(dropped).join(", ")}: it stands for ${dropped.length > 1 ? "their" : "its"} work now (${task.id} ${kind} ${by.id})`);
    if (by && !legacy) note(by, wave, `took over from ${[...closing].join(", ")} (${kind}): ${group.reduce((n, g) => n + g.resolution.handed.checks.length, 0)} acceptance check(s), ${group.reduce((n, g) => n + g.resolution.handed.findings.length, 0)} finding(s), ${rewired.length} dependent(s)`);
    return { group, to, seq, dropped: uniq(dropped), retired: retire.map((l) => l.id), dependents: rewired.map((r) => r.t.id) };
  }

  // A tracker written before the hand-over model keeps a closed task's obligations on the closed task and expects
  // readers to follow resolution.by_task. It is brought to the model once, here, with closeTask: each closed task
  // is handed to the end of its old chain (the one place such a chain is still followed, on records that have no
  // `handed` yet). Sequence numbers: the numbers the old server kept (resolved_seq) are taken as they are; a
  // closing without one (a bundle's supersession, a pre-number resolution, a 1.9.0 skip) counts as verified only
  // if a merge was assigned after it by timestamp, else as a change no merge has seen.
  function normalise(s) {
    C.migrateSnapshots(s); // inline remote-ref snapshots of an older server go to sidecars; the next save writes the small tracker
    if (typeof s.abort_reason === "string" && s.abort_reason.startsWith("remote refs changed during the run")) {
      const id = crypto.createHash("sha256").update(s.abort_reason).digest("hex");
      s.remote_incidents ??= [];
      if (!s.remote_incidents.some((r) => r.id === id) && create("remote_incident", "imported")) s.remote_incidents.push({ id, repo: C.repoIds(s).find((id) => typeof id === "string" && s.abort_reason.includes(`${id}:`)) ?? C.repoIds(s)[0], classification: "possible_publication", legacy_abort_reason: s.abort_reason, observed_at: H.nowIso() });
      fire("abort_flag", s, "converted", { write() { delete s.abort_reason; } });
    }
    if (s.handover >= 1) return s;
    s.seq = Math.max(s.seq ?? 0, s.resolved_seq ?? 0);
    s.changes ??= [];
    const mergeTime = (w) => w.merge_assigned?.assigned_at ?? w.merge?.recorded_at ?? "";
    for (const w of s.waves ?? []) {
      if (w.merge_assigned && w.merge_assigned.seq === undefined) w.merge_assigned.seq = w.merge_assigned.resolved_seq ?? 0;
      if (w.merge && w.merge.seq === undefined) w.merge.seq = w.merge.resolved_seq ?? w.merge_assigned?.seq ?? 0;
    }
    for (const t of s.tasks) if (t.status === "done" && t.resolution?.auto && !t.gate_closed) t.gate_closed = { legacy: true };
    const old = s.tasks.filter((t) => isClosed(t) && !t.resolution?.handed);
    for (const t of [...old].sort((a, b) => String(a.resolution?.at ?? "").localeCompare(String(b.resolution?.at ?? "")))) {
      let seq = t.resolution?.seq;
      if (seq === undefined) {
        const later = (s.waves ?? []).filter((w) => w.merge && mergeTime(w) > String(t.resolution?.at ?? ""));
        seq = later.length ? Math.min(...later.map((w) => w.merge.seq ?? 0)) : (s.seq += 1);
        if (t.resolution) t.resolution.seq = seq;
      }
      s.changes.push({ seq, at: t.resolution?.at ?? null, kind: "resolved", task: t.id, what: `${t.id} was resolved ${t.resolution?.kind ?? "(skipped by a 1.9.0 server)"}${t.resolution?.by_task ? ` ${t.resolution.by_task}` : ""}` });
    }
    s.changes.sort((a, b) => a.seq - b.seq);
    // where each old chain ends, worked out before anything moves
    const end = (t) => {
      const seen = new Set([t.id]);
      for (let cur = t; ; ) {
        const r = cur.resolution;
        if (!isClosed(cur)) return cur;
        if (!r?.by_task) return r?.kind === "waived" || r?.kind === "superseded_by" ? WAIVED : r ? RUN : "skipped";
        const next = s.tasks.find((x) => x.id === r.by_task);
        if (!next || seen.has(next.id)) return WAIVED; // a broken chain delivered nothing
        seen.add(next.id);
        cur = next;
      }
    };
    const ends = new Map(old.map((t) => [t.id, end(t)]));
    for (const t of old) {
      let e = ends.get(t.id);
      // a done task this pass closed with its repair: go where its own obligations went
      if (typeof e === "object" && isClosed(e)) e = e.resolution?.held_by === RUN || e.resolution?.held_by === WAIVED ? e.resolution.held_by : (s.tasks.find((x) => x.id === e.resolution?.held_by && !isClosed(x)) ?? WAIVED);
      const by = typeof e === "object" ? e : null;
      closeTask(s, t, { kind: by ? (t.resolution?.kind === "landed_by" ? "landed_by" : "superseded_by") : e === WAIVED ? "waived" : e === RUN ? "on_base" : "skipped", by, legacy: true });
    }
    s.handover = 1;
    return s;
  }

  Object.assign(C, {
    attributionLine, pathsFor, ensureIntegration, taskOf, laneOf, resolvedTo, curWave, needWave, noAbort,
    noPause, laneDirOf, fileFinishedAt, finishedField, taskFields, addTask, note, addRegressionChecks,
    convergedNoteFiler, closeOnUnconfirmed, readJson, logTail, redactedLogTail, internEnv, envOf, withEnv,
    knownSigs, verificationDelta, hostDisplayNew, withBaseline, modelFilesFor, taskPropertyAcs, pauseOnBinding,
    oracleCommand, oracleCommands, withOracle, approvedEditsAt, withProperty, checkOk, hostAllPassed, sigList,
    RUN, WAIVED, isClosed, uniq, stamp, lastMerge, unverified, isDelta, giveFinding, closeTask, normalise,
  });
}
