// The conformance definition for the KI-69 model: the abstract state read from a recorder's files (observe), the same state
// taken from a model state (expected), and the verdict on one replayed step (classify). Pure functions; no process control.
import fs from "node:fs";
import path from "node:path";
import { orderAttempts } from "../guard-record.mjs";

const OUTCOMES = new Set(["pass", "failed", "blocked", "stale"]);
const FIELDS = ["attempts", "section", "status", "lock"];
const SECTION_UNREADABLE = "unreadable";

const readOrNull = (file) => {
  try { return fs.readFileSync(file, "utf8"); } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
};

const parseJsonOrNull = (text) => {
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
};

function observeAttempts(entryDir) {
  let names = [];
  try { names = fs.readdirSync(entryDir); } catch (err) { if (err?.code !== "ENOENT") throw err; }
  return orderAttempts(names).map((attempt) => {
    const doc = parseJsonOrNull(readOrNull(path.join(entryDir, attempt, "result.json")));
    return doc && typeof doc === "object" && OUTCOMES.has(doc.outcome)
      ? { persisted: true, outcome: doc.outcome }
      : { persisted: false, outcome: null };
  });
}

function observeSection(guardsFile, id) {
  const text = readOrNull(guardsFile);
  if (text === null) return "none";
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const start = lines.findIndex((l) => l.trimEnd() === `## ${id}`);
  if (start < 0) return "none";
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ") || line.startsWith(`<!-- guard:${id}:end`)) break;
    const m = /^- Current result: (.*)$/.exec(line);
    if (m) return m[1].trim();
  }
  return SECTION_UNREADABLE;
}

function observeStatus(kiFile, id) {
  const text = readOrNull(kiFile);
  if (text === null) return "not guarded";
  const row = text.split("\n").find((l) => {
    const cells = l.split("|");
    return cells.length >= 3 && cells[0].trim() === "" && cells[1].trim() === id;
  });
  const m = row && /^(.*\|)([^|]*)\|(\s*)$/.exec(row);
  return m && m[2].trim().startsWith("guarded ") ? "guarded" : "not guarded";
}

function observeLock(lockFile, pids) {
  const text = readOrNull(lockFile);
  if (text === null) return "none";
  const first = text.trim().split(/\s+/)[0];
  if (!/^\d+$/.test(first)) return "other";
  const pid = Number(first);
  if (pid === pids?.r1) return "r1";
  if (pid === pids?.r2) return "r2";
  return "other";
}

/**
 * The abstract state of entry `id` as the recorder's files show it under `specsDir`.
 * @returns {{attempts: {persisted: boolean, outcome: string|null}[], section: string, status: "guarded"|"not guarded", lock: "r1"|"r2"|"other"|"none"}}
 */
export function observe({ specsDir, slug, id, pids }) {
  return {
    attempts: observeAttempts(path.join(specsDir, `${slug}.guards.evidence`, id)),
    section: observeSection(path.join(specsDir, `${slug}.guards.md`), id),
    status: observeStatus(path.join(specsDir, `${slug}.known-issues.md`), id),
    lock: observeLock(path.join(specsDir, `${slug}.guards.lock`), pids),
  };
}

const abstractAttempt = (a) => ({ persisted: Boolean(a.persisted), outcome: a.persisted ? a.outcome : null });

/** The abstract state of a model state ({attempts, section, status, lock, phase, witnessed}); phase and witnessed are dropped. */
export function expected(modelState) {
  return {
    attempts: (modelState.attempts ?? []).map(abstractAttempt),
    section: modelState.section,
    status: modelState.status === "guarded" ? "guarded" : "not guarded",
    lock: modelState.lock === "r1" || modelState.lock === "r2" ? modelState.lock : "none",
  };
}

const sameField = (field, a, b) => (field === "attempts"
  ? JSON.stringify((a ?? []).map(abstractAttempt)) === JSON.stringify((b ?? []).map(abstractAttempt))
  : a === b);

/** The fields of `observed` that differ from `want`, in the order attempts, section, status, lock. */
export function differingFields(want, observed) {
  return FIELDS.filter((f) => !sameField(f, want[f], observed[f]));
}

const lastPersistedOutcome = (attempts) => [...(attempts ?? [])].reverse().find((a) => a.persisted)?.outcome ?? "none";

const latestIsPersistedPass = (attempts) => {
  const last = attempts?.[attempts.length - 1];
  return Boolean(last && last.persisted && last.outcome === "pass");
};

const masqueradingFields = (state) => [
  ...(state.section === "pass" ? ["section"] : []),
  ...(state.status === "guarded" ? ["status"] : []),
];

/** I1: a `guarded` status or `pass` section over a latest attempt that is not a persisted pass. */
export function masquerades(state) {
  return (state.status === "guarded" || state.section === "pass") && !latestIsPersistedPass(state.attempts);
}

const isResultJson = (p) => path.basename(String(p ?? "")) === "result.json";
const isCreate = (op) => op.op === "writeFileSync" || op.op === "openSync";

/**
 * A settleBlocked write among the step's watched operations: a rename onto a result.json, or a second create of the same one.
 * Each op is `{op, path}`, where a rename's path is its destination.
 */
export function settleBlockedWrite(ops) {
  const created = new Set();
  for (const op of ops ?? []) {
    if (!isResultJson(op.path)) continue;
    if (op.op === "renameSync") return true;
    if (isCreate(op)) {
      if (created.has(op.path)) return true;
      created.add(op.path);
    }
  }
  return false;
}

const verdict = (kind, ad, fields) => ({ kind, ad, fields });

/**
 * The verdict on one replayed step.
 * `pre` and `expected` are abstract model states (before and after the step), `observed` the abstract state read from disk,
 * `ops` the watched operations the step consumed, `crashedHolder` the recorder ("r1", "r2") the model shows crashed, or null.
 * @returns {{kind: "conforms"|"admitted"|"discrepancy", ad: "AD-1"|"AD-2"|"AD-3"|null, fields: string[]}}
 */
export function classify({ action, pre, expected: want, observed, ops = [], crashedHolder = null }) {
  const fields = differingFields(want, observed);
  if (settleBlockedWrite(ops)) return verdict("discrepancy", null, ["settleBlocked", ...fields]);
  const ad = admittedDivergence({ action, pre, want, observed, ops, crashedHolder, fields });
  if (ad && masquerades(observed)) return verdict("discrepancy", null, fields.length ? fields : masqueradingFields(observed));
  if (ad) return verdict("admitted", ad, fields);
  return fields.length ? verdict("discrepancy", null, fields) : verdict("conforms", null, []);
}

function admittedDivergence({ action, pre, want, observed, ops, crashedHolder, fields }) {
  const onlyDiffersIn = (...named) => fields.every((f) => named.includes(f));
  if (fields.length === 0) {
    return action === "DemoteStatus" && want.status === "not guarded" && ops.length === 0 ? "AD-2" : null;
  }
  if (action === "PublishSection"
    && lastPersistedOutcome(want.attempts) !== "pass"
    && observed.status === "not guarded"
    && observed.section === pre?.section
    && onlyDiffersIn("section", "status")) return "AD-1";
  if (crashedHolder !== null
    && observed.lock === crashedHolder
    && want.lock === "none"
    && onlyDiffersIn("lock")) return "AD-3";
  return null;
}
