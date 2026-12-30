import crypto from "node:crypto";
import { isAssertionLine } from "./jev-integrity.mjs";
import { CHECK_BUDGET_MIN } from "./prompts.mjs";

const NOT_RECORDED = "not recorded";
const RUNS_NOTE = "Entries that share a run count once. A run is repeated when an earlier one had the same command, the same files (those that git ignores by path and size) and the same environment: everything the process was started with, read at that start. A run of which a part could not be read is not compared.";
const LEFT_OUT_NOTE = "Left out of the environment are only the harness's own addresses (port, QA folder, temporary folders, the paths of the changed-file list and the workspace) and PYTHONDONTWRITEBYTECODE, which changes no result.";
const STAGES = ["base", "lane", "reviewer test", "twin", "mutation", "baseline", "merge"];

/** Whether the build was created with the test lifecycle on. A run without the stored value counts as off. */
export const lifecycleOn = (s) => s?.test_lifecycle === true;

const isDuration = (value) => Number.isInteger(value) && value >= 0;

const shortRow = ({ stage, cmd, started_at, duration_ms, files, environment, environment_fingerprint, run, log }, defaultStage) => ({
  stage: stage ?? defaultStage,
  cmd,
  started_at: started_at ?? null,
  duration_ms: isDuration(duration_ms) ? duration_ms : null,
  files: files ?? null,
  environment: (environment_fingerprint !== undefined ? environment_fingerprint : typeof environment === "string" ? environment : environment?.fingerprint) ?? null,
  run: run ?? log ?? null,
});

function eachRunOnce(runs) {
  const seen = new Set();
  return runs.filter(({ run }) => {
    if (run === null) return true;
    if (seen.has(run)) return false;
    seen.add(run);
    return true;
  });
}

const rowsIn = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : []);

/** One short row per run of a lane try, from its result.json: also those of the checks that a rerun replaced. */
export function runsOfTry(result) {
  const { runs_before_rerun, review_baseline, base_checks, repros, checks, twins, mutation } = result;
  const rows = [
    ...rowsIn([review_baseline]), ...rowsIn(base_checks), ...rowsIn(rowsIn(repros).map(({ start_run }) => start_run)), ...rowsIn(checks),
    ...rowsIn(twins).flatMap(({ runs }) => rowsIn(runs)), ...rowsIn(mutation?.runs),
  ];
  return eachRunOnce([...rowsIn(runs_before_rerun), ...rows.filter(({ run }) => run).map((row) => shortRow(row))]);
}

// A run without a start time comes first, in the order given.
const inStartOrder = (runs) => [...runs].sort((a, b) => (a.started_at ?? "").localeCompare(b.started_at ?? ""));

/** A digest over what a container's process is started with: the recipe, the changed-file list and the image of every live service. Null when one is unknown. */
export function containerEnvironment({ environment_sha256, recipe_digest, changed_files_sha256, images }) {
  const recipe = environment_sha256 ?? recipe_digest;
  const live = Object.values(images);
  if (!recipe || !live.length || live.some(({ image }) => !image)) return null;
  const imagesByService = live.map(({ service, image }) => JSON.stringify([service, image])).sort();
  return crypto.createHash("sha256").update(JSON.stringify([recipe, changed_files_sha256, imagesByService])).digest("hex");
}

/** The runs of a receipt that lists no process: those its file proofs name, of which no command is known, or its own. */
function unlistedRunsOf(receipt) {
  const { evidence_id, reused_from, argv, finished_at, file_proofs, environment_sha256, images } = receipt;
  const own = { ...receipt, started_at: finished_at, environment_fingerprint: images === undefined ? environment_sha256 : images && containerEnvironment(receipt) };
  const batches = (file_proofs ?? []).filter(({ batch_execution_id }) => batch_execution_id);
  if (batches.length) return batches.map(({ batch_execution_id: run, wall_ms }) => ({ ...own, cmd: run, duration_ms: wall_ms, run }));
  return [{ ...own, cmd: argv, run: reused_from ?? evidence_id }];
}

/** One short row per process that ran in a container of the build, with what it was started with, from the receipts of its claims and stored tests. */
export function containerRuns(receipts) {
  const runs = receipts.flatMap((receipt) => receipt.executions ?? unlistedRunsOf(receipt)).filter(({ stage, duration_ms }) => stage && isDuration(duration_ms));
  return eachRunOnce(inStartOrder(runs.map(({ service, cmd, ...run }) => shortRow({ ...run, cmd: JSON.stringify([service, cmd]) }))));
}

const wasRefused = (row) => row.not_run || row.host_skipped || row.property?.binding?.ok === false || (row.execution_status === "did_not_run" && !row.log);

function storedRows(s, rows, stage) {
  const ran = (rows ?? []).filter((row) => (lifecycleOn(s) ? row.run || row.stage : !wasRefused(row)));
  return ran.map((row) => shortRow({ ...row, environment: row.environment ?? s.environments?.[row.environment_ref] }, stage));
}

function runsOfMerge(s, merge) {
  const { verification, merge_checks, local_checks, activated_verification, assumption_checks } = merge;
  const rows = [verification, merge_checks, local_checks, activated_verification, assumption_checks].flatMap((list) => list ?? []);
  return storedRows(s, [...rows, ...rows.flatMap(({ attribution }) => attribution?.reruns ?? [])], "merge");
}

const runsOfLane = (s, { base_checks, history }) =>
  [...(history ?? []).flatMap(({ runs }) => storedRows(s, runs, "lane")), ...storedRows(s, base_checks, "base")];

/**
 * Every check run that the state of a build holds, each once and in the order they started:
 * `{stage, cmd, started_at, duration_ms, files, environment, run}`, with null for what was not recorded.
 */
export function runsOf(s) {
  const waves = s.waves ?? [];
  const lanes = s.lanes ?? [];
  const mergesOf = ({ verification_attempts, merge }) => [...(verification_attempts ?? []).map((attempt) => attempt?.merge), merge].filter(Boolean);
  return inStartOrder(eachRunOnce([
    ...waves.flatMap((wave, i) => [
      ...lanes.filter((lane) => lane.wave === wave.n).flatMap((lane) => runsOfLane(s, lane)),
      ...(i === 0 ? storedRows(s, s.verification_baseline?.checks, "baseline") : []),
      ...mergesOf(wave).flatMap((merge) => runsOfMerge(s, merge)),
    ]),
    ...lanes.filter((lane) => !waves.some(({ n }) => n === lane.wave)).flatMap((lane) => runsOfLane(s, lane)),
    ...storedRows(s, s.container_runs),
  ]));
}

const isKnown = (value) => (value && typeof value === "object" ? Object.values(value).every(isKnown) : typeof value === "string");

const inputOf = ({ cmd, files, environment }) => (files && isKnown(files) && environment ? JSON.stringify([cmd, files, environment]) : null);

function withRepeats(runs) {
  const seen = new Set();
  return runs.map((run) => {
    const input = inputOf(run);
    const repeated = input === null ? null : seen.has(input);
    if (input !== null) seen.add(input);
    return { ...run, repeated };
  });
}

function timeText(ms) {
  if (ms > 0 && ms < 50) return "under 0.1 s";
  if (ms < 600_000) return `${Math.round(ms / 100) / 10} s`;
  return `${Math.round(ms / 60_000)} min`;
}

const isTimed = ({ duration_ms }) => duration_ms !== null;
const sumOf = (runs) => runs.reduce((total, { duration_ms }) => total + duration_ms, 0);

function partly(text, known, all) {
  if (!known) return NOT_RECORDED;
  return known === all ? text : `${text}, ${all - known} of ${all} runs ${NOT_RECORDED}`;
}

function totalTime(runs) {
  const timed = runs.filter(isTimed);
  return partly(timeText(sumOf(timed)), timed.length, runs.length);
}

function stageRow(stage, runs) {
  const compared = runs.filter(({ repeated }) => repeated !== null);
  const repeats = compared.filter(({ repeated }) => repeated);
  return `| ${[stage, runs.length, totalTime(runs), partly(String(repeats.length), compared.length, runs.length), repeatedTime(runs, compared, repeats)].join(" | ")} |`;
}

function repeatedTime(runs, compared, repeats) {
  const timed = repeats.filter(isTimed);
  if (!(repeats.length ? timed.length : runs.some(isTimed))) return NOT_RECORDED;
  return partly(timeText(sumOf(timed)), compared.length - (repeats.length - timed.length), runs.length);
}

const triesOf = (lane) => (lane.history ?? []).filter(({ failing }) => Array.isArray(failing));

function stageRows(s) {
  const runs = withRepeats(runsOf(s));
  const stages = [...new Set([...STAGES, ...runs.map(({ stage }) => stage)])];
  const hasUnrecordedTries = (s.lanes ?? []).some((lane) => triesOf(lane).some((row) => !row.runs));
  return stages.flatMap((stage) => {
    const own = runs.filter((run) => run.stage === stage);
    if (own.length) return [stageRow(stage, own)];
    return stage === "lane" && hasUnrecordedTries ? [`| lane | ${Array(4).fill(NOT_RECORDED).join(" | ")} |`] : [];
  });
}

function laneRow(lane) {
  const change = triesOf(lane).at(-1).test_change;
  const count = (value) => (Number.isInteger(value) ? value : null);
  const cell = (counts) => {
    const [added, removed] = [count(counts?.added), count(counts?.removed)];
    return added === null || removed === null ? NOT_RECORDED : `+${added} -${removed}`;
  };
  return `| ${[lane.id, lane.task_id, cell(change?.test_lines), cell(change?.code_lines), cell(change?.tests)].join(" | ")} |`;
}

/** The lines of the report's section about what the build's tests and checks cost. */
export function reportLines(s) {
  const stages = stageRows(s);
  const lanes = (s.lanes ?? []).filter((lane) => triesOf(lane).length);
  return [
    "## Tests and check time", "",
    ...(stages.length ? [
      RUNS_NOTE, LEFT_OUT_NOTE, "",
      "| stage | runs | time | repeated runs | time of repeated runs |", "|---|---|---|---|---|", ...stages,
    ] : [`Check runs: ${NOT_RECORDED}.`]),
    ...(lanes.length ? [
      "", "What each lane's last try changed since the lane's base:", "",
      "| lane | task | test lines | code lines | tests |", "|---|---|---|---|---|", ...lanes.map(laneRow),
    ] : []),
  ];
}

const FOR_A_USER = "alters what the product does for a user or a caller";

/** The executor's one block of test rules. `protectedPaths`: the globs that no lane may change. */
export const testRules = (protectedPaths) => [
  "## Tests (the harness records every test and check file you change, and a reviewer reads them)",
  "- Read the existing tests that cover this area before you change anything.",
  "- Existing tests: before you add a test, look for one that covers the same behaviour and add your cases there. Change the cases you added yourself as you like. Never remove, loosen or skip what an existing test asserts, unless this step says that what this test expects changes. That a check or a pin names the file is no such permission. If an existing test looks wrong, say so in your final message instead of changing it.",
  "- Never edit, weaken or delete a fixture or check script that this step does not name. If one looks wrong, say so in your final message instead of changing it.",
  `- New tests: only a change that ${FOR_A_USER} needs one. New behaviour of that kind gets a test that fails without your change, and the fix of a bug of that kind starts with a test that reproduces the bug. A refactoring, a rename, removed dead code, tooling, config, docs or text needs none, and no test pins their wording.`,
  "- Take expected values from the plan or spec, never from the code you wrote.",
  "- Commit only the tests the plan asks for (this step's pins, acceptance checks and must-fail twins), and beside them the fewest that show your change works.",
  "- Write no test about another test, a test helper or a fault sweep, no near-copy of a pinned test, and none that pins wording, unless the plan names it.",
  "- Never satisfy a grep-style check with a comment or string; implement the behaviour.",
  "- A test you write to explore, to debug or to prove one step is temporary. Keep it in a temp folder outside the repository and delete it before your turn ends. The harness commits every file you leave in the worktree, so also delete a temporary test that the runner could only load from there.",
  "- Run no test-the-tests pass and no mutation sweep of your own: the harness makes the small wrong changes. Trying one change or one wrong answer that this prompt lists, on the test it is about, is fine.",
  `- Every check or test run you start ends within ${CHECK_BUDGET_MIN} minutes, and the tests you add never push a check of this step past that. When you cannot stay within it, stop and say so in your final message instead of adding more tests.`,
  "- Before your turn ends, stop every process you started and delete every copy of the repository you made.",
  ...(protectedPaths.length ? [`- Protected paths (any change you make here fails the iteration unless this step names the file): ${protectedPaths.map((glob) => `\`${glob}\``).join(", ")}`] : []),
  "- End your final message with these three lines: `Tests added: <count> (<files>)`, `Tests removed: <count> (<files>)` and `Check time: <seconds> (<command>)`, the last one once per check.",
];

/** What the executor of a task without an automated check is asked for. */
export const withoutCheckText = ({ source }) => (source === "gate-finding"
  ? `This task has no automated check yet. If the fix ${FOR_A_USER}, start with a test that reproduces the finding and fails on the current code, then make it pass.`
  : `This task has no automated check. If your change ${FOR_A_USER}, add a test that fails without your change and passes with it.`)
  + " Otherwise add none and write `No test: <reason>` in your final message. An independent reviewer attests from the diff.";

const QUOTED = String.raw`"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'`;
const TEMPLATE = "`(?:\\\\[^]|[^`\\\\])*`";
const REGEX = String.raw`(?<=[(,=:[!&|?{;]\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/`;
const LITERAL = [QUOTED, TEMPLATE, REGEX].join("|");
const SLASH_COMMENTS = new RegExp(String.raw`(${LITERAL})|\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)`, "g");
const HASH_COMMENTS = new RegExp(String.raw`^[ \t]*(?:"""[^]*?"""|'''[^]*?''')|(${QUOTED})|#[^\n]*`, "gm");
const HASH_LANGUAGE = /\.(?:py|rb|exs?|sh|bats|pl|r)$/i;
const BREAKS = new RegExp(String.raw`${LITERAL}|[()[\]{};]|\n(?!\s*\.)`, "g");
const SPACE_OR_LITERAL = new RegExp(String.raw`(${LITERAL})|\s+|,\s*(?=[)\]}])`, "g");

const TEST_CALL = String.raw`^[ \t]*(?:(?:await|return|void)\s+)?(?:[\w$]+\.)*`;
const SWITCHED_OFF = new RegExp(String.raw`${TEST_CALL}(?:x(?:it|test|describe)\b|(?:test|it|describe|context|suite)\b(?:[\w.]*\.(?:skip|todo|fixme)\b|\([^\n]*[{,]\s*(?:skip|todo)\s*:(?!\s*false)))`);
const TEST_HEAD = new RegExp(String.raw`${TEST_CALL}(?:test|it|describe|context|suite)\b[\w.]*\(\s*(?:${LITERAL})\s*,[^\n]*?(?:=>|\bfunction\b[^{\n]*)[ \t]*\{?`);
const ASSERTS_NOTHING = /^\s*(?:import|from|use)\b|\brequire\s*\(|^\s*@|^\s*(?:[\w$]+\.)*(?:skip\w*|xfail|only|todo|failing|fails)\s*\(/i;

/** Where the statement that starts at `start` ends: at a line end or a `;` outside brackets, or at the bracket around it. */
function statementEnd(code, start) {
  let depth = 0;
  for (const { 0: token, index } of code.slice(start).matchAll(BREAKS)) {
    if ("([{".includes(token)) depth++;
    else if (")]}".includes(token)) depth--;
    if (depth < 0 || (depth === 0 && [";", "\n"].includes(token))) return start + index;
  }
  return code.length;
}

const lineFrom = (code, start) => code.slice(start).split("\n", 1)[0];

/** A test file's text without its comments and without the JavaScript tests that are switched off. */
export function liveTestCode(text, file) {
  const code = text.replace(HASH_LANGUAGE.test(file) ? HASH_COMMENTS : SLASH_COMMENTS, (_, literal) => literal ?? "");
  let live = "";
  for (let at = 0; at < code.length;) {
    const line = lineFrom(code, at);
    const isOff = SWITCHED_OFF.test(line);
    if (!isOff) live += `${line}\n`;
    at = (isOff ? statementEnd(code, at) : at + line.length) + 1;
  }
  return live;
}

const written = (statement) => statement.replace(SPACE_OR_LITERAL, (_, literal) => (literal ? `"${literal.slice(1, -1)}"` : ""));

function assertionsIn(text, file) {
  const code = liveTestCode(text, file);
  const assertions = [];
  for (let at = 0; at < code.length;) {
    const line = lineFrom(code, at);
    const start = at + (TEST_HEAD.exec(line)?.[0].length ?? 0);
    const end = isAssertionLine(code.slice(start, at + line.length)) ? statementEnd(code, start) : at + line.length;
    const statement = code.slice(start, end);
    if (isAssertionLine(statement) && !ASSERTS_NOTHING.test(statement)) assertions.push(written(statement));
    at = end + 1;
  }
  return assertions;
}

/** Whether `after` holds an assertion that `before` does not, or one more often. Comments, line breaks and spacing make no difference. */
export function hasNewAssertion(before, after, file) {
  const known = assertionsIn(before, file);
  return assertionsIn(after, file).some((assertion) => {
    const at = known.indexOf(assertion);
    if (at >= 0) known.splice(at, 1);
    return at < 0;
  });
}
