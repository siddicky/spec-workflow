// Must-fail twins: does a criterion's check reject the plan's wrong answer? Each twin is a small file of exact replacements,
// applied alone to a throwaway worktree at the lane's committed head, and judged by comparing the test reports of a run
// without the edits (the control) and a run with them. The lane's own worktree is never written.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { applyDelta, checkResult, checkPassed, commandRunsFile, environmentReceipt } from "./check-delta.mjs";
import { InfraError, checkInputs, git, haltIfStopping, newCheckMissingTests, placeSecretFiles, runCheck, runCheckRow } from "./lane-iter.mjs";
import { identityOf, withIdentity } from "../server/check-identity.mjs";
import { readTestLines } from "../server/repro-evidence.mjs";
import { isTestPath } from "../server/test-paths.mjs";
import { readJUnit, twinRunner } from "../server/test-reports.mjs";

const MAX_FAILED_TESTS = 5;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

export class Refused extends Error {}
class Unchecked extends Error {}
export class NoWorktree extends Error {}

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const shellQuote = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

function gitBytes(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { maxBuffer: GIT_MAX_BUFFER });
  if (r.error || r.status !== 0) throw new InfraError(`git ${args.join(" ")}: ${r.error?.message ?? r.stderr.toString().trim()}`);
  return r.stdout;
}
const trackedAt = (cwd, rev) => gitBytes(cwd, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", rev]).toString("latin1").split("\0").filter(Boolean);
export const blobAt = (cwd, rev, rel) => gitBytes(cwd, ["cat-file", "blob", `${rev}:${rel}`]).toString("latin1");

// One latin1 character per byte, so a file that is not UTF-8 survives the edit unchanged.
const asBytes = (text) => Buffer.from(text, "utf8").toString("latin1");

function readTwinFile(file, row) {
  let raw;
  try {
    raw = fs.readFileSync(file);
  } catch (e) {
    throw new Refused(e.code === "ENOENT" ? `the twin file ${file} is missing` : `the twin file ${file} cannot be read (${e.code})`);
  }
  row.file_sha256 = sha256(raw);
  let twin;
  try {
    twin = JSON.parse(raw.toString("utf8"));
  } catch (e) {
    throw new Refused(`the twin file is not JSON: ${e.message}`);
  }
  if (!Array.isArray(twin?.edits) || !twin.edits.length) throw new Refused('the twin file has no edit in "edits"');
  const isEdit = (edit) => [edit?.file, edit?.before, edit?.after].every((text) => typeof text === "string");
  if (!twin.edits.every(isEdit)) throw new Refused("each edit needs the texts file, before and after");
  row.edits = twin.edits.map(({ file: target, before, after }) => ({ file: target, before, after }));
  if (row.edits.every((edit) => edit.before === edit.after)) throw new Refused("the twin file has no edit that changes something: before equals after");
  return row.edits;
}

function editedFiles(edits, contentOf) {
  const files = new Map();
  for (const [i, edit] of edits.entries()) {
    const rel = path.posix.normalize(edit.file);
    const text = files.get(rel) ?? contentOf(rel);
    const before = asBytes(edit.before);
    const at = before ? text.indexOf(before) : -1;
    if (at < 0) throw new Refused(`edit ${i + 1}: before is not found in ${rel}`);
    if (text.lastIndexOf(before) !== at) throw new Refused(`edit ${i + 1}: before is found more than once in ${rel}`);
    files.set(rel, text.slice(0, at) + asBytes(edit.after) + text.slice(at + before.length));
  }
  return files;
}

const CHECK_CONFIG_NAMES = [
  /^(?:package|composer)\.json$/, /(?:^|[.-])lock(?:b|file|\.json|\.ya?ml)?$/, /^npm-shrinkwrap\.json$/,
  /^(?:gnu)?makefile$/, /^\.?justfile$/, /^(?:pyproject|cargo)\.toml$/,
  /^(?:setup\.cfg|tox\.ini|\.?pytest\.ini|conftest\.py|go\.mod|go\.sum|\.rspec|rakefile|pom\.xml)$/,
  /^phpunit(?:\.dist)?\.xml(?:\.dist)?$/, /^\.mocharc\./, /^\.babelrc/, /^build\.gradle/, /.\.config\../, /^tsconfig.*\.json$/,
];
const saysHowChecksRun = (rel) => CHECK_CONFIG_NAMES.some((re) => re.test(path.posix.basename(rel).toLowerCase()));

const RUNS_THROUGH_SCRIPTS = /(?:^|[\s"'`(;&|/])(?:npm|pnpm|yarn|bun|g?make|just|composer)(?=$|[\s"'`;&|)])/;
const SCRIPT_MANIFEST = /(?:^|\/)(?:package|composer)\.json$/;
const RECIPE_FILE = /(?:^|\/)(?:(?:GNU)?[Mm]akefile|\.?[Jj]ustfile)$/;

const RECIPE_VARIABLE = /^(?:(?:export|override)\s+)*[\w.-]+\s*(?:::{0,2}|[?+!])?=/;
const RECIPE_EXPRESSION = /\{\{|\$[({][\w-]+\s/;

// The lines of a Makefile or justfile, as { line, knowsFolder }. A recipe that one shell runs as a whole is one line, since a `cd` in it lasts.
function recipeLines(text) {
  const oneShell = /^\.ONESHELL\s*:/m.test(text);
  const movesRecipes = /working-directory/.test(text);
  const lines = [];
  let body = null;
  const add = (line, isRecipe) => {
    const knowsFolder = !movesRecipes && !RECIPE_EXPRESSION.test(line) && (isRecipe || !RECIPE_VARIABLE.test(line));
    return lines[lines.push({ line, knowsFolder }) - 1];
  };
  for (const raw of text.replace(/\\\r?\n\s*/g, " ").split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.replace(/^\s+[@+-]*/, "");
    if (line === raw) {
      body = null;
      add(line, false);
    } else if (body) {
      body.line += `\n${line}`;
      body.knowsFolder &&= !RECIPE_EXPRESSION.test(line);
    } else {
      const added = add(line, true);
      if (oneShell || line.startsWith("#!")) body = added;
    }
  }
  return lines;
}

function scriptSources(cwd, rev, tracked) {
  const packageScripts = (text) => {
    try {
      return Object.values(JSON.parse(text)?.scripts ?? {}).flat().filter((line) => typeof line === "string");
    } catch {
      return [text];
    }
  };
  return tracked.filter((rel) => SCRIPT_MANIFEST.test(rel) || RECIPE_FILE.test(rel)).map((latin1) => {
    const file = Buffer.from(latin1, "latin1").toString("utf8");
    const text = Buffer.from(blobAt(cwd, rev, file), "latin1").toString("utf8");
    return { file, lines: SCRIPT_MANIFEST.test(file) ? packageScripts(text).map((line) => ({ line, knowsFolder: true })) : recipeLines(text) };
  });
}

function standsIn(text, rel) {
  const literal = rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${literal}(?![\\w-])`).test(text);
}

const FOLDER_OPTION = /(?:^|\s)(?:-[CF]|--(?:prefix|dir|cwd|directory|chdir|filter|workspace)|workspace)(?=[\s=]|$)/;
const RECIPES_ELSEWHERE = /(?:^|\s)(?:-[fd]|--(?:file|makefile|justfile|working-directory))/;

// Whether a command line that starts in `folder` (from the repo root, null when unknown) names `rel`. Where nothing tells for certain
// which folder a command runs in, the file's base name is enough.
function lineNames(line, folder, rel) {
  const name = path.posix.basename(rel);
  const unquoted = line.replace(/["'\\]/g, "");
  if (!unquoted.includes(name)) return false;
  if (folder === null || FOLDER_OPTION.test(line)) return standsIn(unquoted, name);
  return commandRunsFile(folder === "." ? line : `cd ${shellQuote(`./${folder}`)} || exit\n${line}`, rel);
}

function namedByScript({ file, lines }, rel, cmd) {
  const folder = path.posix.dirname(file);
  const fromFolder = path.posix.relative(folder, rel);
  const startsElsewhere = RECIPE_FILE.test(file) && RECIPES_ELSEWHERE.test(cmd);
  return lines.some(({ line, knowsFolder }) => standsIn(line, rel) || standsIn(line, fromFolder)
    || lineNames(line, knowsFolder && !startsElsewhere ? folder : null, rel));
}

function mayEdit(files, rel) {
  return (files ?? []).map((f) => path.posix.normalize(f).replace(/\/$/, "")).some((f) => f === "." || rel === f || rel.startsWith(`${f}/`));
}

export function editRules({ worktree, headSha, checks, setup, testGlobs }) {
  const commands = [...checks, ...setup.map((cmd) => ({ cmd }))];
  const inputs = new Set(checkInputs(worktree, headSha, commands).map((input) => input.path));
  let sources = null;
  const scripts = () => (sources ??= scriptSources(worktree, headSha, trackedAt(worktree, headSha)));
  return (twin, file) => {
    const refuse = (why) => { throw new Refused(`${file} ${why}`); };
    const rel = path.posix.normalize(file);
    if (path.isAbsolute(file)) refuse("is an absolute path");
    if (rel === "." || rel === ".." || rel.startsWith("../") || rel.includes("\0")) refuse("leaves the repo");
    if (rel.startsWith(".claude/")) refuse("lies under .claude/");
    if (isTestPath(rel, testGlobs)) refuse("is a test file");
    if (saysHowChecksRun(rel)) refuse("says how checks run");
    const [entry = ""] = gitBytes(worktree, ["ls-tree", "-z", "--full-tree", headSha, "--", rel]).toString("utf8").split("\0");
    const mode = entry.endsWith(`\t${rel}`) ? entry.split(" ")[0] : null;
    if (mode === "120000") refuse("is a symbolic link");
    if (mode !== "100644" && mode !== "100755") refuse("is not a regular file tracked at the lane's head");
    if (inputs.has(rel) || [...commands, twin].some(({ cmd }) => lineNames(cmd, ".", rel))) refuse("is named by a check or setup command");
    const script = RUNS_THROUGH_SCRIPTS.test(twin.cmd) ? scripts().find((source) => namedByScript(source, rel, twin.cmd)) : null;
    if (script) refuse(`stands in ${script.file}, which the check runs`);
    if (!mayEdit(twin.files, rel)) refuse("is not among the files this twin may edit");
  };
}

function removeTree(target) {
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isDirectory()) return fs.unlinkSync(target);
  if ((st.mode & 0o700) !== 0o700) fs.chmodSync(target, 0o700);
  for (const name of fs.readdirSync(target, { encoding: "buffer" })) removeTree(Buffer.concat([target, Buffer.from("/"), name]));
  fs.rmdirSync(target);
}

function throwawayWorktree({ repo, worktree, suffix, holds, headSha, setup, secretFiles, pathEnv, extraEnv, setupTimeoutSec, runDir, onStep }) {
  const dir = `${worktree}-${suffix}`;
  const at = (rel) => Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(rel, "latin1")]);
  let made = 0;
  let clean = null;

  const remove = () => {
    clean = null;
    removeTree(Buffer.from(dir));
    git(repo, ["worktree", "unlock", dir], null);
    git(repo, ["worktree", "prune"]);
  };

  // git run in a directory that lost its own .git file acts on the repository around it, which holds the operator's files
  const gitLink = () => fs.readFileSync(path.join(dir, ".git"), "utf8");
  const resetTracked = (link) => {
    if (gitLink() !== link) throw new InfraError(`${dir} is no longer its own worktree`);
    git(dir, ["-c", "core.hooksPath=/dev/null", "update-ref", "--no-deref", "HEAD", headSha]);
    git(dir, ["-c", "core.hooksPath=/dev/null", "reset", "-q", "--hard", headSha]);
  };

  // ctime is part of an entry's state because no program can set it back
  const untracked = (tracked) => {
    const entries = new Map();
    const visit = (parent) => {
      for (const name of fs.readdirSync(parent ? at(parent) : dir, { encoding: "latin1" })) {
        const rel = parent ? `${parent}/${name}` : name;
        if (rel === ".git") continue;
        const st = fs.lstatSync(at(rel), { bigint: true });
        const isDirectory = st.isDirectory();
        if (!tracked.has(rel)) entries.set(rel, isDirectory ? `dir ${st.mode} ${st.ino}` : `${st.mode} ${st.size} ${st.ino} ${st.ctimeNs}`);
        if (isDirectory) visit(rel);
      }
    };
    visit("");
    return entries;
  };

  const make = async () => {
    try {
      remove();
      onStep("create");
      git(repo, ["worktree", "add", "--force", "--force", "--detach", dir, headSha]);
      const link = gitLink();
      const tracked = new Set();
      for (const file of trackedAt(dir, headSha)) for (let p = file; !tracked.has(p) && p !== "."; p = path.posix.dirname(p)) tracked.add(p);
      placeSecretFiles(repo, dir, secretFiles);
      onStep("setup");
      made++;
      for (const [k, cmd] of setup.entries()) {
        const log = path.join(runDir, `setup-${made}-${k + 1}.log`);
        const run = await runCheck(cmd, { cwd: dir, pathEnv, extraEnv, timeoutSec: setupTimeoutSec, log });
        await haltIfStopping();
        if (run.exit !== 0 || run.timed_out) throw new InfraError(`setup command \`${cmd}\` ${run.timed_out ? "timed out" : `exited ${run.exit}`} (log ${log})`);
      }
      resetTracked(link);
      clean = { link, tracked, left: untracked(tracked) };
    } catch (e) {
      throw new NoWorktree(`the worktree for the ${holds} could not be made: ${e.message}`);
    }
  };

  const restored = () => {
    try {
      resetTracked(clean.link);
      const now = untracked(clean.tracked);
      for (const [rel, state] of clean.left) if (now.get(rel) !== state) return false;
      for (const rel of now.keys()) if (!clean.left.has(rel)) removeTree(at(rel));
      return true;
    } catch {
      return false;
    }
  };

  const ready = async () => {
    if (!clean) return make();
    onStep("restore");
    if (!restored()) await make();
  };

  return { dir, ready, remove, forget: () => { clean = null; } };
}

/**
 * Calls `use(tree)` with the worktree `<worktree>-<suffix>` at `headSha` and removes it again, also when the process exits.
 * `tree.ready()` makes it, or brings it back to the state after setup; it throws a NoWorktree when it cannot be made.
 * After `tree.forget()` the next `ready` makes it anew. `holds` names in a message what the worktree is for.
 */
export async function withThrowawayWorktree(options, use) {
  const tree = throwawayWorktree(options);
  const remove = () => {
    try {
      tree.remove();
    } catch (e) {
      process.stderr.write(`${options.suffix} worktree ${tree.dir} could not be removed: ${e.message}\n`);
    }
  };
  process.once("exit", remove);
  try {
    return await use(tree);
  } finally {
    remove();
    process.removeListener("exit", remove);
  }
}

function utf8Text(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Why a run of `runWithReport` says nothing about its tests, or null. */
export function runProblem(run) {
  if (run.timed_out) return "it timed out";
  if (run.exit === 126 || run.exit === 127) return `it could not start (exit ${run.exit})`;
  if (run.exit > 128) return `it was killed or ended abnormally (exit ${run.exit})`;
  return run.tests ? null : "it left no readable report that names its tests";
}

function tally(tests) {
  const byName = new Map();
  for (const { name, result, file_failure, unclear_suite, unknown_entry, unidentified } of tests) {
    const counts = byName.get(name) ?? { passed: 0, failed: 0, skipped: 0, error: 0, fileFailures: 0, unclear: 0, unknownEntries: 0, unidentified: 0, total: 0 };
    counts[result]++;
    counts.fileFailures += file_failure ? 1 : 0;
    counts.unclear += unclear_suite || unknown_entry || unidentified ? 1 : 0;
    counts.unknownEntries += unknown_entry ? 1 : 0;
    counts.unidentified += unidentified ? 1 : 0;
    counts.total++;
    byName.set(name, counts);
  }
  return byName;
}
const ranATest = (tests) => tests.some(({ result, file_failure, unidentified }) => (result === "passed" || result === "failed") && !file_failure && !unidentified);
const whyNoTest = (tests) => (tests.some(({ unidentified }) => unidentified) ? "its report does not say which test ran" : "it ran no test");
const countsAsPassed = (control, patched) => Boolean(control) && control.passed === control.total && control.total >= patched.total
  && !patched.fileFailures && !control.unclear && !patched.unclear;
const countsAsFailed = (control, patched) => Boolean(control) && control.failed >= patched.failed && !control.unclear && !patched.unclear;

/**
 * What the reports of a check's run without (`control`) and with (`patched`) wrong code say. `rejected` comes with `newlyFailed`, the
 * tests that passed without it and fail with it; the other outcomes come with a reason, in which `wrongCode` names the wrong code.
 * @returns {{outcome: "rejected"|"accepted"|"unchecked", reason?: string, newlyFailed?: [string, object][]}}
 */
export function judgePatched(control, patched, wrongCode = "the wrong answer") {
  const before = tally(control.tests);
  const failed = [...tally(patched.tests)].filter(([, counts]) => counts.failed > 0);
  if (patched.exit === 0) {
    if (ranATest(patched.tests)) return { outcome: "accepted", reason: `the check passes with ${wrongCode}` };
    return { outcome: "unchecked", reason: `the check exits 0 with ${wrongCode}, but ${whyNoTest(patched.tests)}` };
  }
  const newlyFailed = failed.filter(([name, counts]) => countsAsPassed(before.get(name), counts));
  if (newlyFailed.length) return { outcome: "rejected", newlyFailed };
  if (failed.length && failed.every(([name, counts]) => countsAsFailed(before.get(name), counts)))
    return { outcome: "accepted", reason: `every test that fails with ${wrongCode} also fails without it` };
  const [unplaced] = failed.find(([, counts]) => counts.unknownEntries) ?? [];
  const why = unplaced ? `the report does not say which test file ran the failed test: ${unplaced}`
    : failed.some(([, counts]) => counts.unidentified) ? "its report does not say which test failed"
    : failed.length ? `the failed test is new, skipped or unclear in the control run: ${failed[0][0]}`
    : patched.tests.some(({ result }) => result === "error") ? `no assertion failed, a test ended in an error: ${wrongCode} must make an assertion fail`
    : patched.fileFailures ? `a test file did not load and no test failed: ${wrongCode} must make an assertion fail`
    : "its report names no failed test";
  return { outcome: "unchecked", reason: `the check exits ${patched.exit} with ${wrongCode}, but ${why}` };
}

/** Those of the `newlyFailed` tests of a `judgePatched` that `again`, a later run without the wrong code, reports as passed. */
export function passedAgain(newlyFailed, again) {
  const counts = tally(again.tests);
  return newlyFailed.filter(([name, failed]) => countsAsPassed(counts.get(name), failed));
}

export const logOf = (logs, kind) => path.join(logs, `${kind}.log`);

/**
 * Runs `check` in `cwd` with a report that names its tests: `tests`, or null when no report can be read. The log is
 * `logOf(logs, kind)`, and the report lies beside it. `timeoutsFail` is the option of `nodeReportFlags`.
 */
export async function runWithReport(check, { cwd, logs, kind, pathEnv, extraEnv, timeoutSec, timeoutsFail = false }) {
  const runner = twinRunner(check.cmd);
  const report = path.join(logs, `${kind}.xml`);
  const cmd = runner.kind === "junit" ? [check.cmd.trimEnd(), ...runner.flags(report).map(shellQuote)].join(" ") : check.cmd;
  const nodeReport = runner.kind === "node" && { keepIn: path.join(logs, `${kind}-node-report`), testLines: true, timeoutsFail };
  const { report: lines, ...run } = await runCheckRow({ ...check, cmd }, { cwd, log: logOf(logs, kind), pathEnv, extraEnv, timeoutSec, nodeReport });
  await haltIfStopping();
  const realDir = path.join(fs.realpathSync(path.dirname(cwd)), path.basename(cwd));
  const fromRoot = (tests) => tests?.map(({ name, ...test }) => ({ name: name.replaceAll(`${realDir}/`, "").replaceAll(`${cwd}/`, ""), ...test }));
  if (runner.kind === "node") {
    const parsed = readTestLines(lines);
    return { ...run, tests: fromRoot(parsed?.tests), fileFailures: parsed?.file_failures ?? 0 };
  }
  return { ...run, tests: fs.existsSync(report) ? fromRoot(readJUnit(utf8Text(fs.readFileSync(report)))) : null, fileFailures: 0 };
}

/**
 * Called just before a `runWithReport` in `cwd`; gives the function that makes the finished run's entry: its duration, name, stage, files
 * and environment. The entry is empty without `testLifecycle`, and when no command ran.
 */
export function runEntry(stage, { cwd, pathEnv, setup, testLifecycle }) {
  const identity = testLifecycle ? { ...identityOf(stage, cwd), environment_fingerprint: environmentReceipt(cwd, pathEnv, setup).fingerprint } : null;
  return ({ duration_ms }) => withIdentity({ duration_ms }, identity);
}

/** Why a run of `runWithReport` is no pass of `check` in which a test ran, or null. */
export function whyNotPassed(check, run, { cwd, headSha, testGlobs }) {
  const problem = runProblem(run);
  if (problem) return problem;
  const result = applyDelta(check, checkResult(check, run, { revision: headSha, cwd, oracle_start: run.oracle_start, oracle_end: run.oracle_end }));
  if (!checkPassed(result)) return result.acceptance_reason ?? `it exits ${run.exit}`;
  const missing = newCheckMissingTests(cwd, check, result, testGlobs);
  if (missing.length) return `test files are missing: ${missing.join(", ")}`;
  return ranATest(run.tests) ? null : whyNoTest(run.tests);
}

/**
 * Runs each twin against its criterion's check in `<worktree>-twin` and removes that worktree again. The first run without a wrong
 * answer that passes is shared by the twins of its check; the run that confirms a rejected wrong answer is each twin's own.
 * @param {object} o
 * @param {string} o.repo the main checkout, which holds the secret files
 * @param {string} o.worktree the lane's worktree (never written)
 * @param {string} o.headSha the lane's committed head
 * @param {{pin: string, ac: string, wrong_answer?: string, cmd: string, files: string[]}[]} o.twins `files`: paths a twin may edit
 * @param {string} o.dir the directory holding `<pin>.json`: `{"edits": [{"file", "before", "after"}]}`
 * @param {object[]} o.checks the lane's checks
 * @param {string[]} [o.setup] setup commands
 * @param {string[]} [o.secretFiles]
 * @param {string} o.pathEnv
 * @param {object} [o.extraEnv]
 * @param {string[]} [o.testGlobs] the run's extra test-path globs
 * @param {string} o.outDir the iteration's output directory
 * @param {number} o.checkTimeoutSec
 * @param {number} o.setupTimeoutSec
 * @param {boolean} [o.testLifecycle] store every run of a check in its twin's `runs`
 * @param {(step: "create"|"setup"|"control"|"apply"|"check"|"restore") => void} [o.onStep] called before each step; a throw fails that step
 * @returns {Promise<{pin, ac, cmd, head_sha, outcome: "rejected"|"accepted"|"unchecked"|"refused", reason, failed_tests, edits, file_sha256, control_log, log, confirm_log, runs?}[]>}
 */
export async function runTwins({ repo, worktree, headSha, twins, dir, checks, setup = [], secretFiles = [], pathEnv, extraEnv = {}, testGlobs = [],
  outDir, checkTimeoutSec, setupTimeoutSec, testLifecycle = false, onStep = () => {} }) {
  const lane = path.resolve(worktree);
  const runDir = path.join(path.resolve(outDir), "twin-runs");
  const rows = twins.map(({ pin, ac, cmd }) => ({ pin, ac, cmd, head_sha: headSha, outcome: null, reason: null, failed_tests: [], edits: [],
    file_sha256: null, control_log: null, log: null, confirm_log: null, ...(testLifecycle && { runs: [] }) }));
  const settle = (row, e) => Object.assign(row, { outcome: e instanceof Refused ? "refused" : "unchecked", reason: e.message, failed_tests: [] });

  let checkEdit = null;
  for (const [i, twin] of twins.entries()) {
    try {
      const edits = readTwinFile(path.join(dir, `${twin.pin}.json`), rows[i]);
      checkEdit ??= editRules({ worktree: lane, headSha, checks, setup, testGlobs });
      for (const edit of edits) checkEdit(twin, edit.file);
      const original = (rel) => blobAt(lane, headSha, rel);
      const changed = editedFiles(edits, original);
      if ([...changed].every(([rel, text]) => text === original(rel))) throw new Refused("the edits of the twin file together change nothing");
      if (!twinRunner(twin.cmd)) throw new Unchecked("the check has no test report that names its tests");
    } catch (e) {
      settle(rows[i], e);
    }
  }
  if (rows.every((row) => row.outcome)) return rows;

  const qaDir = path.join(runDir, "qa");
  const env = { ...extraEnv, SPEC_RALPH_QA_DIR: qaDir };
  const passedControls = new Map(); // check -> its run on the unchanged code, which every twin of the check is compared with
  const runTwin = async (tree, twin, row) => {
    const check = checks.find((c) => c.cmd === twin.cmd && c.ac === twin.ac) ?? checks.find((c) => c.cmd === twin.cmd)
      ?? { ac: twin.ac, cmd: twin.cmd, check_kind: "behavioral_test" };
    const logs = path.join(runDir, twin.pin);
    fs.mkdirSync(logs, { recursive: true });
    const runTheCheck = async (kind, logField) => {
      row[logField] = logOf(logs, kind);
      const entryOf = runEntry("twin", { cwd: tree.dir, pathEnv, setup, testLifecycle });
      const run = await runWithReport(check, { cwd: tree.dir, logs, kind, pathEnv, extraEnv: env, timeoutSec: checkTimeoutSec });
      row.runs?.push({ kind, cmd: check.cmd, exit: run.exit, ...entryOf(run) });
      return run;
    };
    const problemOf = (run) => whyNotPassed(check, run, { cwd: tree.dir, headSha, testGlobs });

    const controlKey = JSON.stringify(check);
    if (!passedControls.has(controlKey)) {
      await tree.ready();
      onStep("control");
      const run = await runTheCheck("control", "control_log");
      const controlProblem = problemOf(run);
      if (controlProblem) throw new Unchecked(`the check does not pass without the wrong answer: control run: ${controlProblem}`);
      passedControls.set(controlKey, { control: run, log: row.control_log, entry: row.runs?.at(-1) });
    }
    const { control, log, entry } = passedControls.get(controlKey);
    row.control_log = log;
    if (row.runs?.length === 0) row.runs.push(entry);

    await tree.ready();
    onStep("apply");
    for (const [rel, text] of editedFiles(row.edits, (file) => fs.readFileSync(path.join(tree.dir, file), "latin1")))
      fs.writeFileSync(path.join(tree.dir, rel), text, "latin1");
    onStep("check");
    const patched = await runTheCheck("patched", "log");
    const patchedProblem = runProblem(patched);
    if (patchedProblem) throw new Unchecked(`the check proves nothing with the wrong answer: ${patchedProblem}`);
    const { newlyFailed, ...verdict } = judgePatched(control, patched);
    if (verdict.outcome !== "rejected") return Object.assign(row, verdict);

    await tree.ready();
    const confirm = await runTheCheck("confirm", "confirm_log");
    const confirmProblem = problemOf(confirm);
    const confirmed = confirmProblem ? [] : passedAgain(newlyFailed, confirm);
    if (!confirmed.length)
      throw new Unchecked(`the check does not pass again without the wrong answer: ${confirmProblem ?? "the failed test is not reported as passed"}`);
    const names = confirmed.map(([name]) => name);
    const tests = names.length === 1 ? "a test passes" : `each of ${names.length} tests passes`;
    return Object.assign(row, { ...verdict, reason: `${tests} without the wrong answer and fails with it: ${names[0]}`, failed_tests: names.slice(0, MAX_FAILED_TESTS) });
  };

  const treeOptions = { repo, worktree: lane, suffix: "twin", holds: "wrong answers", headSha, setup, secretFiles, pathEnv, extraEnv: env, setupTimeoutSec, runDir, onStep };
  try {
    await withThrowawayWorktree(treeOptions, async (tree) => {
      fs.rmSync(runDir, { recursive: true, force: true });
      fs.mkdirSync(qaDir, { recursive: true });
      for (const [i, twin] of twins.entries()) {
        const row = rows[i];
        if (row.outcome) continue;
        try {
          await runTwin(tree, twin, row);
        } catch (e) {
          settle(row, e instanceof Refused ? new Unchecked(e.message) : e);
          if (e instanceof NoWorktree) throw e;
          if (!(e instanceof Unchecked)) tree.forget();
        }
      }
    });
  } catch (e) {
    for (const row of rows) if (!row.outcome) settle(row, e);
  }
  return rows;
}
