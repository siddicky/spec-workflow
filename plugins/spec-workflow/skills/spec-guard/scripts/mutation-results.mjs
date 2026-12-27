/**
 * The results of changing a guard's model: which changes belong to it, what their outcomes say together, and how a result is
 * stored beside the guard's conformance folder.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { languageOf, mutationsOf } from "../../../review-tracker/server/mutation-rules.mjs";
import { namesOf, namesReadByConfig, readModel } from "./replay-trace.mjs";

const WITNESS = "Witness";
/** The name of a field in `[left |-> 4]`, in `[left : 0..4]` and after a dot that has a gap behind it. */
const RECORD_FIELD = /(?<=[[,]\s*)\w+(?=\s*(?:\|->|:(?![>:=])))|(?<=(?<!\.)\.\s+)\w+/g;
/** `RECURSIVE Sum(_)` says that a definition follows; it does not read it. */
const ANNOUNCEMENT = /^RECURSIVE\b/;
const RESULT_NAME = /^(\d{8}T\d{6}Z)-(\d{3,})\./;
const RESULT_ID = /^\d{8}T\d{6}Z-\d{3,}$/;

/** Every place in a reviewer's answer that begins to say something of a change, also one that does not have the asked form. */
const LINE_OF_CHANGE = /\bCHANGE\W+([^\s:]+:[a-z]+@\d+:\d+(?:\.\d+)?)/gi;
const HARMLESS_LINE = /^\s*(?:[-*]\s+)?CHANGE (\S+): HARMLESS\s*[—–-]\s*(.+)$/;
const OTHER_ANSWER = /\b(?:AFFECTS|NOT SURE)\b/;
const NAMED_PLACE = /([^\s:`'"()<>,;*]+)(?::(\d+))?/g;

/** Every outcome that a change of a guard can have, and how the numbers of a result name it. */
const OUTCOME_NAMES = new Map([
  ["caught", "caught"],
  ["equivalent", "equivalent"],
  ["harmless, reviewed", "harmless by review"],
  ["not judged", "not judged"],
  ["timed out", "timed out"],
  ["open", "open"],
]);

/** The outcomes that keep a result from being complete and that a review can settle. */
export const UNSETTLED = ["open", "timed out"];

const namesReadBy = ({ code }) => (ANNOUNCEMENT.test(code) ? [] : [...namesOf(code.replace(RECORD_FIELD, ""))]);

export const mutationFolder = (specsDir, slug, id) => path.join(specsDir, `${slug}.mutation`, id);

/** The names of the definitions that `names` lead to, themselves included, without going through the witness. */
function definitionsReadFrom(definitions, names) {
  const read = new Set();
  const todo = [...names];
  while (todo.length) {
    const name = todo.pop();
    if (read.has(name) || name === WITNESS || !definitions.has(name)) continue;
    read.add(name);
    todo.push(...definitions.get(name).flatMap(namesReadBy));
  }
  return read;
}

/** The parts of a model that define the witness and what nothing else reads: no other part, no configuration and not the view. */
function partsOfWitness(parts, modelDir, view) {
  const definitions = Map.groupBy(parts.filter(({ name }) => name !== null), ({ name }) => name);
  const ofWitness = definitionsReadFrom(definitions, (definitions.get(WITNESS) ?? []).flatMap(namesReadBy));
  const others = parts.filter(({ name }) => name !== WITNESS && !ofWitness.has(name));
  const configured = fs.readdirSync(modelDir).filter((name) => name.endsWith(".cfg"))
    .flatMap((name) => namesReadByConfig(fs.readFileSync(path.join(modelDir, name), "utf8")));
  const readByOthers = definitionsReadFrom(definitions, [...others.flatMap(namesReadBy), ...configured, ...view]);
  return new Set(parts.filter(({ name }) => name === WITNESS || (ofWitness.has(name) && !readByOthers.has(name))));
}

/**
 * Every change that the rules make to the `.tla` files of a model folder, each an entry of `mutationsOf` with the name of its
 * `file`, by file and place. The witness and what only it reads are not changed. `view` is that of the guard's `replay.json`.
 */
export function changesOf(modelDir, view) {
  const { parts } = readModel(modelDir);
  const ofWitness = partsOfWitness(parts, modelDir, view);
  const partWith = ({ file, line, column }) =>
    parts.findLast((part) => part.file === file && (part.line < line || (part.line === line && part.column <= column)));
  return fs.readdirSync(modelDir).filter((file) => languageOf(file) === "tla").sort().flatMap((file) =>
    mutationsOf(fs.readFileSync(path.join(modelDir, file), "utf8"), "tla").map((change) => ({ file, ...change })))
    .filter((change) => !ofWitness.has(partWith(change)));
}

/**
 * What the outcomes of all changes of a guard say: `{isComplete, reason, counts}`, with the number of changes per outcome. It is
 * complete when no change is open or timed out and at least one was caught. `reason` says why it is not when no open change does.
 */
export function decideMutation(changes) {
  const counts = Object.fromEntries([...OUTCOME_NAMES.keys()].map((outcome) => [outcome, 0]));
  for (const { file, id, outcome } of changes) {
    if (!OUTCOME_NAMES.has(outcome)) throw new Error(`the change ${id} of ${file} has no outcome that is known: ${outcome}`);
    counts[outcome] += 1;
  }
  const isSettled = UNSETTLED.every((outcome) => counts[outcome] === 0);
  return { isComplete: isSettled && counts.caught > 0, reason: counts.open + counts.caught === 0 ? "nothing was caught" : null, counts };
}

/** The last line of a run: `complete: ...` or `open: ...` with the number of every outcome. */
export function lineOfDecision({ isComplete, reason, counts }) {
  const numbers = [...OUTCOME_NAMES].map(([outcome, name]) => `${counts[outcome]} ${name}`).join(", ");
  return `${isComplete ? "complete" : "open"}: ${reason === null ? "" : `${reason}; `}${numbers}`;
}

export const hasLineOfChange = (answer) => answer.match(LINE_OF_CHANGE) !== null;

/** Whether the evidence names a configuration, or a line that is there of the model or of the covered code. */
function namesPlace(evidence, { configurations, lines }) {
  return [...evidence.matchAll(NAMED_PLACE)].some(([, word, line]) => {
    const name = word.replace(/^\[(?!.*\])/, "").replace(/\.+$/, "");
    const isNameOf = (file) => name === file || file.endsWith(`/${name}`) || name.endsWith(`/${file}`);
    return configurations.some(isNameOf) || Object.entries(lines).some(([file, count]) => isNameOf(file) && line >= 1 && line <= count);
  });
}

/**
 * The changes of a result as its `review` leaves them. An open or timed-out one becomes `harmless, reviewed` only by the one line of
 * the answer about it, when that says `HARMLESS` and gives evidence that names one of the review's `places`. Everything else stays.
 */
export function withReview(changes, { answer, places }) {
  const text = answer ?? "";
  const mentions = Map.groupBy([...text.matchAll(LINE_OF_CHANGE)], ([, name]) => name);
  const harmless = new Map(text.split(/\r\n?|\n/).map((line) => HARMLESS_LINE.exec(line))
    .filter((line) => line !== null && !OTHER_ANSWER.test(line[2]) && namesPlace(line[2], places)).map(([, name, evidence]) => [name, evidence.trim()]));
  return changes.map((change) => {
    const name = `${change.file}:${change.id}`;
    if (!UNSETTLED.includes(change.outcome) || mentions.get(name)?.length !== 1 || !harmless.has(name)) return change;
    return { ...change, outcome: "harmless, reviewed", by: "review", detail: harmless.get(name) };
  });
}

/** An id that comes after that of every file in the folder, also when the clock was set back. */
function nextId(names) {
  const now = `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
  const used = names.map((name) => RESULT_NAME.exec(name)).filter(Boolean).map(([, time, count]) => ({ time, count: Number(count) }));
  const time = [now, ...used.map((one) => one.time)].sort().at(-1);
  const count = Math.max(0, ...used.filter((one) => one.time === time).map((one) => one.count));
  return `${time}-${String(count + 1).padStart(3, "0")}`;
}

/** Makes the new temporary file that keeps an id for this result, and returns the id. */
function claimId(folder) {
  for (;;) {
    const id = nextId(fs.readdirSync(folder));
    const temporary = path.join(folder, `${id}.json.tmp`);
    try {
      fs.closeSync(fs.openSync(temporary, "wx"));
    } catch (err) {
      if (err.code === "EEXIST") continue;
      throw err;
    }
    if (!fs.readdirSync(folder).some((name) => name.startsWith(`${id}.`) && name !== `${id}.json.tmp`)) return id;
    fs.unlinkSync(temporary);
  }
}

/**
 * Stores a `result` and the logs of its `runs` as two new files, `<id>.json` and `<id>.runs.jsonl`, in the guard's mutation
 * folder and returns the id, which comes after every id that is there. The result also gets `logs`, the sha256 of the logs and
 * the number of runs. Each file appears whole, the result last, and one that exists is never touched.
 */
export function addMutation(folder, result, runs) {
  const logs = runs.flatMap((lines, n) => lines.map((line) => `${JSON.stringify({ ...line, run: n + 1 })}\n`)).join("");
  const sha256 = crypto.createHash("sha256").update(logs).digest("hex");
  fs.mkdirSync(folder, { recursive: true });
  const id = claimId(folder);
  const [ofResult, ofLogs] = [`${id}.json`, `${id}.runs.jsonl`].map((name) => path.join(folder, name));
  try {
    fs.writeFileSync(`${ofLogs}.tmp`, logs, { flag: "wx" });
    fs.writeFileSync(`${ofResult}.tmp`, `${JSON.stringify({ ...result, logs: { sha256, runs: runs.length } }, null, 2)}\n`);
    fs.renameSync(`${ofLogs}.tmp`, ofLogs);
    fs.renameSync(`${ofResult}.tmp`, ofResult);
  } catch (err) {
    for (const file of [`${ofLogs}.tmp`, ofLogs, `${ofResult}.tmp`]) fs.rmSync(file, { force: true });
    throw err;
  }
  return id;
}

export function readMutation(folder, id) {
  if (!RESULT_ID.test(id)) throw new Error(`not the id of a result: ${id || "there is none"}`);
  const file = path.join(folder, `${id}.json`);
  let result;
  try {
    result = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`the result ${file} cannot be read: ${err.message}`, { cause: err });
  }
  if (!Array.isArray(result?.changes)) throw new Error(`the result ${file} has no list of changes`);
  return result;
}

const reviewFile = (folder, id) => path.join(folder, `${id}.review.json`);
const reviewText = (review) => `${JSON.stringify(review, null, 2)}\n`;

/** Stores the first and only review of the result `id` and returns its file, or null when there is one or another is being stored. */
export function addReview(folder, id, review) {
  const file = reviewFile(folder, id);
  const temporary = `${file}.tmp`;
  try {
    fs.closeSync(fs.openSync(temporary, "wx"));
  } catch (err) {
    if (err.code === "EEXIST") return null;
    throw err;
  }
  try {
    if (fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined) return null;
    fs.writeFileSync(temporary, reviewText(review));
    fs.renameSync(temporary, file);
    return file;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Puts the review with its answer in the place of the one that `addReview` stored. */
export function answerReview(folder, id, review) {
  const file = reviewFile(folder, id);
  const temporary = `${file}.answer.tmp`;
  try {
    fs.writeFileSync(temporary, reviewText(review));
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
