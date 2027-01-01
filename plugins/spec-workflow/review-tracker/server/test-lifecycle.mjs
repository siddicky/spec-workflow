import crypto from "node:crypto";
import { tokenizer } from "acorn";
import { isAssertionLine } from "./jev-integrity.mjs";
import { CHECK_BUDGET_MIN, EDGE_FAKES_RULE } from "./prompts.mjs";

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
  EDGE_FAKES_RULE,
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
// registered it), JUnit's with its suites, file and class. As JSON, a JUnit name holds the file and class by key.
const NODE_PLACE = /^(?!\{)(?:(?! \| ).)+?:\d+:\d+ (?:\S+\.[cm]?[jt]sx? > )?/;
const JUNIT_NAME = /^((?:\{(?:"(?:[^"\\]|\\.)*"[:,]?)*\} > )*)([^]*)$/;
function placeOf(name) {
  const inNode = NODE_PLACE.exec(name);
  if (inNode) return inNode[0];
  const [, suites, testcase] = JUNIT_NAME.exec(name);
  if (!testcase.startsWith("{")) return suites + /^(?:.*? \| )?/.exec(testcase)[0];
  const { file = "", classname = "" } = JSON.parse(testcase);
  return `${suites}${file} ${classname}`;
}

// A runner started in a folder below the root names the file from there, and pytest writes it with dots.
function testsIn(tests, file) {
  const paths = file.split("/").map((_, i, parts) => parts.slice(i).join("/"));
  const spellings = file.endsWith(".py") ? paths.map((spelling) => spelling.slice(0, -".py".length).replaceAll("/", ".")) : paths;
  const named = spellings.map((spelling) => new RegExp(`(?<![\\w./-])${escaped(spelling)}(?![\\w/-])`));
  const own = named.find((names) => tests.some(({ name }) => names.test(placeOf(name))));
  return own ? tests.filter(({ name }) => own.test(placeOf(name))) : [];
}

const namesOf = (entries) => entries.map(({ name }) => name);

/** Whether `counted`, a part of `now`, holds more names that `known` lacks than were renamed or removed since. */
const hasMore = (known, now, counted) => beyond(namesOf(counted), namesOf(known)).length > beyond(namesOf(known), namesOf(now)).length;

/**
 * Whether more tests of `file` passed in the report `after` than `before` knows, renamed ones left out. False when a report is missing,
 * or when `before` names no test of the file or says that the file did not load.
 */
export function addsACase(before, after, file) {
  const known = before && after ? testsIn(before, file) : [];
  if (!known.length || known.some(({ file_failure }) => file_failure)) return false;
  const withoutLines = (tests) => tests.map((test) => ({ ...test, name: test.name.replace(/:\d+:\d+(?=[ )])/g, "") }));
  const now = withoutLines(testsIn(after, file));
  return hasMore(withoutLines(known), now, now.filter(({ result }) => result === "passed"));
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

/** The text of a script's items without what stands in brackets; `a["b"]` reads as `a.b`. */
const calleeOf = (chain) => chain.map(({ label, value, items }) => (label === "[" && items.length === 1 && items[0].label === "string" ? `.${items[0].value}` : value ?? label)).join("");
const IS_TEST = /^(?:\w+\.)*[xf]?(?:test|it|describe|context|suite)\b.*\(/;
const IS_SUITE = /^(?:\w+\.)*[xf]?(?:describe|context|suite)\b/;
const IS_OFF = /\bx(?:test|it|describe)\b|\.(?:skip|todo|fixme)\b/;

const hasOffOption = ({ items }) => items.some(({ label, value }, i) => ["name", "string"].includes(label) && ["skip", "todo"].includes(value)
  && (i === 0 || items[i - 1].label === ",") && items[i + 1]?.label === ":" && items[i + 2]?.label !== "false");

/** What a script's items say, without the semicolons that only end a statement. */
const contentOf = (items, label) => items.filter((item) => item.label !== ";" || label === "(")
  .map((item) => (item.items ? [item.label, contentOf(item.items, item.label)] : [item.label, item.value]));

/** The tests and assertions among a script's tokens. `on`: whether they stand outside of every test that is marked as skipped. */
function entriesAmong(items, on = true) {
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
      runs = on && !IS_OFF.test(callee) && !args.some((arg) => arg.label === "{" && hasOffOption(arg));
      if (comma !== -1 && !IS_SUITE.test(callee)) found.push({ isCase: true, name: JSON.stringify(contentOf(args.slice(0, comma))), on: runs });
    } else if (callee.includes("(") && isAssertionLine(callee) && items[next]?.label !== "{") {
      found.push({ name: JSON.stringify(contentOf(chain)), on });
      continue;
    }
    found.push(...chain.flatMap((part) => (part.items ? entriesAmong(part.items, runs) : [])));
  }
  return found;
}

const STRINGS = String.raw`("""|'''|\`)[^]*?\1|(["'])(?:\\.|(?!\2)[^\\\n])*\2`;
const HASH_COMMENTS = new RegExp(`${STRINGS}|#.*`, "g");
const SLASH_COMMENTS = new RegExp(`${STRINGS}|(?<!:)//.*|/\\*[^]*?\\*/`, "g");

const LINE_TOKEN = /"\d+"|\w+|\n|\.\.\.|\?\.|->|=>|&&|\|\||[=!]==?|[<>]=|[^\s\w]/g;
const OPENED_BY = { ")": "(", "]": "[", "}": "{" };

/** The tokens of a text that is no script, line breaks included, as `tokenTree` gives them. A bracket without its partner is a token like any other. */
function lineTree(text, file) {
  const strings = [];
  const code = text.replace(/\.(?:py|rb)$/.test(file) ? HASH_COMMENTS : SLASH_COMMENTS, (match, block, quote) => (block || quote ? `"${strings.push(match) - 1}"` : "")).replace(/\\\n/g, " ");
  const open = [{ items: [] }];
  for (const [token] of code.matchAll(LINE_TOKEN)) {
    const opened = OPENED_BY[token] ? open.findLastIndex(({ label }) => label === OPENED_BY[token]) : -1;
    if (opened !== -1) {
      open.length = opened;
      continue;
    }
    const string = /^"\d/.test(token) ? strings[token.slice(1, -1)] : null;
    const item = string === null ? { label: /^\w/.test(token) && token !== "false" ? "name" : token, value: token } : { label: "string", value: string.slice(1, -1), text: string.replace(/^'|'$/g, '"') };
    open.at(-1).items.push(item);
    if (["(", "[", "{"].includes(token)) open.push(Object.assign(item, { items: [] }));
  }
  return open[0].items;
}

const spaced = (texts) => texts.map((text, i) => (i && /\w$/.test(texts[i - 1]) && /^\w/.test(text) ? ` ${text}` : text)).join("");

// How tightly the tokens bind, the loosest first. An arithmetic operator comes after these, an operand last.
const BINDING = [[",", ":", "=", "=>", "assert", "return"], ["if", "else", "lambda", "for", "?"], ["or", "||"], ["and", "&&"], ["not"], ["in", "is", "==", "!=", "===", "!==", "<", ">", "<=", ">="]];
function bindingOf(item) {
  if (!item) return 0;
  const listed = BINDING.findIndex((tokens) => tokens.includes(item.value) && item.label !== "string");
  if (listed !== -1) return listed;
  return item.items || ["name", "string", "false", ".", "?.", "->"].includes(item.label) ? BINDING.length + 1 : BINDING.length;
}

/** The text of a file's items without line breaks, closing semicolons and commas, and the brackets that only wrap an expression. */
function withoutLayout(items) {
  const own = items.filter(({ label }) => label !== "\n" && label !== ";");
  return spaced(own.map((item, i) => {
    if (!item.items) return item.text ?? item.value;
    const inner = item.items.filter(({ label }) => label !== "\n");
    const isTupleOfOne = item.label === "(" && bindingOf(own[i - 1]) <= BINDING.length && inner.filter(({ label }) => label === ",").length === 1;
    if (inner.at(-1)?.label === "," && !isTupleOfOne) inner.pop();
    const onlyWraps = item.label === "(" && inner.length > 0 && Math.min(...inner.map(bindingOf)) > Math.max(bindingOf(own[i - 1]), bindingOf(own[i + 1]));
    return onlyWraps ? withoutLayout(inner) : `${item.label}${withoutLayout(inner)})`;
  }));
}

const JOINS_LINES = [",", "=", "=>", "==", "!=", "===", "!==", "&&", "||", "+", ".", "?.", "->"];

/** The statements among the items that stand in the bracket `label`. In a list a comma ends one, elsewhere a line break, in Python a colon too. */
function statementsAmong(items, label, file) {
  const isList = label === "(" || label === "[";
  const separators = isList ? [";", ","] : file.endsWith(".py") ? [";", ":"] : [";"];
  const joins = (item) => JOINS_LINES.includes(item?.label);
  const found = [[]];
  let isNextLine = false;
  for (const item of items) {
    if (item.label === "\n") {
      isNextLine = !isList;
      continue;
    }
    if (isNextLine && !joins(found.at(-1).at(-1)) && !joins(item)) found.push([]);
    isNextLine = false;
    if (separators.includes(item.label)) found.push([]);
    else found.at(-1).push(item);
  }
  return found.filter((statement) => statement.length);
}

const CASE_DEFINITION = /^(?:\w+ )*(?:def|function|func|fn) test\w*/i;
const CASE_CALL = /^(?:\w+ )*(?:\w+\.)*[xf]?(?:test|it)\b[\w.]*[(<"]/i;
const SUITE_CALL = /^(?:\w+ )*(?:\w+\.)*[xf]?(?:describe|context|suite)\b[\w.]*[(<"]/;
const SKIP_DECORATOR = /^@(?:\w+\.)*skip(?:if|unless)?\b/i;
const HOLDS_NO_TEST = /^(?:@|(?:import|from|use)\b)/;
const ASSERTS_NOTHING = /^(?:\w+ )*(?:def|function|func|fn)\b|\.(?:skip\w*|xfail)\(/i;

/** The tests and assertions of a file that is no script. A test marked as skipped lasts until the next one starts. */
function entriesInLines(tree, file) {
  const found = [];
  let on = true;
  let nextIsOff = false;
  const visit = (items, label) => {
    for (const statement of statementsAmong(items, label, file)) {
      const line = spaced(statement.map((item) => (item.label === "string" ? '"' : calleeOf([item]))));
      if (SKIP_DECORATOR.test(line)) nextIsOff = true;
      if (HOLDS_NO_TEST.test(line)) continue;
      const isCall = CASE_CALL.test(line);
      const isDefinition = CASE_DEFINITION.test(line);
      if (isCall || isDefinition) {
        const args = (statement.find((item) => item.label === "(")?.items ?? []).filter((item) => item.label !== "\n");
        on = !nextIsOff && !IS_OFF.test(line) && !args.some((arg) => arg.label === "{" && hasOffOption({ items: arg.items.filter((item) => item.label !== "\n") }));
        nextIsOff = false;
        if (isDefinition) found.push({ isCase: true, name: withoutLayout(statement), on });
        else if (args[0]?.label === "string") found.push({ isCase: true, name: withoutLayout(args.slice(0, 1)), on });
      } else if (!SUITE_CALL.test(line) && isAssertionLine(line) && !ASSERTS_NOTHING.test(line)) {
        found.push({ name: withoutLayout(statement.slice(statement.findLastIndex((item) => item.label === "=>") + 1)), on });
        continue;
      }
      for (const item of statement) if (item.items) visit(item.items, item.label);
    }
  };
  visit(tree);
  return found;
}

/** What the two texts of a test file hold: a script by its tokens, any other file by the statements on its lines. */
function contentsOf(texts, file) {
  if (SCRIPT.test(file)) {
    try {
      return texts.map(tokenTree).map((tree) => ({ code: JSON.stringify(contentOf(tree)), entries: entriesAmong(tree) }));
    } catch {}
  }
  return texts.map((text) => lineTree(text, file)).map((tree) => ({ code: withoutLayout(tree), entries: entriesInLines(tree, file) }));
}

/** Whether the texts `before` and `after` of a test file differ in more than comments and layout. */
export function changesCode(before, after, file) {
  const [was, is] = contentsOf([before, after], file);
  return was.code !== is.code;
}

/** Whether the test file's text `after` holds more tests than `before`, renamed ones and those marked as skipped left out. */
export function declaresACase(before, after, file) {
  const [known, now] = contentsOf([before, after], file).map(({ entries }) => entries.filter(({ isCase }) => isCase));
  return hasMore(known, now, now.filter(({ on }) => on));
}

/** Whether `after` holds an assertion that `before` does not, or one more often, outside of the tests marked as skipped. */
export function hasNewAssertion(before, after, file) {
  const [known, now] = contentsOf([before, after], file).map(({ entries }) => entries.filter(({ isCase }) => !isCase));
  const added = beyond(namesOf(now), namesOf(known));
  const isOn = ({ on }) => on;
  return beyond(namesOf(now.filter(isOn)), namesOf(known.filter(isOn))).some((name) => added.includes(name));
}
