// Which small wrong changes a step's checks are tried on: the places on the step's own production lines, in an order that
// depends only on the code, and as many of them as the two limits allow.
import crypto from "node:crypto";
import { git } from "./lane-iter.mjs";
import { Refused, blobAt, editRules } from "./twin-run.mjs";
import { languageOf, mutationsOf, orderOf } from "../server/mutation-rules.mjs";

const NOT_OWN_CODE = /(?:^|\/)(?:node_modules|vendor|dist)\//;
const JUDGED = new Set(["caught", "survived", "timed out"]);
const MINUTE_MS = 60_000;

// Every option that a user's git configuration could change is set here, so the same code gives the same lines everywhere.
const DIFF = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--diff-algorithm=myers", "--indent-heuristic"];

function changedPaths(worktree, base, head) {
  const parts = git(worktree, [...DIFF, "--name-status", "-z", "--find-renames", "--no-relative", `${base}..${head}`]).out.split("\0");
  const paths = [];
  for (let i = 0; parts[i]; ) {
    const status = parts[i++][0];
    const before = parts[i++];
    const file = status === "R" ? parts[i++] : before;
    if (status !== "D") paths.push({ file, before: status === "M" || status === "R" ? before : null });
  }
  return paths.sort((left, right) => (left.file < right.file ? -1 : 1));
}

const range = (first, count) => Array.from({ length: count }, (_, i) => first + i);

function changedLines({ worktree, base, head, file, before, text }) {
  if (before === null) return range(1, text.split("\n").length);
  const patch = git(worktree, [...DIFF, "--text", "--unified=0", "--inter-hunk-context=0", `${base}:${before}`, `${head}:${file}`]).out;
  return patch.split("\n").flatMap((line) => {
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    return hunk ? range(Number(hunk[1]), Number(hunk[2] ?? 1)) : [];
  });
}

// Compared by offset, because git ends a line only at "\n" while the rules end it where the language does.
function changesOnLines(text, language, lines) {
  const wanted = new Set(lines);
  let line = 1;
  let at = 0;
  return mutationsOf(text, language).filter(({ start }) => {
    for (; at < start; at++) if (text[at] === "\n") line++;
    return wanted.has(line);
  });
}

function textAt(worktree, head, file) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(blobAt(worktree, head, file), "latin1"));
  } catch (e) {
    if (e.code === "ERR_ENCODING_INVALID_ENCODED_DATA") return null;
    throw e;
  }
}

function ownCodeRule({ worktree, head, checks, setup, testGlobs }) {
  const checkEdit = editRules({ worktree, headSha: head, checks, setup, testGlobs });
  return (file) => {
    if (!languageOf(file) || NOT_OWN_CODE.test(file)) return false;
    try {
      for (const cmd of ["", ...checks.map((check) => check.cmd)]) checkEdit({ cmd, files: ["."] }, file);
      return true;
    } catch (e) {
      if (e instanceof Refused) return false;
      throw e;
    }
  };
}

/**
 * The changes that can be made on the production lines `<base>..<head>` added or changed, each a change of `mutationsOf` with its
 * `file`, in the order in which they are to be run. Everything is read from the commits. A file that is not UTF-8 gives none.
 * @param {object} o
 * @param {string} o.worktree
 * @param {string} o.base
 * @param {string} o.head
 * @param {{cmd: string}[]} o.checks the lane's acceptance checks
 * @param {string[]} [o.setup] the setup commands
 * @param {string[]} [o.testGlobs] the run's extra test-path globs
 */
export function candidateChanges({ worktree, base, head, checks, setup = [], testGlobs = [] }) {
  const isOwnCode = ownCodeRule({ worktree, head, checks, setup, testGlobs });
  const files = [];
  for (const { file, before } of changedPaths(worktree, base, head)) {
    if (!isOwnCode(file)) continue;
    const text = textAt(worktree, head, file);
    if (text === null) continue;
    const lines = changedLines({ worktree, base, head, file, before, text });
    const changes = changesOnLines(text, languageOf(file), lines).map((change) => ({ file, ...change }));
    if (changes.length) files.push({ file, text, lines, changes });
  }
  const seed = crypto.createHash("sha256").update(JSON.stringify(files.map(({ file, text, lines }) => [file, text, lines]))).digest("hex");
  return orderOf(files.flatMap(({ changes }) => changes), seed);
}

/**
 * Judges `candidates` one after the other, in their order, until `max` are judged or `budgetMs` has passed. A change that did not
 * load does not count, and one of its kind takes its place while that kind has no judged change.
 * @param {object} o
 * @param {object[]} o.candidates the list of `candidateChanges`
 * @param {(change: object) => Promise<{outcome: string}>} o.judge
 * @param {() => number} o.now the clock, in milliseconds
 * @param {number} [o.max]
 * @param {number} [o.budgetMs]
 * @returns {Promise<{rows: object[], not_run: number, not_run_reason: string|null}>} one row per change that ran: the change with
 *   what `judge` said of it
 */
export async function runSelection({ candidates, judge, now, max = 20, budgetMs = 10 * MINUTE_MS }) {
  const startedAt = now();
  const waiting = [...candidates];
  const judgedKinds = new Set();
  const rows = [];
  let judged = 0;
  let next = 0;
  let stop = null;
  while (waiting.length) {
    if (judged >= max) stop = `the limit of ${max}`;
    else if (now() - startedAt >= budgetMs) stop = `the ${budgetMs / MINUTE_MS} minutes`;
    if (stop) break;
    const [change] = waiting.splice(next, 1);
    const row = { ...change, ...(await judge(change)) };
    rows.push(row);
    if (JUDGED.has(row.outcome)) {
      judged++;
      judgedKinds.add(change.kind);
    }
    next = judgedKinds.has(change.kind) ? 0 : Math.max(0, waiting.findIndex(({ kind }) => kind === change.kind));
  }
  return { rows, not_run: waiting.length, not_run_reason: stop };
}
