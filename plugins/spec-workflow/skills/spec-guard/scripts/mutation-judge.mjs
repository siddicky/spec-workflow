/**
 * Judges one changed copy of a guard's model with what the guard already has: its rules, the logs of the real code, its witness
 * and its broken configurations. Whether a change that none of them notices matters is decided elsewhere.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { applyMutation } from "../../../review-tracker/server/mutation-rules.mjs";
import { judge, pinnedChecker } from "./replay-trace.mjs";

const DEFAULT_LIMIT_SEC = 300;
const MAX_CHECKER_OUTPUT_BYTES = 256 * 1024 * 1024;

const EXIT = { clean: 0, deadlock: 11, violated: 12 };
/** TLC's codes for a failed Assert, a failed evaluation of a step and of a rule, a failed parse, a wrong SPECIFICATION, and all the rest. */
const MODEL_ERROR_EXITS = new Set([14, 75, 76, 150, 151, 255]);

/** What the model prints comes in quotes, on one line; it is not a report of the checker. */
const PRINTED_STRING = /"(?:\\.|[^"\\\n])*"/g;
const REPORTED_ERROR = /\bError:/;
const FIRST_ERROR = /^Error: (.*)$/m;
const VIOLATED = /^Error: Invariant (\S+) is violated(?:\.| by the initial state:?)$/;
const DEADLOCK = /^Error: Deadlock reached\./;
const PARSING_FAILED = /^Error: Parsing or semantic analysis failed\./;
const PATH_FOLLOWS = /^Error: The behavior up to this point is:$/;
const POSITIONS_FOLLOW = /^Error: The error occurred when TLC was evaluating the nested$/;
const NO_ERROR = /Model checking completed\. No error has been found\./;
const FINISHED = /^Finished in \d/m;
const STATES = /^\d[\d,]* states generated, (\d[\d,]*) distinct states found, (\d[\d,]*) states left on queue\.\s*$/gm;

const TOOL_FAILURE = new RegExp([
  String.raw`\w\.[\w$]*(?:Exception|Error|Throwable)\b`,
  String.raw`\w(?:Exception|Error):`,
  String.raw`\bException in thread\b`,
  String.raw`^Caused by:`,
  String.raw`^at [\w.$/@]+\(`,
  String.raw`\bJava StackOverflowError\b`,
  String.raw`\b[Oo]ut [Oo]f [Mm]emory\b`,
  String.raw`\bA fatal error has been detected\b`,
  String.raw`\bCannot find source file\b`,
  String.raw`\bDisk I/O error\b`,
  String.raw`\bwhen (?:reading|writing) the disk\b`,
  String.raw`\bTLC bug\b`,
].join("|"));
/** The two exceptions by which TLC and its parser report what is wrong with a model, as they print them. */
const EXCEPTION_OF_THE_MODEL = /^(?:The exception was a java\.lang\.RuntimeException|tla2sany\.semantic\.AbortException)$/;

const SYNTAX_ERROR = /^(?:\*\*\*Parse Error\*\*\*\s+(?:Was expecting .*\s+)?|\s*(?=Lexical error ))(\S.*)$/m;
const SEMANTIC_ERROR = /^\*\*\* Errors: \d+\s+(line \d+, col \d+ .*)\s+(\S.*)$/m;
const UNEXPECTED_EXCEPTION = /^The exception was a \S+\s+: (.*)$/m;
const POINTS_AT_THE_MODEL = new RegExp([
  String.raw`^\d+\. Line \d+, column \d+ to line \d+, column \d+ in `,
  String.raw`^(?!State \d+: ).*\bline \d+, col \d+ to line \d+, col \d+ of module `,
  "^While working on the initial state:",
  "^Error: Successor state is not completely specified ",
  "^Error: Evaluating invariant ",
  "^Error: The invariant .* is not a state predicate",
  "^Error: TLC (?:can't|cannot) handle ",
  "^Error: The configuration file did not specify the (?:initial|next) state predicate",
].join("|"), "m");

const DIRECTIVE = "SPECIFICATION|INIT|NEXT|INVARIANTS?|CONSTANTS?|CHECK_DEADLOCK";
const RULE_LIST = new RegExp(String.raw`"[^"\n]*"|\bINVARIANTS?\b((?:\s+(?!(?:${DIRECTIVE})\b)\w+)*)`, "g");
const OUTSIDE_COMMENT = /"[^"\n]*"|\(\*|\\\*[^\r\n]*|[^]/y;
const INSIDE_COMMENT = /\(\*|\*\)|[^]/y;

const WITNESS_MODULE = "TlcWitnessCheck";
const WITNESS_RULE = "NotWitness";

const numberIn = (text) => Number(text.replaceAll(",", ""));

function modelErrorIn(output, error) {
  if (PARSING_FAILED.test(error)) {
    const syntax = SYNTAX_ERROR.exec(output);
    if (syntax) return syntax[1].trim();
    const semantic = SEMANTIC_ERROR.exec(output);
    return semantic && `${semantic[1].trim()}: ${semantic[2].trim()}`;
  }
  if (!FIRST_ERROR.test(error) || !POINTS_AT_THE_MODEL.test(output)) return null;
  return (UNEXPECTED_EXCEPTION.exec(output) ?? FIRST_ERROR.exec(output))[1].trim();
}

/**
 * How a run of the checker ended, by the table of `classify` in `tlc-check.sh`: what it printed and its exit code have to agree.
 * A sign that the checker itself failed, anywhere in the output, outweighs every ending that it printed.
 * `kind` is `violated` (with `rule`), `deadlock`, `clean` (with `distinct`, the number of states), `model error` (the checker
 * cannot read or evaluate the model) or `failed`. The kinds without a `rule` or a number have a `reason`.
 */
export function endingOf(output, status) {
  const failed = (reason) => ({ kind: "failed", reason });
  const disagree = (printed) => failed(`the checker printed ${printed} and ended with exit ${status}`);

  const report = output.replace(PRINTED_STRING, '""');
  const lines = report.split("\n").map((line) => line.trim());
  const errors = lines.filter((line) => REPORTED_ERROR.test(line));
  const rule = VIOLATED.exec(errors[0])?.[1];
  const deadlock = DEADLOCK.test(errors[0]);
  const modelError = errors.length && !rule && !deadlock && MODEL_ERROR_EXITS.has(status) ? modelErrorIn(output, errors[0]) : null;

  const mayFollow = modelError ? [PATH_FOLLOWS, POSITIONS_FOLLOW] : [PATH_FOLLOWS];
  const otherError = rule || deadlock || modelError
    ? errors.slice(1).find((error) => !mayFollow.some((pattern) => pattern.test(error)))
    : errors[0];
  const sign = lines.find((line) => TOOL_FAILURE.test(line) && !(modelError && EXCEPTION_OF_THE_MODEL.test(line))) ?? otherError;
  if (sign !== undefined) return disagree(`"${sign}"`);
  if (!FINISHED.test(report)) return failed(`the checker did not finish (exit ${status})`);

  const completed = NO_ERROR.test(report);
  if (completed && errors.length) return disagree("an error and that it found none");
  if (rule) return status === EXIT.violated ? { kind: "violated", rule } : disagree("a violated rule");
  if (deadlock) return status === EXIT.deadlock ? { kind: "deadlock", reason: "a deadlock was reached" } : disagree("a deadlock");
  if (modelError) return { kind: "model error", reason: modelError };

  if (!completed) return disagree("no ending that is known");
  if (status !== EXIT.clean) return disagree("no error");
  const [, distinct, left] = [...report.matchAll(STATES)].at(-1) ?? [];
  if (left === undefined) return failed("the checker did not report the states left on its queue");
  if (numberIn(left) !== 0) return failed(`the checker stopped with ${left} states left on its queue`);
  if (numberIn(distinct) === 0) return failed("the checker explored 0 states");
  return { kind: "clean", distinct: numberIn(distinct) };
}

function withoutComments(config) {
  let kept = "";
  let depth = 0;
  for (let at = 0; at < config.length;) {
    const pattern = depth > 0 ? INSIDE_COMMENT : OUTSIDE_COMMENT;
    pattern.lastIndex = at;
    const [part] = pattern.exec(config);
    at += part.length;
    if (part === "(*") depth += 1;
    else if (depth > 0) depth -= part === "*)" ? 1 : 0;
    else if (!part.startsWith("\\*")) kept += part;
    if (part === "(*") kept += " ";
  }
  return kept;
}

/** The rules that a configuration names, and its text without them. */
function rulesOf(config) {
  const rules = [];
  const rest = withoutComments(config).replace(RULE_LIST, (part, names) => {
    if (names === undefined) return part;
    rules.push(...names.trim().split(/\s+/).filter(Boolean));
    return "";
  });
  return { rules, rest };
}

function refuseIrregularEntries(modelDir, folder = "") {
  for (const entry of fs.readdirSync(path.join(modelDir, folder), { withFileTypes: true })) {
    const name = path.join(folder, entry.name);
    if (entry.isDirectory()) refuseIrregularEntries(modelDir, name);
    else if (!entry.isFile()) throw new Error(`${name} in ${modelDir} is ${entry.isSymbolicLink() ? "a symbolic link" : "not a regular file"}`);
  }
}

function writeNewFile(file, content) {
  fs.rmSync(file, { recursive: true, force: true });
  fs.writeFileSync(file, content, { flag: "wx" });
}

function runChecker({ checker, dir, scratch, module, config, files, limitSec }) {
  if (checker.reason) return { kind: "failed", reason: `the checker could not start: ${checker.reason}` };
  const place = fs.mkdtempSync(path.join(scratch, "run-"));
  const [work, tmp] = ["model", "tmp"].map((name) => path.join(place, name));
  try {
    fs.cpSync(dir, work, { recursive: true });
    fs.mkdirSync(tmp);
    for (const [name, content] of Object.entries(files)) writeNewFile(path.join(work, name), content);
    const run = spawnSync("java", ["-XX:+UseParallelGC", `-Djava.io.tmpdir=${tmp}`, "-cp", checker.jar, "tlc2.TLC", "-workers", "1",
      "-metadir", path.join(place, "states"), "-config", config, module],
    { cwd: work, encoding: "utf8", maxBuffer: MAX_CHECKER_OUTPUT_BYTES, stdio: ["ignore", "pipe", "pipe"], timeout: limitSec * 1000, killSignal: "SIGKILL" });
    if (run.error?.code === "ETIMEDOUT") return { kind: "time limit", reason: `the checker did not end within ${limitSec} s` };
    if (run.error) return { kind: "failed", reason: `the checker did not run: ${run.error.message}` };
    if (run.signal) return { kind: "failed", reason: `the checker was killed (${run.signal})` };
    return endingOf(`${run.stdout}\n${run.stderr}`, run.status);
  } finally {
    fs.rmSync(place, { recursive: true, force: true, maxRetries: 3 });
  }
}

function writeModel({ modelDir, change, dir }) {
  fs.cpSync(modelDir, dir, { recursive: true });
  if (!change) return;
  const file = path.join(dir, change.file);
  const text = fs.readFileSync(file, "utf8");
  if (text.slice(change.start, change.end) !== change.original) throw new Error(`the change ${change.id} does not fit ${change.file}`);
  writeNewFile(file, applyMutation(text, change));
}

/**
 * The checks of a guard on the model in `dir`. Each gives `{ending, detail}`: `expected` is what the unchanged model gives,
 * `caught` is a complete answer that only a changed one gives, and every other ending is no answer to the check.
 */
function checksOf({ dir, scratch, runs, view, limitSec, onRun }) {
  const checker = pinnedChecker();
  const normal = rulesOf(fs.readFileSync(path.join(dir, "Normal.cfg"), "utf8"));
  const limitOf = (name) => (typeof limitSec === "number" ? limitSec : limitSec?.[name]) ?? DEFAULT_LIMIT_SEC;

  const check = (name, ask) => ({
    name,
    run() {
      const from = performance.now();
      const answer = ask(limitOf(name));
      onRun?.({ run: name, seconds: (performance.now() - from) / 1000, ...answer });
      return answer;
    },
  });
  const checkerRun = (name, module, config, files, read) => check(name, (limit) => {
    const end = runChecker({ checker, dir, scratch, module, config, files, limitSec: limit });
    return read(end) ?? { ending: end.kind, detail: end.reason ?? `${end.rule} is violated` };
  });

  const brokenRun = (config, allowed) => checkerRun(config, "Rules", config, {}, ({ kind, rule, distinct }) => {
    if (kind === "clean") return { ending: "caught", detail: `no rule is violated in ${distinct} distinct states` };
    if (kind !== "violated") return null;
    return allowed.includes(rule)
      ? { ending: "expected", detail: `${rule} is violated` }
      : { ending: "other rule", detail: `${rule} is violated, not ${allowed.join(" or ")}` };
  });

  return {
    rules: checkerRun("rule", "Rules", "Normal.cfg", {}, ({ kind, rule, distinct }) => {
      if (kind === "clean") return { ending: "expected", detail: `no rule is violated in ${distinct} distinct states` };
      if (kind === "violated" && normal.rules.includes(rule)) return { ending: "caught", detail: `${rule} is violated` };
      return null;
    }),
    logs: check("logs", (limit) => {
      const answer = judge(dir, runs, view, { limitMs: limit * 1000 });
      if (!answer.runs) return { ending: "no verdict", detail: answer.reason };
      const rejected = answer.runs.findIndex((run) => !run.accepted);
      return rejected < 0
        ? { ending: "expected", detail: `${runs.length} runs are accepted` }
        : { ending: "caught", detail: `run ${rejected + 1}, line ${answer.runs[rejected].line}` };
    }),
    witness: checkerRun("witness", WITNESS_MODULE, "Witness.cfg", {
      [`${WITNESS_MODULE}.tla`]: `---- MODULE ${WITNESS_MODULE} ----\nEXTENDS Rules\n${WITNESS_RULE} == ~Witness\n====\n`,
      "Witness.cfg": `${normal.rest}\nINVARIANT ${WITNESS_RULE}\n`,
    }, ({ kind, rule, distinct }) => {
      if (kind === "clean") return { ending: "caught", detail: `the witness is not reached in ${distinct} distinct states` };
      return kind === "violated" && rule === WITNESS_RULE ? { ending: "expected", detail: "the witness is reached" } : null;
    }),
    broken: [
      brokenRun("Broken.cfg", normal.rules),
      ...normal.rules.filter((rule) => fs.existsSync(path.join(dir, `Broken.${rule}.cfg`))).map((rule) => brokenRun(`Broken.${rule}.cfg`, [rule])),
    ],
  };
}

function withChecks({ modelDir: given, change, ...options }, use) {
  const modelDir = fs.realpathSync(given);
  refuseIrregularEntries(modelDir);
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-mutate-")));
  try {
    const dir = path.join(scratch, "model");
    writeModel({ modelDir, change, dir });
    return use(checksOf({ ...options, dir, scratch }));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * Judges the model in `modelDir` with one `change`, an entry of `mutationsOf` with the name of its `file`. `runs` and `view` are
 * those of `judge`. `limitSec` holds for each start of the checker, or is an object with the limit per check: `rule`, `logs`,
 * `witness` and the name of each broken configuration. `onRun` gets `{run, seconds, ending, detail}` after each check.
 *
 * Only reads `modelDir`, and throws before anything is run or written when it holds an entry that is neither a regular file nor
 * a folder. Returns `{outcome, by, detail}`:
 * - `caught` by `rule`, `logs`, `witness` or the name of a broken configuration;
 * - `not judged` by `rule`, when the checker cannot read or evaluate the model, with its first error;
 * - `timed out` by `rule`;
 * - `open` by the check that gave no answer, or by `checker` when the checker itself failed, so that another try may decide;
 * - `undecided` by null, when no check noticed the change; `detail` then says which one decided nothing, if one did.
 */
export function judgeChange({ change, ...options }) {
  if (!change) throw new Error("there is no change to judge");
  return withChecks({ ...options, change }, ({ rules, logs, witness, broken }) => {
    const outcome = (word, { name }, { detail }) => ({ outcome: word, by: name, detail });
    const open = (check, { ending, detail }) => ({ outcome: "open", by: ending === "failed" ? "checker" : check.name, detail: `${check.name}: ${detail}` });

    const ofRules = rules.run();
    if (ofRules.ending === "caught") return outcome("caught", rules, ofRules);
    if (ofRules.ending === "model error") return outcome("not judged", rules, ofRules);
    const ofLogs = logs.run();
    if (ofLogs.ending === "caught") return outcome("caught", logs, ofLogs);
    if (ofRules.ending === "time limit") return outcome("timed out", rules, ofRules);
    if (!["expected", "deadlock"].includes(ofRules.ending)) return open(rules, ofRules);

    const unanswered = [];
    for (const check of [witness, ...broken]) {
      const answer = check.run();
      if (answer.ending === "caught") return outcome("caught", check, answer);
      if (answer.ending !== "expected") unanswered.push(open(check, answer));
    }
    if (unanswered.length) return unanswered.find(({ by }) => by === "checker") ?? unanswered[0];
    const silent = [[rules, ofRules], [logs, ofLogs]].filter(([, { ending }]) => ending !== "expected");
    return { outcome: "undecided", by: null, detail: silent.map(([{ name }, { detail }]) => `${name}: ${detail}`).join("; ") || null };
  });
}

/**
 * Whether the unchanged model gives its known results: the rules hold, every run is accepted, the witness is reached and every
 * broken configuration violates a rule it may. Takes the options of `judgeChange` without `change`; the last call of `onRun`
 * tells the check that did not.
 */
export function judgeOriginal(options) {
  return withChecks({ ...options, change: null }, ({ rules, logs, witness, broken }) =>
    [rules, logs, witness, ...broken].every((check) => check.run().ending === "expected"));
}
