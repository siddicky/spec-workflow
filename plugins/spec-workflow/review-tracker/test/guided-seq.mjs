import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MUTATION_OPS, Pool, classOf, makeRand, mutateTape, parseRunOutput, shrinkTape, supportsTape } from "./guided-core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(temporary, file);
};
const number = (value, fallback, name, min = 0) => {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`invalid ${name}`);
  return n;
};

export async function guidedRun(options) {
  const arm = options.arm ?? "guided";
  if (!["guided", "seeded"].includes(arm)) throw new Error("--arm must be guided or seeded");
  for (const name of ["server", "clean-server", "work", "seed", "budget-calls"]) if (!options[name]) throw new Error(`--${name} is required`);
  const seed = number(options.seed, 0, "seed");
  const budget = number(options["budget-calls"], 0, "budget-calls", 1);
  const initial = number(options.initial, 8, "initial", 1);
  const rare = number(options.rare, 2, "rare");
  const timeout = number(options["seq-timeout-sec"], 60, "seq-timeout-sec", 1);
  const shrinkLimit = number(options["shrink-candidates"], 100, "shrink-candidates");
  const server = path.resolve(options.server);
  const clean = path.resolve(options["clean-server"]);
  const implSeq = path.resolve(options["impl-seq"] ?? path.join(here, "impl-seq.mjs"));
  const work = path.resolve(options.work);
  fs.mkdirSync(work, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(work, "guided-"));
  const output = path.resolve(options.out ?? path.join(work, "result.json"));
  const counterDir = path.resolve(options["counterexample-dir"] ?? path.join(work, "counterexamples"));
  const pool = new Pool({ rare });
  const start = Date.now();
  const result = { arm, seed, budget, spent_calls: 0, overrun: 0, shrink_calls: 0, check_calls: 0, sequences: 0, pool_initial: 0,
    pool_sha256: [], coverage: { rounds: [], transitions: {}, rare: [], classes: { cover: {}, calls: {} } },
    children: [], detection: null, counterexample: null, infra: null };
  const addCounts = (counts, more) => {
    for (const [key, n] of Object.entries(more)) counts[key] = (Object.hasOwn(counts, key) ? counts[key] : 0) + n;
  };
  const save = () => {
    result.overrun = Math.max(0, result.spent_calls - budget);
    result.wall_sec = (Date.now() - start) / 1000;
    write(output, result);
  };
  const child = ({ phase, source = server, jobSeed, tape, parent = null, op = null }) => {
    const index = result.children.length;
    const dir = path.join(scratch, String(index));
    fs.mkdirSync(dir);
    const stored = tape ? path.join(dir, "tape.json") : null;
    const recordTapes = path.join(dir, "tapes");
    if (stored) write(stored, { gen: 2, seed: jobSeed, tape });
    const env = { ...process.env, REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: path.join(dir, "state"),
      REVIEW_TRACKER_COMPANION_ROOT: path.join(here, "../companions"), SPEC_RALPH_SERVER_ROOT: path.join(here, ".."), SEQ_TRACE: "1" };
    delete env.NODE_TEST_CONTEXT;
    delete env.SPEC_RALPH_EXECUTOR_CMD;
    const preload = env.S08_FS_TRACE ? ["--import", path.join(here, "helpers/s08-fs-trace.mjs")] : [];
    const argv = [...preload, implSeq, "--server", source, "--work", path.join(dir, "work"), "--mode", "inproc", "--gen", "2",
      ...(stored ? ["--tape", stored] : ["--seeds", String(jobSeed), "--record-tapes", recordTapes]), "--trans", "--no-shrink"];
    const run = spawnSync(process.execPath, argv,
    { encoding: "utf8", timeout: timeout * 1000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024, env });
    const parsed = parseRunOutput(run.stdout ?? "");
    const summaryOk = Number.isSafeInteger(parsed.summary?.calls) && parsed.summary.calls >= 0;
    const calls = summaryOk ? parsed.summary.calls : 0;
    const row = { index, phase, argv, ...(tape ? { tape_sha256: hash(JSON.stringify(tape)) } : { seed: jobSeed }), calls,
      probed: parsed.summary?.probed ?? null, exit: run.status, timed_out: run.error?.code === "ETIMEDOUT", summary_ok: summaryOk, parent, op };
    result.children.push(row);
    if (phase === "search") { result.spent_calls += calls; result.sequences++; }
    if (phase === "check") result.check_calls += calls;
    if (phase === "shrink") result.shrink_calls += calls;
    const error = run.error?.code === "ETIMEDOUT" ? "timeout" : run.error ? run.error.message : ![0, 1].includes(run.status) ? `unexpected exit ${run.status}`
      : !summaryOk ? "missing or malformed SUMMARY"
      : run.status === 1 && !parsed.fail ? "failed child has no failing sequence"
      : run.status === 0 && parsed.fail ? "a failing sequence exited zero" : null;
    return { ...parsed, ...row, callClasses: parsed.calls, error, tapeFile: stored ?? parsed.counterexample ?? path.join(recordTapes, `inproc-${jobSeed}.json`) };
  };
  const infra = (index, reason) => {
    result.infra = { child_index: index, reason };
    save();
    return { exit: 3, result };
  };
  while (result.spent_calls < budget) {
    const index = result.coverage.rounds.length;
    const roundSeed = Number.parseInt(hash(`${seed}:${index}`).slice(-8), 16);
    const rand = makeRand(roundSeed);
    const parent = arm === "guided" && index >= initial ? pool.parent() : null;
    const ops = Object.keys(MUTATION_OPS);
    const op = parent ? ops[Math.floor(rand() / 0x100000000 * ops.length)] : null;
    const tape = parent ? mutateTape(op, parent.tape, rand, pool.entries.map((entry) => entry.tape)) : null;
    const jobSeed = parent?.seed ?? seed + index + 1;
    const run = child({ phase: "search", jobSeed, tape, parent: parent?.index, op });
    if (run.error || (!run.fail && !run.calls)) return infra(run.index, run.error ?? "search child spent zero calls");
    let input;
    try { input = JSON.parse(fs.readFileSync(run.tapeFile, "utf8")).tape; } catch {}
    if (!supportsTape(input)) return infra(run.index, "search child did not produce an executable tape");
    const fields = { index, seed: jobSeed, tape_file: run.tapeFile, tape_sha256: hash(JSON.stringify(input)) };
    const guidance = pool.observe(input, run.trans, fields);
    result.coverage.rounds.push({ ...fields, phase: tape ? "mutation" : "seed", parent: parent?.index ?? null,
      parent_file: parent?.tape_file ?? null, op, round_seed: roundSeed, keys: run.trans, ...guidance });
    result.coverage.transitions = guidance.counts;
    result.coverage.rare = guidance.rare;
    addCounts(result.coverage.classes.cover, run.cover);
    addCounts(result.coverage.classes.calls, run.callClasses);
    result.pool_sha256 = pool.entries.map((entry) => entry.tape_sha256);
    if (!run.fail) continue;
    const message = run.fail.message;
    const cls = classOf(message);
    if (/^(driver error|server wrote to stderr)/.test(message)) {
      result.coverage.classes.partial = true;
      const freshRoot = path.join(scratch, "fresh");
      const fresh = path.join(freshRoot, "server");
      const copyOptions = { recursive: true, verbatimSymlinks: true, filter: (file) => path.basename(file) !== "node_modules" };
      fs.cpSync(server, fresh, copyOptions);
      const bin = path.resolve(server, "../bin");
      if (fs.existsSync(bin)) fs.cpSync(bin, path.join(freshRoot, "bin"), copyOptions);
      const modules = path.join(server, "node_modules");
      if (fs.existsSync(modules)) fs.symlinkSync(fs.realpathSync(modules), path.join(fresh, "node_modules"));
      const repeated = child({ phase: "check", source: fresh, jobSeed, tape: input });
      const control = child({ phase: "check", source: clean, jobSeed, tape: input });
      if (repeated.error || !repeated.fail || classOf(repeated.fail.message) !== cls || control.error || control.exit !== 0)
        return infra(run.index, "driver failure did not repeat only on the mutated server");
    }
    result.detection = { index, tape_file: run.tapeFile, message, class: cls, calls: run.calls, probed: run.probed };
    save();
    const shrunk = await shrinkTape(input, cls, run.cost, async (candidate) => {
      const replay = child({ phase: "shrink", jobSeed, tape: candidate });
      if (replay.error) { result.shrink_infra = { child_index: replay.index, reason: replay.error }; return { fail: null }; }
      return replay;
    }, { maxCandidates: shrinkLimit });
    const original = { tape: input, class: cls, calls: run.cost, message };
    result.counterexample = path.join(counterDir, `guided-${seed}.json`);
    write(result.counterexample, { gen: 2, seed: jobSeed, tape: shrunk.best?.tape ?? input, trace: shrunk.best?.trace ?? run.trace, note: message,
      class: cls, original, shrunk: shrunk.best });
    break;
  }
  if (options["save-corpus"]) write(path.resolve(options["save-corpus"]), { gen: 2, seed, budget, tapes: pool.entries.map(({ tape, keys }) => ({ tape, keys })) });
  save();
  return { exit: result.detection ? 1 : 0, result };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const keys = ["server", "clean-server", "work", "seed", "budget-calls", "arm", "initial", "rare", "seq-timeout-sec", "shrink-candidates", "impl-seq", "out", "counterexample-dir", "save-corpus"];
    const { values } = parseArgs({ options: Object.fromEntries(keys.map((key) => [key, { type: "string" }])) });
    process.exitCode = (await guidedRun(values)).exit;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 3;
  }
}
