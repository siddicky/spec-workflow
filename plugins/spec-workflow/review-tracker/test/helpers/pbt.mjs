// Shared support for the property-based suites (fast-check). Every property in every suite runs through `runProperty`; no test
// calls fc.assert or fc.check itself (zero-test-property.test.mjs checks that).
//
// R-env (pinned environment). Every suite runs on a pinned seed and run count, so run-all.sh is deterministic. The environment
// can change that only in the ways below, and anything else throws, naming the variable:
//   RT_PBT_RUNS       a positive integer: the run count of every property (exploration: RT_PBT_SEED=$RANDOM RT_PBT_RUNS=5000)
//   RT_PBT_SEED       an integer: the seed of every property
//   RT_PBT_PATH       a fast-check replay path ("12:0:3"): replay one counterexample; only with RT_PBT_SEED
//   RT_PBT_NO_SHRINK  1: stop at the first failure (endOnFailure); only with RT_PBT_SEED
//   RT_PBT_PROPERTY   a property name: register only that property; only with RT_PBT_SEED
//   RT_TRACKER_ROOT   another copy of the tracker (bin/ and server/), honoured only together with RT_ALLOW_TRACKER_ROOT=1 and
//                     only for a private copy this process made with makeTrackerCopy: a directory under os.tmpdir() holding the
//                     file `.rt-tracker-copy`, registered by its real path, device and inode and by a random token kept in memory
//                     and written into the marker, so a directory that replaced it at the same path is refused, marked or not. Any other value, such as a
//                     developer's other git checkout, throws.
//   RT_TRACKER_COPY_HANDOFF  how a fresh child process (which has no memory of its parent's registration) is given a copy: the parent
//                     passes handoffEnv(copy), JSON of the copy's real path, device, inode and token. The child accepts RT_TRACKER_ROOT only
//                     when its real path, device, inode and the token in the copy's `.s01-private-copy` file all match the variable.
//                     Without the variable, a directory this process did not make itself is refused.
// A failing property prints one line, `PBT-REPLAY {"property":…,"seed":…,"path":…,"counterexample":…}`, which holds what a fresh
// process needs to replay it (RT_PBT_SEED, RT_PBT_PATH, RT_PBT_PROPERTY). A property that gives a `classOf` also gets `class` (the
// class of the printed counterexample) and `firstClass` (the class of the first failure, which a shrink keeps) in that line; both come
// from `classOf`, the run model the suite passes, never from the code under test.
//
// R-child (count rules). A property counts the cases its predicate evaluated, with one rule per run mode:
//   a passing full run evaluates exactly its run count;
//   a failing run evaluates at least one case and reports a counterexample (fast-check stops early and shrinks);
//   a saved-path replay (RT_PBT_PATH) evaluates the saved case once, whether it still fails or has healed; with shrinking off a
//   failing replay evaluates exactly that one case.
// A run that breaks its rule throws, so a property that evaluated nothing cannot pass.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import fc from "fast-check";

export { fc };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_TRACKER_ROOT = path.resolve(HERE, "..", "..");
export const COPY_MARKER = ".rt-tracker-copy";
// The parent-to-child handoff of a private copy: the file the parent writes into the copy ({token, dev, ino}) and the one environment
// variable that carries the same values to a fresh child process ({root, dev, ino, token}, JSON).
export const HANDOFF_FILE = ".s01-private-copy";
export const HANDOFF_ENV = "RT_TRACKER_COPY_HANDOFF";

const bad = (name, value, why) => new Error(`${name}=${JSON.stringify(value)}: ${why}`);

// Reads and validates the RT_PBT_* and RT_TRACKER_ROOT variables of `env`. Pure apart from reading the file system for the marker.
export function readPbtEnv(env = process.env) {
  const has = (name) => env[name] !== undefined;
  const cfg = { seed: undefined, runs: undefined, path: undefined, noShrink: false, property: undefined, trackerRoot: DEFAULT_TRACKER_ROOT };
  if (has("RT_PBT_RUNS")) {
    const v = env.RT_PBT_RUNS;
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < 1) throw bad("RT_PBT_RUNS", v, "must be a positive integer");
    cfg.runs = Number(v);
  }
  if (has("RT_PBT_SEED")) {
    const v = env.RT_PBT_SEED;
    if (!/^-?\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw bad("RT_PBT_SEED", v, "must be an integer");
    cfg.seed = Number(v);
  }
  const needSeed = (name) => { if (cfg.seed === undefined) throw bad(name, env[name], "is accepted only together with RT_PBT_SEED"); };
  if (has("RT_PBT_PATH")) {
    const v = env.RT_PBT_PATH;
    if (!/^\d+(?::\d+)*$/.test(v)) throw bad("RT_PBT_PATH", v, "must be a fast-check replay path such as 12:0:3");
    needSeed("RT_PBT_PATH");
    cfg.path = v;
  }
  if (has("RT_PBT_NO_SHRINK")) {
    const v = env.RT_PBT_NO_SHRINK;
    if (v !== "0" && v !== "1") throw bad("RT_PBT_NO_SHRINK", v, "must be 1 (or 0)");
    if (v === "1") { needSeed("RT_PBT_NO_SHRINK"); cfg.noShrink = true; }
  }
  if (has("RT_PBT_PROPERTY")) {
    const v = env.RT_PBT_PROPERTY;
    if (v === "") throw bad("RT_PBT_PROPERTY", v, "must name a property");
    needSeed("RT_PBT_PROPERTY");
    cfg.property = v;
  }
  cfg.trackerRoot = trackerRootOf(env);
  return cfg;
}

// The tracker root `env` selects: this checkout's, or (only with RT_ALLOW_TRACKER_ROOT=1) a private copy this process registered.
function trackerRootOf(env) {
  if (env.RT_TRACKER_ROOT === undefined) return DEFAULT_TRACKER_ROOT;
  const v = env.RT_TRACKER_ROOT;
  if (env.RT_ALLOW_TRACKER_ROOT !== "1") throw bad("RT_TRACKER_ROOT", v, "is honoured only together with RT_ALLOW_TRACKER_ROOT=1");
  return privateCopy("RT_TRACKER_ROOT", v, env);
}

// Every private tracker copy this process made, by real path. The registration is bound to the directory itself, not to its path: it
// holds the directory's device and inode and a random token that makeTrackerCopy wrote into the marker and keeps only in memory. A
// directory made any other way (a marked checkout under the temp dir, another process's copy, a marker written by hand) is not
// registered, and neither is a directory that replaced a registered one at the same path (a different inode, and no token).
const MADE_HERE = new Map();

// Makes a private tracker copy directory under os.tmpdir() (empty apart from the marker), records its real path, device, inode and token
// and returns the real path.
export function makeTrackerCopy(prefix = "rt-tracker-copy-") {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix)));
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(dir, COPY_MARKER), token);
  const { dev, ino } = fs.statSync(dir);
  fs.writeFileSync(path.join(dir, HANDOFF_FILE), JSON.stringify({ token, dev, ino }));
  MADE_HERE.set(dir, { dev, ino, token });
  return dir;
}

// The value of HANDOFF_ENV that hands the private copy `dir` (one this process made, still genuine) to a child process. Throws for any other directory.
export function handoffEnv(dir) {
  const root = privateCopy("handoffEnv", dir, {});
  const { dev, ino, token } = MADE_HERE.get(root);
  return JSON.stringify({ root, dev, ino, token });
}

// whether `root` is the copy that the handoff in `env` names: same real path, device and inode, and a regular handoff file holding the same token
function handedOver(root, env) {
  let h;
  try { h = JSON.parse(env[HANDOFF_ENV]); } catch { return false; }
  if (!h || typeof h.token !== "string" || h.token.length < 32 || h.root !== root || !Number.isSafeInteger(h.dev) || !Number.isSafeInteger(h.ino)) return false;
  try {
    const dir = fs.statSync(root), file = fs.lstatSync(path.join(root, HANDOFF_FILE));
    if (!dir.isDirectory() || dir.dev !== h.dev || dir.ino !== h.ino || !file.isFile()) return false;
    const saved = JSON.parse(fs.readFileSync(path.join(root, HANDOFF_FILE), "utf8"));
    return saved.token === h.token && saved.dev === h.dev && saved.ino === h.ino;
  } catch { return false; }
}

// the real path of a private tracker copy: the very directory this process made with makeTrackerCopy (same real path, device and inode),
// still under os.tmpdir() and still holding the marker file with the token it was made with
function privateCopy(name, value, env = process.env) {
  let root, tmp;
  try { root = fs.realpathSync(path.resolve(value)); tmp = fs.realpathSync(os.tmpdir()); } catch { throw bad(name, value, "is not a directory"); }
  const inside = root !== tmp && root.startsWith(tmp + path.sep);
  const made = MADE_HERE.get(root);
  let genuine = false;
  try {
    const dir = fs.statSync(root), marker = fs.lstatSync(path.join(root, COPY_MARKER));
    genuine = Boolean(made) && dir.isDirectory() && dir.dev === made.dev && dir.ino === made.ino
      && marker.isFile() && fs.readFileSync(path.join(root, COPY_MARKER), "utf8") === made.token;
  } catch {}
  if (inside && !genuine && !made) genuine = handedOver(root, env);
  if (!inside || !genuine) throw bad(name, value, `must be a private tracker copy made by this process (makeTrackerCopy): the directory it made under ${tmp} holding ${COPY_MARKER}`);
  return root;
}

const CONFIG = readPbtEnv(process.env);
const PINNED = readPbtEnv({});

// The tracker root at the time of the call. The environment and the registry of private copies can change after this module loads (a
// copy is registered with makeTrackerCopy, then RT_TRACKER_ROOT and RT_ALLOW_TRACKER_ROOT are set), so it is read here every time and
// never kept; only a registered private copy is accepted, anything else throws.
export const trackerRoot = (env = process.env) => trackerRootOf(env);

// import a module of the tracker under test by its path relative to the tracker root ("bin/check-delta.mjs")
export const importRT = (rel) => import(pathToFileURL(path.join(trackerRoot(), rel)).href);

// Whether `name` is registered in this process: all of them, or only RT_PBT_PROPERTY's.
export const selected = (name, cfg = CONFIG) => cfg.property === undefined || cfg.property === name;

// The seed a property without an explicit one uses: a fixed hash of its name.
const seedOf = (name) => [...name].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261) & 0x7fffffff;

// Wraps a predicate so that fast-check's shrinker cannot move to a different failure: it records the class of the first failure
// and treats any later candidate whose class differs as a pass. `classOf` takes the predicate's arguments and returns a string.
// The predicate fails by returning false or throwing; the wrapper fails the same way.
export function classPreserving(property, classOf) {
  let first;
  const wrapped = (...args) => {
    let failure = null;
    try { if (property(...args) === false) failure = { error: null }; } catch (error) { failure = { error }; }
    if (!failure) return true;
    const cls = classOf(...args);
    if (first === undefined) first = cls;
    else if (cls !== first) return true;
    if (failure.error) throw failure.error;
    return false;
  };
  Object.defineProperty(wrapped, "firstClass", { get: () => first });
  return wrapped;
}

// Runs one property and returns what happened, without printing or throwing for a failing property. It throws for a broken count rule.
function check(name, arb, predicate, { classOf, seed, numRuns = 100 } = {}, cfg = CONFIG) {
  const eff = {
    seed: cfg.seed ?? seed ?? seedOf(name),
    // a saved-path replay runs the one saved case: fast-check starts at the path's run and, without a limit, goes on to later runs
    numRuns: cfg.path ? 1 : (cfg.runs ?? numRuns),
    path: cfg.path,
    noShrink: cfg.noShrink,
  };
  let evaluated = 0;
  const judged = classOf ? classPreserving(predicate, classOf) : predicate;
  // A replay path with ":" in it makes fast-check go on through the saved case's later sibling candidates when the saved case passes
  // (numRuns does not limit them). The saved case is the first one evaluated: if it passes, the case has healed and nothing else is run.
  const replay = eff.path !== undefined;
  let healed = false;
  const property = fc.property(arb, (value) => {
    if (healed) return true;
    evaluated++;
    const ok = judged(value);
    if (replay && evaluated === 1 && ok !== false) healed = true;
    return ok;
  });
  const run = fc.check(property, { seed: eff.seed, numRuns: eff.numRuns, endOnFailure: eff.noShrink, ...(eff.path ? { path: eff.path } : {}) });
  const replayNoShrink = eff.path !== undefined && eff.noShrink;
  if (run.failed) {
    if (evaluated < 1 || !run.counterexample) throw new Error(`property ${name}: a failing run must evaluate a case and report a counterexample (evaluated ${evaluated})`);
    if (replayNoShrink && evaluated !== 1) throw new Error(`property ${name}: a saved-path replay with shrinking off must evaluate exactly one case (evaluated ${evaluated})`);
  } else if (eff.path) {
    if (evaluated !== 1) throw new Error(`property ${name}: a saved-path replay must evaluate exactly one case (evaluated ${evaluated})`);
  } else if (evaluated !== eff.numRuns) {
    throw new Error(`property ${name}: a passing run must evaluate exactly its run count ${eff.numRuns} (evaluated ${evaluated})`);
  }
  return {
    name, failed: run.failed, evaluated, seed: eff.seed, numRuns: eff.numRuns, shrunk: run.numShrinks ?? 0,
    path: run.counterexamplePath ?? null, counterexample: run.counterexample ? run.counterexample[0] : undefined,
    error: run.errorInstance ?? null, firstClass: judged.firstClass,
    class: classOf && run.counterexample ? classOf(run.counterexample[0]) : undefined,
  };
}

// The one runner every property goes through. `arb` is one fast-check arbitrary; `predicate(value)` fails by returning false or
// throwing; `classOf(value)` is the failure class (see classPreserving). On a failure it prints the PBT-REPLAY line and throws.
// Options: seed and numRuns (the property's pinned defaults, overridden by the environment), and
//   expectFailure  a negative control: the property must fail, nothing is printed for it
//   context        UNSELECTED for a calibration of the runner itself (a run that is not a property under test)
// A control and a calibration never inherit the environment: they run on the pinned configuration (no RT_PBT_* variable applies, so a
// replay selection such as RT_PBT_PROPERTY/RT_PBT_PATH cannot select, fail or reshape them), print no PBT-REPLAY line, and are never
// subject to `selected`.
export const UNSELECTED = Object.freeze({ unselected: true });
// Receipts: runProperty itself records every run it completes (before it prints or throws for a failing property), under the name it was
// called with. kind is "property" (a property under test), "control" (expectFailure) or "calibration" (UNSELECTED). A suite that must
// prove its properties went through the runner reads these, never its own bookkeeping: a property that evaluates its predicate any
// other way leaves no receipt. A run that breaks a count rule throws before it is recorded.
export const RECEIPTS = [];
export const receiptsOf = (name) => RECEIPTS.filter((r) => r.name === name);
export function runProperty(name, arb, predicate, options = {}) {
  const { context, expectFailure, ...rest } = options;
  const control = expectFailure === true;
  const calibration = context === UNSELECTED;
  if (context !== undefined && !calibration) throw new Error(`property ${name}: unknown context (use UNSELECTED)`);
  if (!control && !calibration && !selected(name)) throw new Error(`property ${name} is not selected: RT_PBT_PROPERTY=${CONFIG.property}`);
  const result = check(name, arb, predicate, rest, control || calibration ? PINNED : CONFIG);
  RECEIPTS.push({ name, kind: control ? "control" : calibration ? "calibration" : "property", seed: result.seed, numRuns: result.numRuns, evaluated: result.evaluated, failed: result.failed, root: CONFIG.trackerRoot });
  if (control) {
    if (!result.failed) throw new Error(`control ${name} was expected to fail and held for all ${result.evaluated} cases`);
    return result;
  }
  if (!result.failed) return result;
  if (!calibration) console.log(`PBT-REPLAY ${JSON.stringify({ property: name, seed: result.seed, path: result.path, counterexample: result.counterexample, ...(result.class === undefined ? {} : { class: result.class, firstClass: result.firstClass }) })}`);
  const reason = result.error ? String(result.error.message ?? result.error).split("\n")[0] : "the predicate returned false";
  // pbtFailed tells a property that failed (its counterexample is printed) from one that broke a count rule or could not run
  throw Object.assign(new Error(`property ${name} failed after ${result.evaluated} cases (seed ${result.seed}, ${result.shrunk} shrinks): ${reason}`, { cause: result.error ?? undefined }), { pbtFailed: true });
}

// For the tests of this module: the same run against an explicit configuration, without printing.
export const checkWith = (cfg, name, arb, predicate, options) => check(name, arb, predicate, options, { ...readPbtEnv({}), ...cfg });
