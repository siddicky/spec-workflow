import crypto from "node:crypto";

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
