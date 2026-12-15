#!/usr/bin/env node
// Measures what the property suites add, on mutants they were not tuned on (not part of run-all.sh: it takes minutes).
// Each mutant is applied to a full copy of the tracker (bin/, server/, companions/ and test/, node_modules linked), so the
// example suites, which import the tracker by relative path, run against the mutant too. Arms:
//   A  the suites as they were before the property work (main at 4c6a4fb): impl-seq generator 1 with the old driver and
//      invariants on seeds 1..400; the example suites of the file the mutant changes (every test file that imports it)
//   B  A plus the property suites: impl-seq generators 1 and 2 with the new invariants on seeds 1..400 (and a second
//      range, 1001..1400, as another seed set), zero-test-property, preflight-generation-model, companion-protocol
//   C  B after a generator-improvement pass tuned on the tuning mutants only: not run here (see the report)
// Corpus replay is off (the arms see fresh seeds only). A clean copy runs every arm first: a failure there is a false
// positive. Results per mutant and arm: killed, survived or error (a crash at load, a driver error), with the seconds
// the arm took and, for impl-seq, the first seed that failed.
// usage: node explore-bench.mjs <mutants-dir> [--out <report.json>] [--base 4c6a4fb]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..", "..");
const REPO = spawnSync("git", ["-C", RT, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const MUT_DIR = path.resolve(process.argv[2] ?? "");
const OUT = arg("out", null);
const BASE = arg("base", "4c6a4fb");
if (!process.argv[2]) { console.error("usage: explore-bench.mjs <mutants-dir> [--out <file>] [--base <commit>]"); process.exit(2); }
const rel = path.relative(REPO, RT);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-bench-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));

function copyTracker(name) {
  const dir = path.join(root, name);
  for (const d of ["bin", "companions"]) fs.cpSync(path.join(RT, d), path.join(dir, d), { recursive: true });
  for (const d of ["server", "test"]) {
    fs.cpSync(path.join(RT, d), path.join(dir, d), { recursive: true, filter: (src) => !src.includes(`${path.sep}node_modules`) && !src.includes(`${path.sep}bench`) });
    if (fs.existsSync(path.join(RT, d, "node_modules"))) fs.symlinkSync(path.join(RT, d, "node_modules"), path.join(dir, d, "node_modules"));
  }
  // arm A's impl-seq driver and invariants, as they were at BASE
  fs.mkdirSync(path.join(dir, "test-a"));
  for (const f of ["impl-seq.mjs", "impl-invariants.mjs"]) fs.writeFileSync(path.join(dir, "test-a", f), spawnSync("git", ["-C", REPO, "show", `${BASE}:${rel}/test/${f}`], { encoding: "utf8", maxBuffer: 64 << 20 }).stdout);
  return dir;
}
const apply = (dir, m) => {
  const file = path.join(dir, m.file);
  const text = fs.readFileSync(file, "utf8");
  if (text.split(m.find).length !== 2) return "find does not match exactly once";
  fs.writeFileSync(file, text.replace(m.find, () => m.replace));
  return null;
};

const seq = (dir, driver, gens, ranges) => {
  const t0 = Date.now();
  let killed = false, error = null, first = null;
  for (const g of gens) for (const [from, count] of ranges) {
    const state = path.join(dir, `state-${g}-${from}`);
    fs.mkdirSync(state, { recursive: true });
    const env = { ...process.env, REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: state, REVIEW_TRACKER_COMPANION_ROOT: path.join(dir, "companions"), SPEC_RALPH_SERVER_ROOT: dir };
    delete env.SPEC_RALPH_EXECUTOR_CMD;
    const args = [path.join(dir, driver), "--server", path.join(dir, "server"), "--work", path.join(dir, `work-${g}-${from}`), "--mode", "inproc", "--from", String(from), "--count", String(count)];
    if (driver.startsWith("test/")) args.push("--gen", String(g), "--no-shrink");
    const r = spawnSync(process.execPath, args, { encoding: "utf8", env, maxBuffer: 256 << 20 });
    const out = r.stdout + r.stderr;
    if (!/^SUMMARY /m.test(out)) { error = `no SUMMARY: ${out.slice(-200)}`; continue; }
    const fails = [...out.matchAll(/^FAIL: inproc sequence seed (\d+).*\n {2}(.*)$/gm)];
    const real = fails.filter((f) => !f[2].startsWith("driver error"));
    if (fails.length && !real.length) error ??= `driver error: ${fails[0][2].slice(0, 160)}`;
    if (real.length) { killed = true; const s = Number(real[0][1]); first = first === null ? `gen ${g} seed ${s}` : first; }
  }
  return { result: killed ? "killed" : error ? "error" : "survived", seconds: (Date.now() - t0) / 1000, first, error };
};
const nodeTests = (dir, files) => {
  const t0 = Date.now();
  if (!files.length) return { result: "not run", seconds: 0 };
  const env = { ...process.env, RT_TRACKER_ROOT: dir };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files.map((f) => path.join(dir, "test", f))], { encoding: "utf8", env, cwd: dir, maxBuffer: 256 << 20 });
  const out = r.stdout + r.stderr;
  const tests = Number(out.match(/^# tests (\d+)$/m)?.[1] ?? 0), failed = Number(out.match(/^# fail (\d+)$/m)?.[1] ?? 0);
  const loadError = /SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export/.test(out);
  return { result: !tests ? "error" : failed ? (loadError ? "error" : "killed") : "survived", seconds: (Date.now() - t0) / 1000, first: out.match(/^not ok \d+ - (.*)$/m)?.[1] ?? null };
};
// the example suites of a file: every test file (not a property suite) that imports it
const PROPERTY = new Set(["zero-test-property.test.mjs", "preflight-generation-model.test.mjs", "companion-protocol.test.mjs"]);
const examplesOf = (file) => fs.readdirSync(path.join(RT, "test")).filter((f) => f.endsWith(".test.mjs") && !PROPERTY.has(f) && fs.readFileSync(path.join(RT, "test", f), "utf8").includes(path.basename(file)));
const propertyOf = (file) => (file === "bin/check-delta.mjs" ? ["zero-test-property.test.mjs"] : file === "server/environment.mjs" ? ["preflight-generation-model.test.mjs"] : file.startsWith("companions/") ? ["companion-protocol.test.mjs"] : []);

const combine = (...parts) => {
  const ran = parts.filter((p) => p.result !== "not run");
  return { result: ran.some((p) => p.result === "killed") ? "killed" : ran.some((p) => p.result === "error") ? "error" : ran.length ? "survived" : "not run", seconds: Math.round(parts.reduce((n, p) => n + p.seconds, 0) * 10) / 10, first: parts.find((p) => p.result === "killed")?.first ?? null, parts };
};
function arms(dir, file) {
  const isImpl = file === "server/impl.mjs";
  const a = combine(isImpl ? seq(dir, "test-a/impl-seq.mjs", [1], [[1, 400]]) : { result: "not run", seconds: 0 }, nodeTests(dir, isImpl ? [] : examplesOf(file)));
  const b1 = isImpl ? seq(dir, "test/impl-seq.mjs", [1, 2], [[1, 400]]) : { result: "not run", seconds: 0 };
  const b = combine(a, b1, nodeTests(dir, propertyOf(file)));
  const b2 = isImpl ? seq(dir, "test/impl-seq.mjs", [1, 2], [[1001, 400]]) : null;
  return { A: a, B: b, B_seeds_1001: b2 };
}

const mutants = fs.readdirSync(MUT_DIR).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(MUT_DIR, f), "utf8")));
const files = [...new Set(mutants.map((m) => m.file))];
const clean = copyTracker("clean");
const control = Object.fromEntries(files.map((f) => [f, arms(clean, f)]));
for (const [f, r] of Object.entries(control)) console.log(`CLEAN ${f}: A ${r.A.result} (${r.A.seconds} s), B ${r.B.result} (${r.B.seconds} s)${r.B_seeds_1001 ? `, B seeds 1001.. ${r.B_seeds_1001.result}` : ""}`);
const rows = [];
for (const m of mutants) {
  const dir = copyTracker(m.id);
  const bad = apply(dir, m);
  const r = bad ? { A: { result: "error", seconds: 0 }, B: { result: "error", seconds: 0 }, error: bad } : arms(dir, m.file);
  rows.push({ id: m.id, file: m.file, note: m.note, A: r.A.result, B: r.B.result, B_seeds_1001: r.B_seeds_1001?.result ?? null, A_seconds: r.A.seconds, B_seconds: r.B.seconds, A_first: r.A.first ?? null, B_first: r.B.first ?? null });
  console.log(`MUTANT ${m.id}: A ${r.A.result}${r.A.first ? ` (${r.A.first})` : ""}, B ${r.B.result}${r.B.first ? ` (${r.B.first})` : ""}${r.B_seeds_1001 ? `, B seeds 1001.. ${r.B_seeds_1001.result}` : ""}`);
  fs.rmSync(dir, { recursive: true, force: true });
}
const count = (arm, res) => rows.filter((r) => r[arm] === res).length;
const summary = {
  mutants: rows.length,
  A: { killed: count("A", "killed"), survived: count("A", "survived"), error: count("A", "error") },
  B: { killed: count("B", "killed"), survived: count("B", "survived"), error: count("B", "error") },
  killed_by_B_only: rows.filter((r) => r.B === "killed" && r.A !== "killed").map((r) => r.id),
  killed_by_A_only: rows.filter((r) => r.A === "killed" && r.B !== "killed").map((r) => r.id),
  false_positives_on_clean: Object.entries(control).filter(([, r]) => r.A.result === "killed" || r.B.result === "killed" || r.B_seeds_1001?.result === "killed").map(([f]) => f),
  C: "not run: the tuning already folded into B (generator 2's pause and retired-lane calls were added because tuning mutants survived)",
};
console.log(`SUMMARY ${JSON.stringify(summary)}`);
if (OUT) fs.writeFileSync(OUT, `${JSON.stringify({ base: BASE, control, rows, summary }, null, 2)}\n`);
