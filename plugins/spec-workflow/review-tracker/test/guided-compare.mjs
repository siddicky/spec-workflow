import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { assignStudyV2 } from "../bin/study-roster.mjs";
import { enrollExperiment, exportExperiment, recordObservation } from "../server/experiment.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.resolve(here, "..");
const tuning = path.join(here, "mutants");
const arms = ["seeded", "guided"];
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

function positive(value, name, fallback) {
  const n = Number(value ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`invalid ${name}`);
  return n;
}

function assign(out, opts) {
  const dir = path.resolve(opts["heldout-dir"] ?? path.join(here, "mutants-heldout"));
  const seeds = String(opts.seeds ?? "").split(",").map((s) => positive(s, "seed"));
  if (new Set(seeds).size !== seeds.length || seeds.some((seed) => seed > Math.floor(Number.MAX_SAFE_INTEGER / 100000)))
    throw new Error("seeds must be unique and support the allotted seed range");
  const budget = positive(opts["budget-calls"], "budget-calls");
  const heldout = digestDir(dir);
  if (!heldout.files.length) throw new Error("no held-out mutants");
  const frozen = {
    dir, seeds, budget, heldout, tuning: digestDir(tuning).digest,
    initial: positive(opts.initial, "initial", 8), rare: positive(opts.rare, "rare", 2),
    seqTimeout: positive(opts["seq-timeout-sec"], "seq-timeout-sec", 60),
    rowTimeout: positive(opts["row-timeout-sec"], "row-timeout-sec", 900),
    stateDir: process.env.REVIEW_TRACKER_STATE_DIR ?? path.join(out, "state"),
    rows: seeds.flatMap((seed) => arms.flatMap((arm) => ["clean", ...heldout.files].map((mutant) => ({ row_id: `${seed}/${arm}/${mutant}`, seed, arm, mutant })))),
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
      harness_version: `s08-guided-${base_sha.slice(0, 12)}`,
      held_out: [{ id: "s08-heldout-mutants", role: "held_out", sha256: heldout.digest },
        { id: "s08-tuning-mutants", role: "tuning", sha256: frozen.tuning }],
      arms: arms.map((arm) => ({ arm_id: `s08-${arm}`, description: arm === "seeded" ? "Fixed seeded sequences." : "Transition-guided tape search.", workflow: {
        models: { generator: "none" }, budgets: { tool_calls: budget, seq_timeout_sec: frozen.seqTimeout }, test_generation: arm,
      } })),
    };
    const tasks = seeds.flatMap((seed) => ["a", "b"].map((suffix) => ({ task_id: `s08-s${seed}-${suffix}`, block_id: `s${seed}`, base_sha })));
    if (opts["study-cli"]) {
      const protocolFile = path.join(out, "protocol.json"), tasksFile = path.join(out, "tasks.json");
      write(protocolFile, protocol);
      write(tasksFile, tasks);
      const child = spawnSync(process.execPath, [opts["study-cli"], "assign", protocolFile, tasksFile, studyDir],
        { env: { ...process.env, REVIEW_TRACKER_STATE_DIR: frozen.stateDir }, encoding: "utf8" });
      if (child.status !== 0) throw new Error(child.stderr?.trim() || child.error?.message || "study assignment failed");
    } else assignStudyV2(protocol, tasks, studyDir, { stateDir: frozen.stateDir });
    read(path.join(studyDir, "study.json"));
  } catch (error) {
    write(path.join(out, "assignment-error.json"), { reason: error.message });
    report(out);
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

function report(out) {
  const roster = read(path.join(out, "roster.json"));
  const history = events(out);
  const failure = path.join(out, "assignment-error.json");
  const assigned = !fs.existsSync(failure) && fs.existsSync(path.join(out, "study", "study.json"));
  const archive = assigned ? studyAndManifest(out) : null;
  const summary = Object.fromEntries(arms.map((arm) => [arm, { heldout_killed: 0, heldout_survived: 0, clean_false_positives: 0,
    outcomes: Object.create(null), transitions: [], classes: { cover: {}, calls: {} }, spent_calls: 0, shrink_calls: 0, wall_sec: 0 }]));
  const rows = roster.rows.map((row) => {
    const start = history.findLast((e) => e.row_id === row.row_id && e.type === "start");
    const end = history.findLast((e) => e.row_id === row.row_id && e.type === "end");
    const outcome = end?.outcome ?? (start ? "incomplete" : "not_run");
    const reason = end?.reason ?? (end ? null : assigned ? start ? "row was interrupted" : "row never started"
      : fs.existsSync(failure) ? `assignment failed: ${read(failure).reason}` : "assignment did not finish");
    const value = { ...row, outcome, reason, commands: start?.commands ?? [], driver_result: end?.driver_result ?? null };
    const arm = summary[row.arm];
    arm.outcomes[outcome] = (arm.outcomes[outcome] ?? 0) + 1;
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
  write(path.join(out, "result.json"), { study_id: archive?.study.protocol.study_id ?? null, heldout_sha256: roster.heldout.digest, tuning_sha256: roster.tuning, arms: summary, rows });
  console.log(`guided-only transitions: ${summary.guided.only_in.length}`);
}

function copyTracker(dir) {
  for (const name of ["server", "bin"]) {
    const source = path.join(tracker, name);
    const target = path.join(dir, name);
    fs.cpSync(source, target, { recursive: true, dereference: true, filter: (file) => path.basename(file) !== "node_modules" });
    const modules = path.join(source, "node_modules");
    if (fs.existsSync(modules)) fs.symlinkSync(fs.realpathSync(modules), path.join(target, "node_modules"));
  }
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

async function execute(out, opts) {
  const roster = read(path.join(out, "roster.json"));
  studyAndManifest(out);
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
  try {
    for (const row of roster.rows) {
      if (interrupt) break;
      const copy = fs.mkdtempSync(path.join(os.tmpdir(), "s08-row-"));
      const rowDir = path.join(out, "runs", String(row.seed), row.arm, row.mutant);
      fs.mkdirSync(rowDir, { recursive: true });
      try {
        const clean = copyTracker(path.join(copy, "clean"));
        const candidate = row.mutant === "clean" ? clean : copyTracker(path.join(copy, "candidate"));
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
        const args = [path.resolve(opts.driver ?? path.join(here, "guided-seq.mjs")), "--server", candidate, "--clean-server", clean,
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
    report(out);
    return interrupt === "SIGINT" ? 130 : interrupt === "SIGTERM" ? 143 : 0;
  } finally {
    fs.unlinkSync(path.join(out, ".execute"));
    for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler);
  }
}

function exportStudy(out) {
  const roster = read(path.join(out, "roster.json"));
  const archive = studyAndManifest(out);
  const target = path.join(out, "exports");
  fs.mkdirSync(target, { recursive: true });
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
    const keys = ["out", "seeds", "budget-calls", "heldout-dir", "initial", "rare", "seq-timeout-sec", "row-timeout-sec", "study-cli", "driver"];
    const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries(keys.map((key) => [key, { type: "string" }])) });
    const [command, directory] = positionals;
    if (!values.out && !directory) throw new Error("give --out <comparison directory>");
    const out = path.resolve(values.out ?? directory);
    if (command === "assign" || command === "run") assign(out, values);
    if (command === "execute" || command === "run") process.exitCode = await execute(out, values);
    else if (command === "report") report(out);
    else if (command === "export") exportStudy(out);
    else if (command !== "assign") throw new Error("expected assign, execute, run, report or export");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

const invoked = process.argv[1] ? (() => { try { return fs.realpathSync(process.argv[1]); } catch { return path.resolve(process.argv[1]); } })() : null;
if (invoked && invoked === fs.realpathSync(fileURLToPath(import.meta.url))) await main();
