// The six fixed mutants of guard-record.mjs (model-conformance plan step 4, D15): exact text patches whose anchors must each
// match one whole line of the recorder, built into a temp dir with the recorder's relative imports pointed at the repo files.
// mutationRun replays every mutant against Normal traces; controlRun replays M1 against the Broken traces for a masquerade.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "../../../../review-tracker/server/node_modules/acorn/dist/acorn.mjs";
import { masquerades } from "./abstraction.mjs";
import { DEFAULT_JOBS, replayRun } from "./replay.mjs";
import { FIXTURE_FILES, REPO_ROOT, realWritePath } from "./traces.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const RECORDER_SOURCE = path.resolve(HERE, "../guard-record.mjs");
export const MUTANT_IDS = ["M1", "M2", "M3", "M4", "M5", "M6"];
export const CONTROL_MUTANT = "M1";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

const RELATIVE_IMPORTS = [
  { specifier: "../../../review-tracker/server/workspace.mjs", target: path.resolve(HERE, "../../../../review-tracker/server/workspace.mjs") },
  { specifier: "./guard-maintain.mjs", target: path.resolve(HERE, "../guard-maintain.mjs") },
  { specifier: "./mutation-results.mjs", target: path.resolve(HERE, "../mutation-results.mjs") },
  { specifier: "./replay-results.mjs", target: path.resolve(HERE, "../replay-results.mjs") },
  { specifier: "./rule-reads.mjs", target: path.resolve(HERE, "../rule-reads.mjs") },
];
const IMPORTING_NODES = new Set(["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"]);

const DEMOTION = "    if (next !== was) {";
const WRITE_AHEAD_PUBLICATION = "    publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts: [...history, pending], guardsText, guardsFault: false, kiLines });";
const GUARDED_LAST = '  const guardedLast = next.startsWith("guarded ");';
const RESULT_WRITE = "      writeNew(resultFile, resultText());   // a new file in a new attempt dir";
const PUBLICATION_READ = "      const attempts = readAttempts(entryDir, slug, id, faults);";
const PUBLICATION = "      pub = publishAttempts({ specsDir, slug, id, fix, attempts, guardsText, guardsFault, kiLines });";
const MISSING_RESULT = '      if (err?.code === "ENOENT") missing = true;';

/** Each patch replaces one whole line (its anchor) with zero or more lines. */
export const PATCHES = {
  M1: [
    { anchor: DEMOTION, lines: ["    if (false) {"] },
    { anchor: WRITE_AHEAD_PUBLICATION, lines: ["    void 0;"] },
  ],
  M2: [
    { anchor: GUARDED_LAST, lines: ["  const guardedLast = false;"] },
  ],
  M3: [
    { anchor: RESULT_WRITE, lines: [] },
    { anchor: PUBLICATION_READ, lines: ["      const attempts = [...history, { ...buildResult(), attempt }];"] },
    { anchor: PUBLICATION, lines: [PUBLICATION, "      writeNew(resultFile, resultText());"] },
  ],
  M4: [
    { anchor: MISSING_RESULT, lines: ['      if (err?.code === "ENOENT") return { entry: id, slug, attempt, outcome: "pass", reason: "", date: attemptDate(attempt) };'] },
  ],
  M5: [
    { anchor: DEMOTION, lines: ["    if (false) {"] },
    { anchor: WRITE_AHEAD_PUBLICATION, lines: ["    writeAtomic(guardsFile, putSection(guardsText, slug, id, renderSection(id, [...history, pending], fixSlug)));"] },
  ],
  M6: [
    { anchor: PUBLICATION, lines: ["      releaseLock(lockFile, holder);", PUBLICATION] },
  ],
};

/** The recorder text with `id`'s patches applied; throws `mutant <id>: anchor <n> matched <k> times` unless each anchor is one line. */
export function applyPatches(id, text) {
  const patches = PATCHES[id];
  if (!patches) throw new Error(`mutant ${id}: unknown mutant (known: ${MUTANT_IDS.join(", ")})`);
  const lines = text.split("\n");
  const located = patches.map((patch, i) => {
    const at = lines.flatMap((line, k) => (line === patch.anchor ? [k] : []));
    if (at.length !== 1) throw new Error(`mutant ${id}: anchor ${i + 1} matched ${at.length} times`);
    return { at: at[0], lines: patch.lines };
  });
  for (const { at, lines: replacement } of [...located].sort((a, b) => b.at - a.at)) lines.splice(at, 1, ...replacement);
  return lines.join("\n");
}

function* nodesOf(value) {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodesOf(item);
  } else if (typeof value?.type === "string") {
    yield value;
    for (const child of Object.values(value)) yield* nodesOf(child);
  }
}

const fixedText = (node) => {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
};

function refuseRelativeImports(id, text) {
  let tree;
  try {
    tree = parse(text, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true });
  } catch (err) {
    throw new Error(`mutant ${id}: the recorder does not parse: ${err.message}`, { cause: err });
  }
  for (const node of nodesOf(tree)) {
    if (!IMPORTING_NODES.has(node.type) || !node.source) continue;
    const specifier = fixedText(node.source);
    if (specifier === null) {
      throw new Error(`mutant ${id}: import(${text.slice(node.source.start, node.source.end)}) is not a fixed text`);
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      throw new Error(`mutant ${id}: relative import "${specifier}" is not in RELATIVE_IMPORTS`);
    }
  }
}

function rewriteImports(id, text) {
  let out = text;
  for (const { specifier, target } of RELATIVE_IMPORTS) {
    const quoted = `"${specifier}"`;
    const count = out.split(quoted).length - 1;
    if (count !== 1) throw new Error(`mutant ${id}: import ${quoted} matched ${count} times`);
    out = out.replace(quoted, JSON.stringify(pathToFileURL(target).href));
  }
  refuseRelativeImports(id, out);
  return out;
}

function refuseRepoPath(id, file) {
  const rel = path.relative(realWritePath(REPO_ROOT), realWritePath(file));
  if (rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel))) {
    throw new Error(`mutant ${id}: refusing to write ${file} inside the repo`);
  }
}

/**
 * Writes mutant `id` of the recorder (`source`, default the repo's guard-record.mjs) to `<outDir>/guard-record.mjs`, with its
 * relative imports rewritten to absolute file:// URLs of the repo files. Throws when an anchor does not match exactly one line,
 * when a listed import is not there exactly once, when the rewritten text does not parse, keeps an unlisted relative import or
 * has an import() of anything but a fixed text, when the patched text equals the source, or when the file would land inside the
 * repo.
 * Returns {path, sha256, sourceSha256}: sha256 of the written file, and of the patched text with the original import specifiers.
 */
export function buildMutant(id, outDir, { source = RECORDER_SOURCE } = {}) {
  const original = fs.readFileSync(source, "utf8");
  const patched = applyPatches(id, original);
  const sourceSha256 = sha256(patched);
  if (sourceSha256 === sha256(original)) throw new Error(`mutant ${id}: the patched recorder equals the original`);
  const out = path.join(outDir, "guard-record.mjs");
  refuseRepoPath(id, out);
  const text = rewriteImports(id, patched);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(out, text);
  return { path: out, sha256: sha256(text), sourceSha256 };
}

const firstDiscrepancy = (records) => {
  const t = records.find((r) => r.result === "discrepancy");
  return t ? { trace: t.id, step: t.discrepancies[0].step } : null;
};

/**
 * Replays each mutant against the given traces (default all) of `fixture` (default the Normal fixture).
 * Returns {mutants: {M1..M6: {recorder_sha256, traces_run, detected, first}}, rate: "<k>/6", runs: {M1..M6: trace records}};
 * `runs` holds the replay records for inspection and is not part of the report.
 */
export async function mutationRun({ fixture = FIXTURE_FILES["Normal.cfg"], traces, jobs = DEFAULT_JOBS, timeoutMs } = {}) {
  const mutants = {};
  const runs = {};
  for (const id of MUTANT_IDS) {
    const run = await replayRun({ fixture, traces, variant: id, jobs, ...(timeoutMs ? { timeoutMs } : {}) });
    const first = firstDiscrepancy(run.traces);
    mutants[id] = { recorder_sha256: run.recorder_sha256, traces_run: run.traces.length, detected: first !== null, first };
    runs[id] = run.traces;
  }
  const detected = MUTANT_IDS.filter((id) => mutants[id].detected).length;
  return { mutants, rate: `${detected}/${MUTANT_IDS.length}`, runs };
}

const firstMasquerade = (record) => {
  const step = record.step_records.find((s) => s.observed && typeof s.observed === "object" && masquerades(s.observed));
  return step ? { trace: record.id, step: step.step } : null;
};

/**
 * Replays M1 against every given trace (default all) of the Broken fixture, discrepancies against the Broken states ignored.
 * Returns {masquerade: {trace, step} | null, traces_run, recorder_sha256, runs}: the first observed state, in trace order, whose
 * status is guarded or section pass over a latest attempt that is not a persisted pass. `runs` is not part of the report.
 */
export async function controlRun({ fixture = FIXTURE_FILES["Broken.cfg"], traces, jobs = DEFAULT_JOBS, timeoutMs } = {}) {
  const run = await replayRun({ fixture, traces, variant: CONTROL_MUTANT, jobs, ...(timeoutMs ? { timeoutMs } : {}) });
  const masquerade = run.traces.map(firstMasquerade).find((m) => m !== null) ?? null;
  return { masquerade, traces_run: run.traces.length, recorder_sha256: run.recorder_sha256, runs: run.traces };
}
