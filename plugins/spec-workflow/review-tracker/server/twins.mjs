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
  (task.local_checks ?? []).some((c) => c.cmd === check.cmd && (c.ac === ac || (task.ac_refs ?? []).includes(ac)));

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
  if (row.outcome === "rejected" && !fileSha) return "its row says rejected, but the lane holds no twin file";
  return null;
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
