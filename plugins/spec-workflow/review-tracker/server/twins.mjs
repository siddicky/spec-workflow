// Must-fail twins in a build: which wrong answers a task owes, how the executor is asked for them, and whether an iteration's
// rows (written by bin/twin-run.mjs) show that the criterion's check rejects each one. A build without `twins` owes none.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isTestPath } from "./test-paths.mjs";

const OUTCOMES = ["rejected", "accepted", "unchecked", "refused"];
const TWIN_ENTRY = /^twin /;

export const planNamesTwins = (pins) => pins.some((pin) => Boolean(pin.wrong_answer || pin.no_twin));

const holdsCheckOf = (task, { ac, check }) =>
  (task.local_checks ?? []).some((c) => c.cmd === check.cmd && [c.ac, ...(task.ac_refs ?? []), ...(task.delivers_acs ?? [])].includes(ac));

const filesOfStep = (run, step) =>
  (run.tasks.find((t) => t.source === "plan" && t.plan_step === String(step))?.files_line ?? []).filter(Boolean);

/**
 * The twins a task owes: one per pin with a wrong answer, of a criterion that one step delivers and whose check the task holds.
 * @returns {{pin: string, ac: string, behaviour: string, wrong_answer: string, cmd: string, files: string[]}[]} `files`: the paths a twin may edit
 */
export function owedTwins(run, task) {
  if (run.twins !== true) return [];
  return run.acs.filter((a) => a.steps.length === 1 && a.check?.cmd && holdsCheckOf(task, a)).flatMap(({ ac, steps, check, pins }) =>
    (pins ?? []).filter((pin) => pin.wrong_answer).map((pin) => (
      { pin: pin.id, ac, behaviour: pin.text, wrong_answer: pin.wrong_answer, cmd: check.cmd, files: filesOfStep(run, steps[0]) })));
}

export const twinPath = (dir, pin) => path.join(dir, `${pin}.json`);

function fileSha256(file) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

const isText = (value) => typeof value === "string" && value.trim() !== "";

function missingProof({ failed_tests, control_log, log, confirm_log }) {
  return [
    ...(Array.isArray(failed_tests) && failed_tests.some(isText) ? [] : ["a failing test"]),
    ...(isText(control_log) ? [] : ["the control log"]),
    ...(isText(log) ? [] : ["the patched log"]),
    ...(isText(confirm_log) ? [] : ["the third run's log"]),
  ];
}

function whyNotBelieved(twin, rows, headSha, fileSha) {
  if (rows === undefined) return "the iteration's result says nothing about twins";
  if (!Array.isArray(rows)) return "the iteration's result has no list of twins";
  const own = rows.filter((row) => row?.pin === twin.pin);
  if (!own.length) return "the iteration's result has no row for this twin";
  if (own.length > 1) return `the iteration's result has ${own.length} rows for this twin`;
  const [row] = own;
  if (row.cmd !== twin.cmd) return `its row is for another command: ${JSON.stringify(row.cmd)}`;
  if (row.head_sha !== headSha) return `its row is for another head: ${JSON.stringify(row.head_sha)}`;
  if (!OUTCOMES.includes(row.outcome)) return `its row has no known outcome: ${JSON.stringify(row.outcome)}`;
  if (row.file_sha256 !== fileSha) return "its row is for another twin file than the one the lane holds";
  if (row.outcome !== "rejected") return null;
  if (!fileSha) return "its row says rejected, but the lane holds no twin file";
  const missing = missingProof(row);
  return missing.length ? `its row says rejected, but does not name ${missing.join(", ")}` : null;
}

/**
 * What an iteration's rows say about each owed twin, for the lane's history. `outcome` is null when the row is missing or cannot
 * be believed; `file_sha256` is the twin file the iteration ran.
 * @param {{owed: object[], rows: unknown, headSha: string, dir: string}} o `rows`: the result's `twins`, as written; `dir`: the lane's twins folder
 */
export function judgeTwins({ owed, rows, headSha, dir }) {
  return owed.map((twin) => {
    const { pin, ac, cmd } = twin;
    const fileSha = fileSha256(twinPath(dir, pin));
    const own = Array.isArray(rows) ? rows.filter((row) => row?.pin === pin) : [];
    const ranSha = own.length === 1 && own[0].file_sha256 !== undefined ? own[0].file_sha256 : fileSha;
    const doubt = whyNotBelieved(twin, rows, headSha, fileSha);
    if (doubt) return { pin, ac, cmd, head_sha: headSha, outcome: null, reason: doubt, file_sha256: ranSha };
    const { outcome, reason, failed_tests, control_log, log, confirm_log } = own[0];
    return { pin, ac, cmd, head_sha: headSha, outcome, reason: reason || `the twin ended as ${outcome}`, failed_tests, file_sha256: ranSha, control_log, log, confirm_log };
  });
}

export const twinFailures = (judged) => judged.filter(({ outcome }) => outcome !== "rejected")
  .map(({ pin, cmd, reason }) => ({ ac: `twin ${pin}`, cmd, exit: null, reason }));

const lastIteration = (lane) => (lane.history ?? []).findLast((h) => Array.isArray(h.failing)) ?? null;

const failedOnTwinsAlone = (iteration) => iteration.failing.length > 0 && iteration.failing.every(({ ac }) => TWIN_ENTRY.test(ac));

/**
 * Whether an iteration without a commit is judged by its twins: the iteration before it left only twins to correct, and a twin
 * file changed since. The files lie outside git, so correcting one makes no commit.
 */
export function twinsAloneWereCorrected({ lane, owed, dir }) {
  const before = lastIteration(lane);
  if (!before || !failedOnTwinsAlone(before)) return false;
  return owed.some(({ pin }) => {
    const now = fileSha256(twinPath(dir, pin));
    return now !== null && now !== before.twins?.find((twin) => twin.pin === pin)?.file_sha256;
  });
}

/**
 * The attester's facts about the twins judged on the head under review; none when that head has none.
 * @param {{run: object, judged: object[] | undefined}} o `judged`: what `judgeTwins` returned for that head
 */
export function mustFailTwinsSection({ run, judged }) {
  if (run.twins !== true || !judged?.length) return [];
  const pins = new Map(run.acs.flatMap((a) => a.pins ?? []).map((pin) => [pin.id, pin]));
  const names = (tests) => (tests ?? []).filter(isText).map((name) => JSON.stringify(name)).join(", ") || "none";
  const logPath = (file) => (file ? `\`${file}\`` : "none");
  return [
    "## Must-fail twins",
    "The harness applied each wrong answer below alone to a copy of this head and ran the criterion's check without it, with it, and without it again.",
    ...judged.flatMap(({ pin, ac, cmd, outcome, reason, failed_tests, control_log, log, confirm_log }) => [
      `- ${pin} (${ac}), check \`${cmd}\``,
      `  - Wrong answer: ${pins.get(pin)?.wrong_answer ?? "not in the plan any more"}`,
      `  - Outcome: ${outcome ?? "not counted"} (${JSON.stringify(reason)})`,
      `  - Failing tests: ${names(failed_tests)}`,
      `  - Control log: ${logPath(control_log)}`,
      `  - Patched log: ${logPath(log)}`,
      `  - Third run's log: ${logPath(confirm_log)}`,
    ]),
    "",
  ];
}

const EDITS_EXAMPLE = '{"edits": [{"file": "src/price.mjs", "before": "return net + tax;", "after": "return net;"}]}';

function howItEnded(twin) {
  if (!twin) return "it was not run, because the lane's own checks did not all pass";
  if (twin.outcome === "accepted") return "the check passes with the wrong answer, so its test is too weak: strengthen the test, not the twin";
  if (twin.outcome === "rejected") return "rejected, as it must be. Keep the file, and correct it when you change the code it replaces";
  return `${twin.outcome ?? "not counted"}: ${twin.reason}`;
}

/** The prompt lines that ask the executor for the twins the task owes; none when it owes none. */
export function wrongAnswersSection({ owed, dir, lane, testGlobs = [] }) {
  if (!owed.length) return [];
  const before = lastIteration(lane);
  const list = (paths) => paths.map((p) => `\`${p}\``).join(", ") || "none (the step lists no production file)";
  return [
    "",
    "## Wrong answers (hand over one file per pin; the harness runs each one)",
    "For each pin below the plan names a wrong answer, and the criterion's check must reject it. Write one JSON file per pin with the edits that make your finished code give exactly that wrong answer. Once your checks pass, the harness applies each file alone to a copy of your committed code and runs the criterion's check again, which must then fail.",
    ...owed.flatMap(({ pin, ac, behaviour, wrong_answer, cmd, files }) => [
      `- ${pin} (${ac}): ${behaviour}`,
      `  - Wrong answer: ${wrong_answer}`,
      `  - Write: \`${twinPath(dir, pin)}\``,
      `  - Check that must fail: \`${cmd}\``,
      `  - Files the edits may change: ${list(files.filter((file) => !isTestPath(file, testGlobs)))}`,
      ...(before ? [`  - Iteration ${before.iter}: ${howItEnded(before.twins?.find((twin) => twin.pin === pin))}`] : []),
    ]),
    "The format, with one example:",
    "```json",
    EDITS_EXAMPLE,
    "```",
    "- `file` is a path from the repo root. `before` is text that occurs exactly once in the file as you leave it, and `after` replaces it. A file may hold several edits.",
    "- Edit only production code that the step's `Files:` line lists, never a test, a check script or a file that says how checks run.",
    "- With the edits in place an assertion must fail. A syntax error, a missing import or a crash proves nothing and does not count.",
    "- Never leave the wrong answer in the code: it belongs in these files only. They lie outside the worktree, and they are the one thing you write there besides QA receipts.",
    "- A file from an earlier iteration stays and is run again on your new code.",
    ...(before && failedOnTwinsAlone(before) ? ["- An iteration that only has to correct one of these files needs no commit."] : []),
  ];
}
