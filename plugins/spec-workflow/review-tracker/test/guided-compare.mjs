import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.resolve(here, "..");
const tuning = path.join(here, "mutants");
const arms = ["seeded", "guided"];
const PURPOSES = ["development", "validation", "confirmatory"];
const HEX64 = /^[0-9a-fA-F]{64}$/;
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const write = (file, object) => {
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(object, null, 2) + "\n");
  fs.renameSync(temporary, file);
};
function digestDir(dir) {
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
  return { files, digest: hash(files.map((file) => `${file}\t${hash(fs.readFileSync(path.join(dir, file)))}\n`).join("")) };
}

// The runnable source of a comparison row, relative to the tracker: what the rows' server copies are made from and
// everything the default driver (test/guided-seq.mjs) loads or resolves next to itself.
export const SOURCE_ROOTS = Object.freeze(["server", "bin", "companions", "test/guided-seq.mjs", "test/guided-core.mjs", "test/impl-seq.mjs",
  "test/impl-invariants.mjs", "test/diagnostic-fields.mjs", "test/helpers/s08-fs-trace.mjs"]);

// sha256 over one `path<TAB>sha256` line per file under the given roots (symlinks followed, node_modules included),
// paths relative to `root` with "/" separators, sorted by code unit.
export function sourceDigest(root, entries = SOURCE_ROOTS) {
  const lines = [];
  const walk = (rel) => {
    const abs = path.join(root, ...rel.split("/"));
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) for (const name of fs.readdirSync(abs)) walk(`${rel}/${name}`);
    else if (stat.isFile()) lines.push(`${rel}\t${hash(fs.readFileSync(abs))}\n`);
  };
  for (const entry of entries) {
    if (!fs.existsSync(path.join(root, ...entry.split("/")))) throw new Error(`tracker source is missing ${entry}`);
    walk(entry);
  }
  return hash(lines.sort().join(""));
}

function sourceDirty(root) {
  const status = spawnSync("git", ["-C", root, "status", "--porcelain", "--untracked-files=normal", "--", ...SOURCE_ROOTS], { encoding: "utf8" });
  return status.status === 0 ? status.stdout.length > 0 : null;
}

// The archive modules, loaded from the given tracker root only when needed: execute loads them from its verified private
// copy, so nothing from the live tree runs once the source has been checked.
async function trackerModules(root) {
  const load = (rel) => import(pathToFileURL(path.join(root, ...rel.split("/"))).href);
  const [roster, experiment] = await Promise.all([load("bin/study-roster.mjs"), load("server/experiment.mjs")]);
  return { assignStudyV2: roster.assignStudyV2, enrollExperiment: experiment.enrollExperiment,
    exportExperiment: experiment.exportExperiment, recordObservation: experiment.recordObservation };
}

function positive(value, name, fallback) {
  const n = Number(value ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`invalid ${name}`);
  return n;
}

function normalizeExposureEntry(entry, label) {
  if (!isPlainObject(entry)) throw new Error(`malformed exposure entry in ${label}: expected JSON object`);
  let rec = entry;
  if (Object.hasOwn(entry, "kind") || entry.kind !== undefined) {
    if (entry.kind !== "corpus_exposure") throw new Error(`malformed exposure entry in ${label}: unexpected kind ${String(entry.kind)}`);
    if (!isPlainObject(entry.data)) throw new Error(`malformed exposure entry in ${label}: envelope data must be an object`);
    rec = entry.data;
  }
  if (typeof rec.corpus_digest !== "string" || !HEX64.test(rec.corpus_digest)) {
    throw new Error(`malformed exposure entry in ${label}: corpus_digest must be a 64-hex string`);
  }
  if (typeof rec.exposed_to_optimizer !== "boolean") {
    throw new Error(`malformed exposure entry in ${label}: exposed_to_optimizer must be a boolean`);
  }
  if (rec.candidate_digest !== undefined && (typeof rec.candidate_digest !== "string" || !HEX64.test(rec.candidate_digest))) {
    throw new Error(`malformed exposure entry in ${label}: candidate_digest must be a 64-hex string`);
  }
  if (rec.protocol_digest !== undefined && (typeof rec.protocol_digest !== "string" || !HEX64.test(rec.protocol_digest))) {
    throw new Error(`malformed exposure entry in ${label}: protocol_digest must be a 64-hex string`);
  }
  if (rec.purpose !== undefined && !PURPOSES.includes(rec.purpose)) {
    throw new Error(`malformed exposure entry in ${label}: invalid purpose ${String(rec.purpose)}`);
  }
  if (rec.evaluation_id !== undefined && (typeof rec.evaluation_id !== "string" || !rec.evaluation_id.trim())) {
    throw new Error(`malformed exposure entry in ${label}: evaluation_id must be a non-empty string`);
  }
  return rec;
}

function parseSingleExposureObject(text, sourceLabel) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`malformed exposure file ${sourceLabel}: empty`);
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`malformed JSON in exposure file ${sourceLabel}: ${err.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`malformed exposure file ${sourceLabel}: expected single JSON object`);
  }
  return normalizeExposureEntry(parsed, sourceLabel);
}

function parseExposureText(text, sourceLabel) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`malformed exposure log ${sourceLabel}: empty`);
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map((entry, idx) => normalizeExposureEntry(entry, `${sourceLabel}[${idx}]`));
    if (isPlainObject(parsed)) return [normalizeExposureEntry(parsed, sourceLabel)];
    throw new Error(`malformed exposure log ${sourceLabel}: expected object, array, or JSONL`);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error(`malformed exposure log ${sourceLabel}: empty`);
  return lines.map((line, idx) => {
    let parsed;
    try { parsed = JSON.parse(line); }
    catch (err) { throw new Error(`malformed JSON in exposure log ${sourceLabel} line ${idx + 1}: ${err.message}`); }
    return normalizeExposureEntry(parsed, `${sourceLabel}:${idx + 1}`);
  });
}

function checkAbsentPath(target, stopAt = null) {
  const resolvedTarget = path.resolve(target);
  const resolvedStop = stopAt ? path.resolve(stopAt) : null;
  let cur = resolvedTarget;
  for (;;) {
    let lstatOk = false;
    try {
      fs.lstatSync(cur);
      lstatOk = true;
    } catch (lErr) {
      if (lErr?.code !== "ENOENT") return `unreadable exposure path ${target}: ${lErr.message}`;
    }
    if (lstatOk) {
      if (cur === resolvedTarget) return `unreadable exposure path ${target}: dangling symlink`;
      try {
        fs.statSync(cur);
        return null;
      } catch (sErr) {
        if (sErr?.code === "ENOENT") return `unreadable exposure path ${target}: dangling symlink at ${cur}`;
        return `unreadable exposure path ${target}: ${sErr.message}`;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur || (resolvedStop && cur === resolvedStop)) return null;
    cur = parent;
  }
}

function scanExposureDir(dir, { allowMissing = false, stopAt = null } = {}) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (error) {
    if (error?.code === "ENOENT" && allowMissing) {
      const absentErr = checkAbsentPath(dir, stopAt);
      return { records: [], errors: absentErr ? [absentErr] : [] };
    }
    return { records: [], errors: [`unreadable exposure directory ${dir}: ${error.message}`] };
  }
  const files = entries.filter((file) => file.endsWith(".json")).sort();
  const records = [];
  const errors = [];
  for (const file of files) {
    const full = path.join(dir, file);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch (err) {
      let detail = err.message;
      if (err?.code === "ENOENT") {
        try {
          fs.lstatSync(full);
          detail = "dangling symlink";
        } catch {}
      }
      errors.push(`unreadable exposure file ${full}: ${detail}`);
      continue;
    }
    if (!stat.isFile()) {
      errors.push(`unreadable exposure file ${full}: not a regular file`);
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(full, "utf8");
    } catch (err) {
      errors.push(`unreadable exposure file ${full}: ${err.message}`);
      continue;
    }
    try {
      records.push(parseSingleExposureObject(text, full));
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { records, errors };
}

function defaultTrackerStateDir() {
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "review-tracker");
}

function exposureLedgerKey(ledgerDir) {
  let cur = path.resolve(ledgerDir);
  const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...tail); } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(ledgerDir);
    tail.unshift(path.basename(cur));
    cur = parent;
  }
}

function scanExposurePath(targetPath, { allowMissing = false } = {}) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    return { records: [], errors: ["invalid --exposure-log"] };
  }
  const resolved = path.resolve(targetPath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (error) {
    if (error?.code === "ENOENT" && allowMissing) {
      const absentErr = checkAbsentPath(resolved);
      return { records: [], errors: absentErr ? [absentErr] : [] };
    }
    return { records: [], errors: [`unreadable exposure log ${resolved}: ${error.message}`] };
  }
  if (stat.isDirectory()) return scanExposureDir(resolved, { allowMissing: false });
  if (stat.isFile()) {
    let text;
    try {
      text = fs.readFileSync(resolved, "utf8");
    } catch (err) {
      return { records: [], errors: [`unreadable exposure log ${resolved}: ${err.message}`] };
    }
    try {
      return { records: parseExposureText(text, resolved), errors: [] };
    } catch (err) {
      return { records: [], errors: [err.message] };
    }
  }
  return { records: [], errors: [`--exposure-log must be a file or directory: ${resolved}`] };
}

function loadExposureLog(targetPath) {
  const { records, errors } = scanExposurePath(targetPath, { allowMissing: false });
  if (errors.length) throw new Error(errors[0]);
  return records;
}

function readPriorResult(resultPath, expectedPurpose) {
  try {
    fs.lstatSync(resultPath);
  } catch (err) {
    if (err?.code === "ENOENT") return { record: null, errors: [] };
    return { record: null, errors: [`prior result.json is unreadable: ${err.message}`] };
  }
  let raw;
  try {
    raw = fs.readFileSync(resultPath, "utf8");
  } catch (err) {
    return { record: null, errors: [`prior result.json is unreadable: ${err.message}`] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { record: null, errors: [`prior result.json is malformed JSON: ${err.message}`] };
  }
  if (!isPlainObject(parsed)) {
    return { record: null, errors: ["prior result.json is malformed: expected JSON object"] };
  }
  const errors = [];
  if (parsed.purpose !== undefined && parsed.purpose !== expectedPurpose) {
    errors.push(`prior result.json purpose ${String(parsed.purpose)} does not match roster purpose ${expectedPurpose}`);
  }
  if (parsed.corpus_fresh !== undefined && typeof parsed.corpus_fresh !== "boolean") {
    errors.push("prior result.json is malformed: corpus_fresh must be boolean");
  }
  if (parsed.confirmatory_eligible !== undefined && typeof parsed.confirmatory_eligible !== "boolean") {
    errors.push("prior result.json is malformed: confirmatory_eligible must be boolean");
  }
  if (parsed.confirmatory_reasons !== undefined
    && (!Array.isArray(parsed.confirmatory_reasons) || parsed.confirmatory_reasons.some((r) => typeof r !== "string"))) {
    errors.push("prior result.json is malformed: confirmatory_reasons must be an array of strings");
  }
  return { record: parsed, errors };
}

function evaluateCorpusExposure({
  heldoutDigest,
  tuningDigest,
  purpose,
  stateDirs,
  exposureLogPath = null,
  strictExposureLog = false,
  hasCleanRows = true,
  matchedBudgets = true,
  priors = [],
  extraErrors = [],
}) {
  const ledgerDirs = [];
  const seenLedgerDirs = new Set();
  for (const baseDir of stateDirs) {
    if (!baseDir) continue;
    const resolvedBase = path.resolve(baseDir);
    const ledgerDir = path.join(resolvedBase, "experiments", ".corpus-exposures");
    const key = exposureLedgerKey(ledgerDir);
    if (seenLedgerDirs.has(key)) continue;
    seenLedgerDirs.add(key);
    ledgerDirs.push({ dir: ledgerDir, stopAt: resolvedBase });
  }

  const exposureRecords = [];
  const ledgerErrors = [...extraErrors];
  for (const { dir: ledgerDir, stopAt } of ledgerDirs) {
    const scanned = scanExposureDir(ledgerDir, { allowMissing: true, stopAt });
    exposureRecords.push(...scanned.records);
    ledgerErrors.push(...scanned.errors);
  }

  if (exposureLogPath !== null && exposureLogPath !== undefined) {
    if (strictExposureLog) {
      exposureRecords.push(...loadExposureLog(exposureLogPath));
    } else {
      const scanned = scanExposurePath(exposureLogPath, { allowMissing: false });
      exposureRecords.push(...scanned.records);
      ledgerErrors.push(...scanned.errors);
    }
  }

  const priorList = (Array.isArray(priors) ? priors : [priors]).filter(Boolean);
  const heldoutLower = String(heldoutDigest ?? "").toLowerCase();
  const tuningLower = String(tuningDigest ?? "").toLowerCase();
  const invalidHeldoutDigest = !HEX64.test(heldoutLower);
  const tuningCollision = Boolean(heldoutLower && tuningLower && heldoutLower === tuningLower);
  const exposedInLedgerOrLog = exposureRecords.some(
    (rec) => rec.exposed_to_optimizer === true && rec.corpus_digest.toLowerCase() === heldoutLower,
  );
  const priorUnfresh = priorList.some((p) => p.corpus_fresh === false);
  const priorIneligible = priorList.some((p) => p.confirmatory_eligible === false);
  const corpus_fresh = !invalidHeldoutDigest && !priorUnfresh && !tuningCollision && !exposedInLedgerOrLog && ledgerErrors.length === 0;

  let confirmatory_reasons = [];
  if (purpose !== "confirmatory") {
    confirmatory_reasons = [`purpose is ${purpose}, not confirmatory`];
  } else {
    const seenReasons = new Set();
    const addReason = (reason) => {
      if (typeof reason === "string" && reason && !seenReasons.has(reason)) {
        seenReasons.add(reason);
        confirmatory_reasons.push(reason);
      }
    };
    for (const p of priorList) {
      if (Array.isArray(p.confirmatory_reasons)) {
        for (const reason of p.confirmatory_reasons) addReason(reason);
      }
    }
    if (invalidHeldoutDigest) addReason("held-out mutant digest is missing or malformed");
    if (tuningCollision) addReason("held-out mutant digest matches tuning digest");
    if (exposedInLedgerOrLog) addReason("held-out mutant corpus previously exposed to optimizer");
    for (const err of ledgerErrors) addReason(err);
    if (!hasCleanRows) addReason("clean control rows missing");
    if (!matchedBudgets) addReason("arm budgets do not match");
    if ((priorUnfresh || priorIneligible) && confirmatory_reasons.length === 0) {
      addReason("prior evaluation marked study ineligible for confirmatory analysis");
    }
  }

  const confirmatory_eligible = purpose === "confirmatory"
    && corpus_fresh
    && hasCleanRows
    && matchedBudgets
    && confirmatory_reasons.length === 0
    && !priorIneligible;

  return { corpus_fresh, confirmatory_eligible, confirmatory_reasons };
}

async function assign(out, opts) {
  const purpose = opts.purpose ?? "validation";
  if (!PURPOSES.includes(purpose)) throw new Error(`invalid --purpose ${JSON.stringify(purpose)}: expected ${PURPOSES.join(", ")}`);
  const dir = path.resolve(opts["heldout-dir"] ?? path.join(here, "mutants-heldout"));
  const seeds = String(opts.seeds ?? "").split(",").map((s) => positive(s, "seed"));
  if (new Set(seeds).size !== seeds.length || seeds.some((seed) => seed > Math.floor(Number.MAX_SAFE_INTEGER / 100000)))
    throw new Error("seeds must be unique and support the allotted seed range");
  const budget = positive(opts["budget-calls"], "budget-calls");
  const heldout = digestDir(dir);
  if (!heldout.files.length) throw new Error("no held-out mutants");
  const stateDir = process.env.REVIEW_TRACKER_STATE_DIR ? path.resolve(process.env.REVIEW_TRACKER_STATE_DIR) : path.join(out, "state");
  let exposureLogPath = null;
  if (opts["exposure-log"] !== undefined) {
    if (typeof opts["exposure-log"] !== "string" || !opts["exposure-log"].trim()) throw new Error("invalid --exposure-log");
    exposureLogPath = path.resolve(opts["exposure-log"]);
  }
  const tuningDigest = digestDir(tuning).digest;
  const rows = seeds.flatMap((seed) => arms.flatMap((arm) => ["clean", ...heldout.files].map((mutant) => ({ row_id: `${seed}/${arm}/${mutant}`, seed, arm, mutant }))));
  const { corpus_fresh, confirmatory_eligible, confirmatory_reasons } = evaluateCorpusExposure({
    heldoutDigest: heldout.digest,
    tuningDigest,
    purpose,
    stateDirs: [stateDir, defaultTrackerStateDir()],
    exposureLogPath,
    strictExposureLog: true,
    hasCleanRows: rows.some((r) => r.mutant === "clean"),
    matchedBudgets: true,
  });
  const source_digest = sourceDigest(tracker);
  const source = { source_digest, server_sha256: sourceDigest(tracker, ["server"]), bin_sha256: sourceDigest(tracker, ["bin"]), source_dirty: sourceDirty(tracker) };
  const frozen = {
    dir, seeds, budget, heldout, tuning: tuningDigest, ...source,
    initial: positive(opts.initial, "initial", 8), rare: positive(opts.rare, "rare", 2),
    seqTimeout: positive(opts["seq-timeout-sec"], "seq-timeout-sec", 60),
    rowTimeout: positive(opts["row-timeout-sec"], "row-timeout-sec", 900),
    stateDir,
    ...(exposureLogPath ? { exposure_log: exposureLogPath } : {}),
    purpose,
    corpus_fresh,
    confirmatory_eligible,
    confirmatory_reasons,
    rows,
  };
  fs.mkdirSync(out);
  write(path.join(out, "roster.json"), frozen);
  try {
    const revision = spawnSync("git", ["-C", tracker, "rev-parse", "HEAD"], { encoding: "utf8" });
    const base_sha = revision.status === 0 ? revision.stdout.trim() : "unknown-not-a-git-checkout";
    const studyDir = path.join(out, "study");
    const protocol = {
      study_id: `s08-${randomUUID()}`, hypothesis: "Transition-guided search detects at least as many held-out defects at an equal tool-call budget.",
      primary_metric: "held-out mutants detected", evaluation_protocol: "s08-guided-vs-seeded-eval-v1",
      evaluation_protocol_file: path.join(here, "guided-compare-protocol.md"),
      evaluation_window_days: 21, missing_measurement_policy: "Infrastructure failure, incomplete and not_run count as undetected and are listed separately.",
      purpose,
      harness_version: `s08-guided-${base_sha.slice(0, 12)}-src${source_digest}${source.source_dirty === true ? "-dirty" : ""}`,
      held_out: [{ id: "s08-heldout-mutants", role: purpose === "confirmatory" ? "confirmatory" : "held_out", sha256: heldout.digest },
        { id: "s08-tuning-mutants", role: "tuning", sha256: frozen.tuning }],
      arms: arms.map((arm) => ({ arm_id: `s08-${arm}`, description: arm === "seeded" ? "Fixed seeded sequences." : "Transition-guided tape search.", workflow: {
        models: { generator: "none" }, budgets: { tool_calls: budget, seq_timeout_sec: frozen.seqTimeout }, test_generation: arm,
      } })),
    };
    const tasks = seeds.flatMap((seed) => ["a", "b"].map((suffix) => ({ task_id: `s08-s${seed}-${suffix}`, block_id: `s${seed}`, base_sha, source_digest, source_dirty: source.source_dirty })));
    if (opts["study-cli"]) {
      const protocolFile = path.join(out, "protocol.json"), tasksFile = path.join(out, "tasks.json");
      write(protocolFile, protocol);
      write(tasksFile, tasks);
      const child = spawnSync(process.execPath, [opts["study-cli"], "assign", protocolFile, tasksFile, studyDir],
        { env: { ...process.env, REVIEW_TRACKER_STATE_DIR: frozen.stateDir }, encoding: "utf8" });
      if (child.status !== 0) throw new Error(child.stderr?.trim() || child.error?.message || "study assignment failed");
    } else (await trackerModules(tracker)).assignStudyV2(protocol, tasks, studyDir, { stateDir: frozen.stateDir });
    read(path.join(studyDir, "study.json"));
  } catch (error) {
    write(path.join(out, "assignment-error.json"), { reason: error.message });
    await report(out, await trackerModules(tracker).catch(() => null));
    throw error;
  }
}

function events(out) {
  const file = path.join(out, "rows.jsonl");
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const complete = text.endsWith("\n") ? text : text.slice(0, text.lastIndexOf("\n") + 1);
  return complete.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function append(out, event) {
  const fd = fs.openSync(path.join(out, "rows.jsonl"), "a", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(event) + "\n"); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

function studyAndManifest(out) {
  const studyDir = path.join(out, "study");
  const study = read(path.join(studyDir, "study.json"));
  return { study, file: (id) => path.join(studyDir, `${id}.experiment.json`) };
}

async function report(out, modules) {
  const roster = read(path.join(out, "roster.json"));
  const history = events(out);
  const failure = path.join(out, "assignment-error.json");
  const assigned = !fs.existsSync(failure) && fs.existsSync(path.join(out, "study", "study.json"));
  const archive = assigned ? studyAndManifest(out) : null;
  const { enrollExperiment, exportExperiment, recordObservation } = archive ? modules ?? await trackerModules(tracker) : {};
  const archiveArms = new Map((archive?.study.protocol.arms ?? []).map((a) => [a.arm_id, a.workflow?.budgets ?? null]));
  const summary = Object.fromEntries(arms.map((arm) => {
    const armBudget = archiveArms.get(`s08-${arm}`) ?? { tool_calls: roster.budget, seq_timeout_sec: roster.seqTimeout };
    return [arm, {
      budget: armBudget,
      budget_calls: armBudget.tool_calls ?? roster.budget,
      clean_rows: 0,
      heldout_killed: 0, heldout_survived: 0, clean_false_positives: 0,
      outcomes: Object.create(null), transitions: [], classes: { cover: {}, calls: {} }, spent_calls: 0, shrink_calls: 0, wall_sec: 0,
    }];
  }));
  const cleanRows = [];
  const rows = roster.rows.map((row) => {
    const start = history.findLast((e) => e.row_id === row.row_id && e.type === "start");
    const end = history.findLast((e) => e.row_id === row.row_id && e.type === "end");
    const outcome = end?.outcome ?? (start ? "incomplete" : "not_run");
    const reason = end?.reason ?? (end ? null : assigned ? start ? "row was interrupted" : "row never started"
      : fs.existsSync(failure) ? `assignment failed: ${read(failure).reason}` : "assignment did not finish");
    const value = { ...row, outcome, reason, commands: start?.commands ?? [], driver_result: end?.driver_result ?? null };
    const arm = summary[row.arm];
    arm.outcomes[outcome] = (arm.outcomes[outcome] ?? 0) + 1;
    if (row.mutant === "clean") {
      arm.clean_rows++;
      cleanRows.push({ row_id: row.row_id, seed: row.seed, arm: row.arm, outcome });
    }
    if (outcome === "killed") arm[row.mutant === "clean" ? "clean_false_positives" : "heldout_killed"]++;
    if (row.mutant !== "clean" && outcome === "survived") arm.heldout_survived++;
    if (value.driver_result && fs.existsSync(value.driver_result)) {
      const data = read(value.driver_result);
      arm.transitions = [...new Set([...arm.transitions, ...Object.keys(data.coverage?.transitions ?? {})])].sort();
      for (const field of ["spent_calls", "shrink_calls", "wall_sec"]) arm[field] += data[field] ?? 0;
      for (const group of ["cover", "calls"]) for (const [key, count] of Object.entries(data.coverage?.classes?.[group] ?? {}))
        arm.classes[group][key] = (arm.classes[group][key] ?? 0) + count;
    }
    if (!archive) return { ...value, observation: "none: no archive (assignment failed)" };
    const episode = archive.study.episodes.find((e) => e.block_id === `s${row.seed}` && e.arm_id === `s08-${row.arm}`);
    const enrollment = enrollExperiment(archive.file(episode.episode_id), roster.stateDir, { existingOnly: true });
    const observations = exportExperiment(enrollment.root).observations;
    const prior = observations.find((item) => item.kind === "checkpoint" && item.data?.row_id === row.row_id);
    if (prior && prior.data.outcome !== outcome) throw new Error(`reported outcome changed for ${row.row_id}`);
    if (!prior) recordObservation(enrollment, { source: "harness", kind: "checkpoint", data: value });
    return value;
  });
  for (const arm of arms) {
    const other = new Set(summary[arms.find((a) => a !== arm)].transitions);
    summary[arm].only_in = summary[arm].transitions.filter((transition) => !other.has(transition));
  }
  const purpose = roster.purpose ?? "validation";
  const resultPath = path.join(out, "result.json");
  const priorResult = readPriorResult(resultPath, purpose);
  const hasCleanRows = cleanRows.length > 0;
  const matchedBudgets = arms.every((arm) =>
    summary[arm].budget.tool_calls === summary[arms[0]].budget.tool_calls
    && summary[arm].budget.seq_timeout_sec === summary[arms[0]].budget.seq_timeout_sec);
  const { corpus_fresh, confirmatory_eligible, confirmatory_reasons } = evaluateCorpusExposure({
    heldoutDigest: roster.heldout?.digest,
    tuningDigest: roster.tuning,
    purpose,
    stateDirs: [roster.stateDir, process.env.REVIEW_TRACKER_STATE_DIR, defaultTrackerStateDir()],
    exposureLogPath: roster.exposure_log ?? null,
    strictExposureLog: false,
    hasCleanRows,
    matchedBudgets,
    priors: [roster, priorResult.record],
    extraErrors: priorResult.errors,
  });
  write(resultPath, {
    study_id: archive?.study.protocol.study_id ?? null,
    purpose,
    corpus_fresh,
    confirmatory_eligible,
    confirmatory_reasons,
    confirmatory_scope: "S08 harness freshness and clean-control check only; study-level study.mjs analyze still requires bound qualified evaluations for confirmatory_eligible: true",
    matched_budgets: matchedBudgets,
    clean_controls: {
      total: cleanRows.length,
      false_positives: cleanRows.filter((r) => r.outcome === "killed").length,
      rows: cleanRows,
    },
    heldout_sha256: roster.heldout.digest,
    tuning_sha256: roster.tuning,
    arms: summary,
    rows,
  });
  console.log(`guided-only transitions: ${summary.guided.only_in.length}`);
}

// A row's server/, bin/ and companions/ (server/rex.mjs imports companions/_shared): a complete copy of the private tracker copy execute verified, node_modules at every depth
// included as real files, so a row reads only verified bytes and nothing it writes reaches another row.
function copyTracker(root, dir) {
  for (const name of ["server", "bin", "companions"]) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true, dereference: true });
  return path.join(dir, "server");
}

// Scores one row from the driver's own evidence. A kill needs exit 1 with a recorded detection; a survivor needs exit 0,
// no detection, and the whole budget spent. Anything else (a timeout, a zero-call run, a detection-less exit 1) is infra.
export function rowOutcome({ timedOut, code, data, budget }) {
  if (timedOut || !data || typeof data !== "object") return "infra_error";
  const detection = data.detection ?? null;
  if (code === 1 && detection !== null) return "killed";
  if (code === 0 && detection === null && Number.isSafeInteger(data.spent_calls) && data.spent_calls >= budget) return "survived";
  return "infra_error";
}

function infraReason(code, data, budget) {
  if (!data || typeof data !== "object") return `driver exit ${code} without result`;
  if (code === 1) return "driver exit 1 without a recorded detection";
  if (code === 0 && (data.detection ?? null) !== null) return "driver exit 0 with a recorded detection";
  if (code === 0) return `driver exit 0 after ${data.spent_calls} of ${budget} budgeted calls`;
  return `driver exit ${code}`;
}

// Refuses a roster whose source digest is not the one the archived study was enrolled for, so a row is never credited to a
// study for other source than it ran: the study's harness_version suffix and every enrolled episode's task_revision, in
// study.json and in its experiment manifest, must name the roster's digest.
function checkArchiveSource(roster, { study, file }) {
  const archived = /-src([0-9a-f]{64})(?:-dirty)?$/.exec(String(study.protocol?.harness_version ?? ""))?.[1];
  if (!archived) throw new Error("archived study's harness_version names no source digest: re-run assign");
  if (archived !== roster.source_digest)
    throw new Error(`roster source digest ${roster.source_digest} differs from the archived study's harness_version source digest ${archived}: re-run assign`);
  if (!Array.isArray(study.episodes) || !study.episodes.length) throw new Error("archived study has no episodes: re-run assign");
  for (const episode of study.episodes) {
    const enrolled = episode.task_revision?.source_digest;
    if (enrolled !== roster.source_digest)
      throw new Error(`roster source digest ${roster.source_digest} differs from episode ${episode.episode_id} task_revision source digest ${enrolled ?? "(none)"}: re-run assign`);
  }
  // the manifest is what a row's observation is recorded into: it must name the same source
  for (const episode of study.episodes) {
    let manifest;
    try { manifest = read(file(episode.episode_id)); } catch (error) { throw new Error(`episode ${episode.episode_id} manifest is unreadable: ${error.message}`); }
    if (manifest.task_revision?.source_digest !== roster.source_digest)
      throw new Error(`roster source digest ${roster.source_digest} differs from episode ${episode.episode_id} manifest task_revision source digest ${manifest.task_revision?.source_digest ?? "(none)"}: re-run assign`);
    if (manifest.harness_version !== study.protocol.harness_version)
      throw new Error(`episode ${episode.episode_id} manifest harness_version differs from the archived study's: re-run assign`);
  }
}

async function execute(out, opts) {
  const roster = read(path.join(out, "roster.json"));
  if (typeof roster.source_digest !== "string" || !/^[0-9a-f]{64}$/.test(roster.source_digest)) throw new Error("roster has no source digest: re-run assign");
  checkArchiveSource(roster, studyAndManifest(out));
  if (digestDir(roster.dir).digest !== roster.heldout.digest) throw new Error("held-out set changed since assignment");
  if (digestDir(tuning).digest !== roster.tuning) throw new Error("tuning set changed since assignment");
  if (events(out).length || fs.existsSync(path.join(out, "result.json"))) throw new Error("comparison already started; report its recorded outcomes");
  const lock = fs.openSync(path.join(out, ".execute"), "wx");
  fs.closeSync(lock);
  let interrupt = null;
  let active = null;
  const stop = (signal) => {
    if (!active?.pid) return;
    try { process.kill(-active.pid, signal); } catch (error) { if (error.code !== "ESRCH") throw error; }
  };
  const handlers = Object.fromEntries(["SIGINT", "SIGTERM"].map((signal) => [signal, () => { interrupt = signal; stop(signal); }]));
  for (const [signal, handler] of Object.entries(handlers)) process.on(signal, handler);
  let source = null;
  try {
    // One private copy of the assigned source, verified before any row; every row and the default driver run from it.
    const temporary = path.join(out, "tmp");
    fs.mkdirSync(temporary, { recursive: true });
    // the real path: guided-seq.mjs runs its main only when argv[1] equals its own (symlink-resolved) module path
    source = fs.realpathSync(fs.mkdtempSync(path.join(temporary, "tracker-")));
    for (const entry of SOURCE_ROOTS) {
      const from = path.join(tracker, ...entry.split("/"));
      if (!fs.existsSync(from)) throw new Error(`tracker source is missing ${entry}`);
      fs.cpSync(from, path.join(source, ...entry.split("/")), { recursive: true, dereference: true });
    }
    if (sourceDigest(source) !== roster.source_digest) throw new Error("tracker source changed since assignment");
    const modules = await trackerModules(source);
    const driver = opts.driver ? path.resolve(opts.driver) : path.join(source, "test", "guided-seq.mjs");
    for (const row of roster.rows) {
      if (interrupt) break;
      const copy = fs.mkdtempSync(path.join(os.tmpdir(), "s08-row-"));
      const rowDir = path.join(out, "runs", String(row.seed), row.arm, row.mutant);
      fs.mkdirSync(rowDir, { recursive: true });
      try {
        const clean = copyTracker(source, path.join(copy, "clean"));
        const candidate = row.mutant === "clean" ? clean : copyTracker(source, path.join(copy, "candidate"));
        if (row.mutant !== "clean") {
          const m = read(path.join(roster.dir, row.mutant));
          const valid = m.set === "heldout" && /^server\/[a-z0-9_-]+\.mjs$/i.test(m.file)
            && typeof m.find === "string" && m.find.length > 0 && typeof m.replace === "string";
          if (!valid) { append(out, { type: "end", row_id: row.row_id, outcome: "not_run", reason: "invalid held-out mutation" }); continue; }
          const file = path.join(copy, "candidate", m.file);
          const text = fs.readFileSync(file, "utf8");
          if (text.split(m.find).length !== 2) { append(out, { type: "end", row_id: row.row_id, outcome: "not_run", reason: "mutant did not apply exactly once" }); continue; }
          fs.writeFileSync(file, text.replace(m.find, () => m.replace));
        }
        const resultFile = path.join(rowDir, "driver-result.json");
        const args = [driver, "--server", candidate, "--clean-server", clean,
          "--work", rowDir, "--out", resultFile, "--arm", row.arm, "--seed", String(row.seed * 100000), "--budget-calls", String(roster.budget),
          "--initial", String(roster.initial), "--rare", String(roster.rare), "--seq-timeout-sec", String(roster.seqTimeout)];
        append(out, { type: "start", row_id: row.row_id, commands: [process.execPath, ...args] });
        const log = fs.openSync(path.join(rowDir, "driver.log"), "w", 0o600);
        let timedOut = false;
        const end = await new Promise((resolve) => {
          active = spawn(process.execPath, args, { stdio: ["ignore", log, log], detached: true });
          const timer = setTimeout(() => { timedOut = true; stop("SIGKILL"); }, roster.rowTimeout * 1000);
          active.once("error", (err) => { clearTimeout(timer); resolve({ code: null, error: err.message }); });
          active.once("exit", (code) => { clearTimeout(timer); resolve({ code }); });
        }).finally(() => { fs.closeSync(log); active = null; });
        if (interrupt) break;
        let data;
        try { data = read(resultFile); } catch {}
        const validResult = Boolean(data && Number.isSafeInteger(data.spent_calls) && data.spent_calls >= 0);
        const outcome = rowOutcome({ timedOut, code: end.code, data, budget: roster.budget });
        append(out, { type: "end", row_id: row.row_id, outcome, driver_result: validResult ? resultFile : null,
          reason: timedOut ? "row timed out" : end.error ?? (outcome === "infra_error" ? infraReason(end.code, data, roster.budget) : null) });
      } finally { fs.rmSync(copy, { recursive: true, force: true }); }
    }
    await report(out, modules);
    return interrupt === "SIGINT" ? 130 : interrupt === "SIGTERM" ? 143 : 0;
  } finally {
    if (source) {
      fs.rmSync(source, { recursive: true, force: true });
      try { fs.rmdirSync(path.dirname(source)); } catch {}
    }
    fs.unlinkSync(path.join(out, ".execute"));
    for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler);
  }
}

async function exportStudy(out) {
  const roster = read(path.join(out, "roster.json"));
  const archive = studyAndManifest(out);
  const target = path.join(out, "exports");
  fs.mkdirSync(target, { recursive: true });
  const { enrollExperiment, exportExperiment } = await trackerModules(tracker);
  const counts = new Map();
  for (const episode of archive.study.episodes) {
    const enrollment = enrollExperiment(archive.file(episode.episode_id), roster.stateDir, { existingOnly: true });
    const data = exportExperiment(enrollment.root);
    write(path.join(target, `${episode.episode_id}.json`), data);
    for (const { kind, source, data: row } of data.observations) if (kind === "checkpoint" && source === "harness" && row?.row_id)
      counts.set(row.row_id, (counts.get(row.row_id) ?? 0) + 1);
  }
  const mismatches = roster.rows.filter((row) => counts.get(row.row_id) !== 1);
  if (mismatches.length) throw new Error(`expected one observation for: ${mismatches.map((row) => row.row_id).join(", ")}`);
}

async function main() {
  try {
    const keys = ["out", "seeds", "budget-calls", "heldout-dir", "initial", "rare", "seq-timeout-sec", "row-timeout-sec", "study-cli", "driver", "purpose", "exposure-log"];
    const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries(keys.map((key) => [key, { type: "string" }])) });
    const [command, directory] = positionals;
    if (!values.out && !directory) throw new Error("give --out <comparison directory>");
    const out = path.resolve(values.out ?? directory);
    if (command === "assign" || command === "run") await assign(out, values);
    if (command === "execute" || command === "run") process.exitCode = await execute(out, values);
    else if (command === "report") await report(out);
    else if (command === "export") await exportStudy(out);
    else if (command !== "assign") throw new Error("expected assign, execute, run, report or export");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

const invoked = process.argv[1] ? (() => { try { return fs.realpathSync(process.argv[1]); } catch { return path.resolve(process.argv[1]); } })() : null;
if (invoked && invoked === fs.realpathSync(fileURLToPath(import.meta.url))) await main();
