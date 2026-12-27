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

/** A line in one of the forms that the reviewer is asked for, also with a bullet, bold or backticks around its parts. */
const VERDICT_LINE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?[*_`]*CHANGE[*_`]*\s+[*`]*([^\s:*`]+:[a-z]+@\d+:\d+(?:\.\d+)?)[*_`]*:[*_`]*\s*[*_`]*(HARMLESS|AFFECTS|NOT SURE)[*_`]*\s*[—–-](?:[*_`]+(?=\s))?\s*(.*\p{L}.*)$/u;
const SECOND_VERDICT = /@\d+:\d+(?:\.\d+)?\W+(?:HARMLESS|AFFECTS|NOT SURE)\b/;
const OTHER_ANSWER = /\b(?:AFFECTS|NOT SURE)\b/;
/** The id of a change anywhere in a line, with what stands before its colon. */
const NAMED_CHANGE = /(?:([^\s:]+):)?([a-z]+@\d+:\d+(?:\.\d+)*)/gi;
const MARKS = /[*`\\]/g;
const SPECIAL_IN_PATTERNS = /[\\^$.*+?()[\]{}|]/g;

/** What may stand directly before and after a place that evidence names: nothing that makes it another path or another number. */
const BEFORE_PLACE = "(?<=(?:^|[\\s,;—–])[(\\[{<\"'`*“‘«]*)";
const AFTER_PLACE = "(?![\\p{L}\\p{N}_@/\\\\#%+=~$-]|[.:][\\p{L}\\p{N}_]|–\\p{N})";
/** What one pair of backticks or quotation marks holds is one name. An apostrophe inside a word or at its end opens none. */
const QUOTED = /(`+).+?\1|"[^"]*"|“[^”]*”|‘.*?’(?![\p{L}\p{N}])|«[^»]*»|(?<![\p{L}\p{N}])'.*?'(?![\p{L}\p{N}])/gu;
const QUOTATION_MARKS = /^[`"'“‘«\s]+|[`"'”’»\s]+$/gu;

const wordsIn = (text) => text.trim().split(/\s+/);
/** The words that give no reason: they join, stand for something else or only point to a place. */
const WORDS_WITHOUT_MEANING = new Set([
  "a an the",
  "about above across after against along alongside amid among around at before behind below beneath beside besides between beyond by despite down during except for from in inside into like near of off on onto out outside over past per since through throughout till to toward towards under underneath until up upon via with within without",
  "and or but nor so yet as because if than that though although unless when whenever where whereas wherever whether while once either neither both",
  "i me my mine myself you your yours yourself he him his himself she her hers herself it its itself we us our ours ourselves they them their theirs themselves this these those who whom whose which what one ones another other others each any some all none something anything nothing everything someone anyone everyone nobody everybody",
  "be am is are was were been being",
  "see look cf also here there line lines model models module modules configuration configurations config configs cfg file files",
].flatMap(wordsIn));
const SHORT_FORM = /['’](?:s|re|m|d|ll|ve)$/;
const LEAST_WORDS_OF_REASON = 4;

/** What a line says when evidence is missing, without its Markdown. */
const EVIDENCE_IS_MISSING = [
  /\b(?:no|without|lacks?|lacking|missing|insufficient|unavailable)\s+(?:\p{L}+\s+){0,2}(?:evidence|proof)\b/iu,
  /\b(?:evidence|proof)[\s:,—–-]+(?:\p{L}+\s+){0,3}(?:none|unavailable|missing|lacking|absent|insufficient|inconclusive|not\s+(?:available|found|given|provided))\b/iu,
  /\b(?:not|\p{L}+n['’]t)\s+(?:(?:be|been|yet|\p{L}+ly)\s+)*(?:shown|checked|verified|confirmed|proven|proved|know|known|certain|sure|clear)\b/iu,
  /\b(?:unknown|unclear|unsure|uncertain|unverified|unconfirmed|unproven)\b/iu,
  /\b(?:cannot|can\s+not|can['’]t|could\s+not|couldn['’]t|unable\s+to)\s+(?:(?:be|yet|\p{L}+ly)\s+)*(?:say|said|tell|told|show|shown|verify|verified|confirm|confirmed)\b/iu,
];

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

const nameOf = ({ file, id }) => `${file}:${id}`;

/** The lines of an answer, each with its verdict, `{name, answer, reason}`, or null when it does not have exactly one. */
function readAnswer(answer) {
  return answer.split(/\r\n?|\n/).map((text) => {
    const [, name, given, reason] = VERDICT_LINE.exec(text) ?? [];
    const verdict = name === undefined || SECOND_VERDICT.test(reason) ? null : { name, answer: given, reason: reason.trim() };
    return { text, verdict };
  });
}

/** Whether a line of the answer has one of the forms that the reviewer is asked for. */
export const hasVerdict = (answer) => readAnswer(answer).some(({ verdict }) => verdict !== null);

/** Whether a text names the change, with its file or by the id alone. The same id with another module before it is another change. */
function namesChange(text, { file, id }) {
  return [...text.replace(MARKS, "").toLowerCase().matchAll(NAMED_CHANGE)].some(([, before = "", named]) => {
    if (named !== id.toLowerCase()) return false;
    const isItsFile = before.endsWith(file.toLowerCase()) && !/[a-z0-9]_?$/.test(before.slice(0, -file.length));
    return isItsFile || !before.endsWith(".tla");
  });
}

/** The text without each match of `pattern` that `isThere` takes and that stands in no quoted name, or is the whole of one. */
function withoutPlace(text, pattern, isThere) {
  const names = [...text.matchAll(QUOTED)].map(({ 0: quoted, index }) =>
    ({ start: index, end: index + quoted.length, name: quoted.replace(QUOTATION_MARKS, "") }));
  return text.replace(pattern, (place, line, start) => {
    const around = names.find((quoted) => quoted.start < start && start < quoted.end);
    return isThere(line) && (around === undefined || around.name === place) ? " " : place;
  });
}

/** The evidence without the places in it that are there: a line of a file in `lines`, the first one of a range, or a configuration. */
function withoutPlaces(evidence, { configurations, lines }) {
  const pattern = (file, line) => new RegExp(`${BEFORE_PLACE}${file.replace(SPECIAL_IN_PATTERNS, "\\$&")}${line}${AFTER_PLACE}`, "gu");
  const withoutLines = Object.entries(lines).reduce((text, [file, count]) =>
    withoutPlace(text, pattern(file, ":(\\d+)(?:[-–]\\d+)?"), (line) => line >= 1 && line <= count), evidence);
  return configurations.reduce((text, file) => withoutPlace(text, pattern(file, "()"), () => true), withoutLines);
}

/** The words of a text that carry meaning. A quoted name of several words is none of them. */
function wordsWithMeaning(text) {
  return text.replace(QUOTED, (quoted) => (/\s/.test(quoted) ? " " : quoted)).split(/[\s—–,;()]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(SHORT_FORM, ""))
    .filter((word) => /^\p{L}[\p{L}\p{N}_'’-]*$/u.test(word) && !WORDS_WITHOUT_MEANING.has(word.toLowerCase()));
}

/** Whether a text has the form of evidence: a place that is there and a reason, and nothing that says that evidence is missing. */
function isEvidence(text, places) {
  const plain = text.replace(/[*_`\\]/g, "");
  if (EVIDENCE_IS_MISSING.some((pattern) => pattern.test(plain))) return false;
  const reason = withoutPlaces(text, places);
  return reason !== text && wordsWithMeaning(reason).length >= LEAST_WORDS_OF_REASON;
}

/**
 * The changes of a result as its `review` leaves them. An open or timed-out one becomes `harmless, reviewed` only when a single line
 * of the answer is about it, and that line says `HARMLESS` with a reason and one of the review's `places`. Every line that names the
 * change is about it, but for the one verdict on another change of the result. Everything else stays.
 */
export function withReview(changes, { answer, places }) {
  const lines = readAnswer(answer ?? "");
  const names = new Set(changes.map(nameOf));
  return changes.map((change) => {
    if (!UNSETTLED.includes(change.outcome)) return change;
    const name = nameOf(change);
    const about = lines.filter(({ text, verdict }) => (names.has(verdict?.name) ? verdict.name === name : namesChange(text, change)));
    const verdict = about.length === 1 ? about[0].verdict : null;
    if (verdict?.name !== name || verdict.answer !== "HARMLESS") return change;
    if (OTHER_ANSWER.test(verdict.reason) || !isEvidence(verdict.reason, places)) return change;
    return { ...change, outcome: "harmless, reviewed", by: "review", detail: verdict.reason };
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
