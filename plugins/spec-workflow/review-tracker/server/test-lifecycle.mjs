import crypto from "node:crypto";
import { tokenizer } from "acorn";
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
    ...rowsIn([review_baseline]), ...rowsIn(base_checks), ...rowsIn(rowsIn(repros).map(({ start_run }) => start_run)), ...rowsIn(checks), ...rowsIn(rowsIn(checks).map(({ base_run }) => base_run)),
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

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The entries of `list` that `others` lacks, or has fewer times. */
function beyond(list, others) {
  const left = [...others];
  return list.filter((entry) => {
    const at = left.indexOf(entry);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

// A test's name in a report starts with where it stands: Node's with file:line:column (and the test file, when another one
// registered it), JUnit's with its suites, file and class.
const PLACE = /^.+?:\d+:\d+ (?:\S+\.[cm]?[jt]sx? > )?|^[^]*(?= \| )/;
function placeOf(name) {
  const [place = name] = PLACE.exec(name) ?? [];
  return place;
}

// A runner started in a folder below the root names the file from there, and pytest writes it with dots.
function testsIn(tests, file) {
  const paths = file.split("/").map((_, i, parts) => parts.slice(i).join("/"));
  const spellings = file.endsWith(".py") ? paths.map((spelling) => spelling.slice(0, -".py".length).replaceAll("/", ".")) : paths;
  const named = spellings.map((spelling) => new RegExp(`(?<![\\w./-])${escaped(spelling)}(?![\\w/-])`));
  const own = named.find((names) => tests.some(({ name }) => names.test(placeOf(name))));
  return own ? tests.filter(({ name }) => own.test(placeOf(name))) : [];
}

const passedOnly = (tests) => tests.filter(({ result }) => result === "passed");
const namesOf = (entries) => entries.map(({ name }) => name);

/** The tests of `file` in a report, or all its tests when it does not say which ones are in the file. */
function testsAbout(tests, file) {
  const own = testsIn(tests, file);
  return own.length ? own : tests;
}

/** The names of the passed tests among those that a report holds about `file`. */
export const passedIn = (tests, file) => namesOf(passedOnly(testsAbout(tests, file)));

// Node and pytest leave the tests that a filter drops out of their reports.
const NAME_FILTER = /--test-(?:name-pattern|skip-pattern|only)\b|--testNamePattern\b|[\s"']-t\b|::|\bpytest\b.*[\s"']-(?:[km]|-deselect\b)|\b(?:phpunit|pest|artisan)\b.*--(?:exclude-)?(?:filter|group)\b/s;

/** Whether `cmd` ran every test of `file`: it filters none by name, and its report holds only passed ones about the file. */
export const ranEveryTest = (tests, file, cmd) => !NAME_FILTER.test(cmd) && testsAbout(tests, file).every(({ result }) => result === "passed");

/** Whether `counted`, a part of `now`, holds more names that `known` lacks than were renamed or removed since. */
const hasMore = (known, now, counted) => beyond(namesOf(counted), namesOf(known)).length > beyond(namesOf(known), namesOf(now)).length;

/**
 * Whether more tests of `file` passed in the report `after` than `before` knows, renamed ones left out. Null when a report is missing,
 * or when `before` names no test of the file or says that the file did not load.
 */
export function addsACase(before, after, file) {
  const known = before && after ? testsIn(before, file) : [];
  if (!known.length || known.some(({ file_failure }) => file_failure)) return null;
  const withoutLines = (tests) => tests.map((test) => ({ ...test, name: test.name.replace(/:\d+:\d+(?=[ )])/g, "") }));
  const now = withoutLines(testsIn(after, file));
  return hasMore(withoutLines(known), now, passedOnly(now));
}

const SCRIPT = /\.[cm]?[jt]sx?$/;
const OPENING = ["(", "[", "{", "${"];
const CLOSING = [")", "]", "}"];

/** The tokens of a script, with what stands in brackets as the `items` of one entry. Throws for a text that acorn cannot read. */
function tokenTree(text) {
  const root = [];
  const open = [root];
  for (const { type: { label }, value } of tokenizer(text, { ecmaVersion: "latest", sourceType: "module" })) {
    const items = open.at(-1);
    if (CLOSING.includes(label)) {
      if (items.at(-1)?.label === ",") items.pop();
      open.pop();
    } else if (OPENING.includes(label)) {
      const group = { label, items: [] };
      items.push(group);
      open.push(group.items);
    } else items.push({ label, value });
  }
  return root;
}

const END = { label: "end" };
const isDot = (item) => item.label === "." || item.label === "?.";

/** `a.b(...)[...]` from the name at `start` on. */
function chainAt(items, start) {
  const goesOn = (item, i) => isDot(item) || isDot(items[i - 1]) || item.label === "(" || item.label === "[";
  return items.slice(start, [...items, END].findIndex((item, i) => i > start && !goesOn(item, i)));
}

const calleeOf = (chain) => chain.map(({ label, value }) => value ?? label).join("");
const IS_TEST = /^(?:\w+\.)*[xf]?(?:test|it|describe|context|suite)\b.*\(/;
const IS_SUITE = /^(?:\w+\.)*[xf]?(?:describe|context|suite)\b/;
const IS_OFF = /\bx(?:test|it|describe)\b|\.(?:skip|todo|fixme)\b/;

const hasOffOption = ({ items }) => items.some(({ label, value }, i) => label === "name" && ["skip", "todo"].includes(value)
  && items[i + 1]?.label === ":" && items[i + 2]?.label !== "false");

/** The text of a title, `${}` for each value in it, or null when it is no text. */
const titleOf = (tokens) => (tokens.every(({ label }) => ["string", "template", "`", "${"].includes(label))
  ? tokens.map(({ label, value }) => (label === "${" ? "${}" : value ?? "")).join("") : null);

/** Whether a test with this title is among the names of the tests that passed. Null when no part of the title is fixed text. */
function isListed(title, passed) {
  const fixed = title?.split(/\$\{.*?\}|%[\w#]|\$[\w.#]+/) ?? [];
  if (!fixed.some((part) => part.trim())) return null;
  const text = fixed.map(escaped).join("[^]*");
  const listed = new RegExp(`(?:> |\\| |:\\d+ )${text}(?:$|\\[| with data set )`);
  return passed.some((name) => listed.test(name));
}

/**
 * The tests and assertions among a script's tokens. `on`: whether they run, by `passed` when it is given, else by how they are declared.
 * It is null when `passed` cannot say, because the title is computed or no test is around the assertion.
 */
function entriesAmong(items, passed, on = passed ? null : true) {
  const found = [];
  let next = 0;
  for (const [at, item] of items.entries()) {
    if (at < next) continue;
    const chain = item.label === "name" ? chainAt(items, at) : [item];
    next = at + chain.length;
    const callee = item.label === "name" ? calleeOf(chain) : "";
    let runs = on;
    if (IS_TEST.test(callee)) {
      const args = chain.findLast(({ label }) => label === "(").items;
      const comma = args.findIndex(({ label }) => label === ",");
      const isCase = comma !== -1 && !IS_SUITE.test(callee);
      const title = isCase ? titleOf(args.slice(0, comma)) : null;
      const isDeclaredOn = !IS_OFF.test(callee) && !args.some((arg) => arg.label === "{" && hasOffOption(arg));
      const passes = passed ? isListed(title, passed) : isDeclaredOn;
      runs = on !== false && (passes ?? (isDeclaredOn ? null : false));
      if (isCase) found.push({ isCase, name: title, on: runs });
    } else if (callee.includes("(") && isAssertionLine(callee) && items[next]?.label !== "{") {
      found.push({ name: JSON.stringify(chain), on });
      continue;
    }
    found.push(...chain.flatMap((part) => (part.items ? entriesAmong(part.items, passed, runs) : [])));
  }
  return found;
}

const CASE_LINE = /^\s*(?:\w+\s+)*(?:(?:def|function|func|fn)\s+(test\w*)|(?:\w+\.)*[xf]?(?:test|it)\b[\w.]*\(\s*(["'`])(.+?)\2)/i;
const CASE_CALL = /^\s*(?:\w+\s+)*(?:\w+\.)*[xf]?(?:test|it)\b[\w.]*[(<`]/;
const ASSERTS_NOTHING = /^\s*(?:@|(?:import|from|use)\b)|\.(?:skip\w*|xfail)\s*\(/i;

function entriesInLines(text, passed) {
  let on = passed ? null : true;
  return text.split("\n").flatMap((line) => {
    const [, declared, , title = declared] = CASE_LINE.exec(line) ?? [];
    if (title || CASE_CALL.test(line)) on = passed ? isListed(title, passed) : !IS_OFF.test(line);
    const asserts = isAssertionLine(line) && !ASSERTS_NOTHING.test(line);
    return [...(title ? [{ isCase: true, name: title, on }] : []), ...(asserts ? [{ name: line.replace(/\s+/g, ""), on }] : [])];
  });
}

/** The entries of the texts `before` and `after`. In a script tokens count, so comments and layout make no difference; elsewhere lines. */
function entriesOf(before, after, file, passed) {
  if (SCRIPT.test(file)) {
    try {
      return [entriesAmong(tokenTree(before)), entriesAmong(tokenTree(after), passed)];
    } catch {}
  }
  return [entriesInLines(before), entriesInLines(after, passed)];
}

/**
 * Whether the test file's text `after` declares more tests than `before`, renamed ones left out. A test that is switched off counts for
 * nothing, and with `passed`, the names of the tests that passed, neither does one that is not among them.
 */
export function declaresACase(before, after, file, passed) {
  const [known, now] = entriesOf(before, after, file, passed).map((entries) => entries.filter(({ isCase }) => isCase));
  return hasMore(known, now, now.filter(({ on }) => on));
}

/**
 * Whether `after` holds an assertion that `before` does not, or one more often, in a test that counts as in `declaresACase`. One that
 * `passed` cannot place in a test counts only with `ranAll`, which says that every test of the file ran.
 */
export function hasNewAssertion(before, after, file, passed, ranAll) {
  const [known, now] = entriesOf(before, after, file, passed).map((entries) => entries.filter(({ isCase }) => !isCase));
  return beyond(namesOf(now.filter(({ on }) => on ?? ranAll)), namesOf(known)).length > 0;
}
