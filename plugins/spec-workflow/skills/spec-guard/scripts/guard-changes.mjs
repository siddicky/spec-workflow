#!/usr/bin/env node
// guard-changes.mjs: lists the recorded guard attempts whose rules or description changed without an approval. It writes nothing.
//
// Usage: node guard-changes.mjs <specs dir>
//   Reads every <slug>.guards.evidence/<KI>/ in the folder. Each attempt that a pinned checker decided (`pass` or `failed`, never
//   custom mode) is compared with the decided attempt before it, and one line is printed for each finding:
//     <slug> <KI>: <attempt> -> <attempt>: changed <the description, rule names>
//       the later attempt has no approval of its own rules and description together; a rule that only one of them has is named too
//     <slug> <KI> <attempt>: cannot be compared: <why>
//       the attempt cannot be read or its record is not of the shape guard-record.mjs writes (the attempts around it are compared
//       with each other), or it lacks a hash to compare with the one before it, or their equal hashes do not show equal rules
//     <slug>[ <KI>]: cannot be compared: <why>
//       the folder cannot be listed
//   A pair is compared by the full hashes when both attempts have them for every rule, else by the ones that end at a rule's first
//   blank line. Two full hashes of one rule that differ are a change, unless they cover different scopes of the same Rules.tla.
//   Exit 0: nothing to list. Exit 1: the list was printed. Exit 2: usage error or internal error.
import fs from "node:fs";
import path from "node:path";
import { approvalToken, orderAttempts, recordedRules } from "./guard-record.mjs";

const USAGE = "usage: guard-changes.mjs <specs dir>";
const EVIDENCE_SUFFIX = ".guards.evidence";
const ENTRY_RE = /^KI-\d+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const RESULT_FILE = "result.json";
const NOT_A_RECORD = `${RESULT_FILE} is not an attempt record`;
const RECORDING_FILES = [RESULT_FILE, "runner.json", "runner.stdout", "runner.stderr", "tlc"];
const RESULT_OUTCOMES = ["pass", "failed"];
const OUTCOMES = [...RESULT_OUTCOMES, "blocked", "stale"];
const FULL_HASH = "full_definition_sha256";
const SHORT_HASH = "definition_sha256";
const HASH_FIELDS = [FULL_HASH, SHORT_HASH];
const COVERS_FIELD = "full_definition_covers";
const SHORT_HASHES_UNDECIDED = "Rules.tla changed and the older hashes end at a blank line";
const HASHES_NOT_COVERING = "the recorded hashes do not cover every definition a rule reads";

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isAbsent = (value) => value === undefined || value === null;
const isSha256 = (value) => typeof value === "string" && SHA256_RE.test(value);
const inline = (text) => String(text).replace(/[\s\p{Cc}]+/gu, " ").trim();
const errorText = (err) => err.code ?? err.message;
const byName = (a, b) => a.localeCompare(b, "en", { numeric: true });

function listFolder(dir) {
  try {
    return { names: fs.readdirSync(dir).sort(byName) };
  } catch (err) {
    return { names: [], code: err.code, problem: `the folder cannot be listed: ${errorText(err)}` };
  }
}

function isPresent(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (err) {
    return !["ENOENT", "ENOTDIR"].includes(err.code);
  }
}

const holdsRecording = (dir) => RECORDING_FILES.some((name) => isPresent(path.join(dir, name)));

const rulesFileHash = ({ model }) => model?.find((file) => file.path === "Rules.tla").sha256 ?? null;

function checkerProblem(checker) {
  if (typeof checker?.pinned !== "boolean") return "it does not say whether its checker was pinned";
  return isAbsent(checker.mode) || typeof checker.mode === "string" ? null : "the mode of its checker is not text";
}

function modelProblem(model) {
  if (isAbsent(model)) return null;
  if (!Array.isArray(model)) return "its model is not a list of files";
  if (!model.every((file) => isText(file?.path))) return "a file of its model has no path";
  const unhashed = model.find((file) => !isSha256(file.sha256));
  if (unhashed) return `the hash of ${unhashed.path} is not a sha256`;
  return model.filter((file) => file.path === "Rules.tla").length === 1 ? null : "its model does not name Rules.tla once";
}

function ruleProblem(rule, rulesFile) {
  if (!isText(rule.name)) return "a rule has no name";
  const hashes = HASH_FIELDS.map((field) => rule[field]).filter((hash) => hash !== undefined);
  if (hashes.length === 0) return `rule ${rule.name} has no hash`;
  if (!hashes.every(isText)) return `a hash of rule ${rule.name} is not text`;
  if (!hashes.every(isSha256)) return `a hash of rule ${rule.name} is not a sha256`;
  const covers = rule[COVERS_FIELD];
  if (covers === undefined) return null;
  if (!["rule", "file"].includes(covers)) return `${COVERS_FIELD} of rule ${rule.name} is neither rule nor file`;
  if (rule[FULL_HASH] === undefined) return `rule ${rule.name} has ${COVERS_FIELD} but no full hash`;
  return covers === "file" && rule[FULL_HASH] !== rulesFile ? `the full hash of rule ${rule.name} is not the one of its Rules.tla` : null;
}

function propertyProblem(record) {
  if (!isSha256(record.property?.sha256)) return "it has no sha256 of the description";
  const rules = recordedRules(record);
  if (!Array.isArray(record.property.rules) || (rules.length === 0 && RESULT_OUTCOMES.includes(record.outcome))) return "it has no rules";
  const rulesFile = rulesFileHash(record);
  const problem = rules.map((rule) => ruleProblem(rule, rulesFile)).find(Boolean);
  if (problem) return problem;
  const names = rules.map((rule) => rule.name);
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  return repeated === undefined ? null : `it has rule ${repeated} twice`;
}

function recordProblem(record) {
  if (!OUTCOMES.includes(record?.outcome)) return NOT_A_RECORD;
  if (!RESULT_OUTCOMES.includes(record.outcome) && isAbsent(record.property)) return null;
  return checkerProblem(record.checker) ?? modelProblem(record.model) ?? propertyProblem(record);
}

function readAttempt(entryDir, attempt) {
  let text;
  try {
    text = fs.readFileSync(path.join(entryDir, attempt, RESULT_FILE), "utf8");
  } catch (err) {
    return { problem: err.code === "ENOENT" ? `${RESULT_FILE} is missing` : `${RESULT_FILE} cannot be read: ${errorText(err)}` };
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return { problem: NOT_A_RECORD };
  }
  const problem = recordProblem(record);
  return problem ? { problem } : { record: { ...record, attempt } };
}

const isDecided = ({ outcome, checker }) => RESULT_OUTCOMES.includes(outcome) && checker.pinned && checker.mode !== "custom";

const hasForEveryRule = (record, field) => recordedRules(record).every((rule) => rule[field] !== undefined);

function isApproved(record) {
  const field = HASH_FIELDS.find((f) => hasForEveryRule(record, f));
  if (!field) return false;
  const pairs = recordedRules(record).map((rule) => [rule.name, rule[field]]);
  return record.property_approval?.token === approvalToken(record.property.sha256, pairs);
}

function comparePair(earlier, later) {
  const was = new Map(recordedRules(earlier).map((rule) => [rule.name, rule]));
  const now = new Map(recordedRules(later).map((rule) => [rule.name, rule]));
  const names = [...new Set([...was.keys(), ...now.keys()])];
  const isShared = (name) => was.has(name) && now.has(name);
  const bothHave = (name, field) => was.get(name)[field] !== undefined && now.get(name)[field] !== undefined;
  const differs = (name, field) => bothHave(name, field) && was.get(name)[field] !== now.get(name)[field];

  const pairHas = (field) => [earlier, later].every((record) => hasForEveryRule(record, field));
  const chosen = pairHas(FULL_HASH) ? FULL_HASH : SHORT_HASH;
  const [fileBefore, fileAfter] = [earlier, later].map(rulesFileHash);
  const filesNamed = fileBefore !== null && fileAfter !== null;
  const sameFile = filesNamed && fileBefore === fileAfter;

  const withoutChosen = names.filter((name) => isShared(name) && !bothHave(name, chosen));
  const isChanged = (name) => {
    if (!isShared(name)) return true;
    if (withoutChosen.includes(name)) return false;
    const sameScope = was.get(name)[COVERS_FIELD] === now.get(name)[COVERS_FIELD];
    if (differs(name, FULL_HASH) && sameScope) return true;
    return differs(name, chosen) && !(chosen === FULL_HASH && sameFile);
  };
  const changed = [
    ...(earlier.property.sha256 === later.property.sha256 ? [] : ["the description"]),
    ...names.filter(isChanged),
  ];

  const undecided = () => {
    const withoutAny = withoutChosen.filter((name) => !bothHave(name, FULL_HASH));
    if (withoutAny.length) return `no hash in common with ${earlier.attempt} for ${withoutAny.join(", ")}`;
    if (withoutChosen.length) {
      return `not every rule has a full hash here and in ${earlier.attempt}, and the older one is missing for ${withoutChosen.join(", ")}`;
    }
    if (changed.length || sameFile || isApproved(later)) return null;
    if (chosen === SHORT_HASH) return SHORT_HASHES_UNDECIDED;
    if (pairHas(COVERS_FIELD)) return null;
    return `${filesNamed ? "Rules.tla changed" : "the sha256 of Rules.tla is not in both records"} and ${HASHES_NOT_COVERING}`;
  };
  return { changed: isApproved(later) ? [] : changed, problem: undecided() };
}

function entryFindings(entryDir, slug, id) {
  const { names, code, problem } = listFolder(entryDir);
  if (code === "ENOTDIR" && !ENTRY_RE.test(id)) return [];
  if (problem) return [`${slug} ${id}: cannot be compared: ${problem}`];

  const attemptIds = orderAttempts(names);
  const findings = names
    .filter((name) => !attemptIds.includes(name) && holdsRecording(path.join(entryDir, name)))
    .map((name) => `${slug} ${id} ${name}: cannot be compared: the folder name is not an attempt id`);
  let earlier = null;
  for (const attempt of attemptIds) {
    const { record, problem: unreadable } = readAttempt(entryDir, attempt);
    if (record && !isDecided(record)) continue;
    const pair = record && earlier ? comparePair(earlier, record) : { changed: [], problem: null };
    if (pair.changed.length) findings.push(`${slug} ${id}: ${earlier.attempt} -> ${attempt}: changed ${pair.changed.join(", ")}`);
    const why = unreadable ?? pair.problem;
    if (why) findings.push(`${slug} ${id} ${attempt}: cannot be compared: ${why}`);
    earlier = record ?? earlier;
  }
  return findings;
}

function evidenceFindings(specsDir, folder) {
  const slug = folder.slice(0, -EVIDENCE_SUFFIX.length);
  const evidenceDir = path.join(specsDir, folder);
  const { names, problem } = listFolder(evidenceDir);
  if (problem) return [`${slug}: cannot be compared: ${problem}`];
  return names.flatMap((id) => entryFindings(path.join(evidenceDir, id), slug, id));
}

function main(args) {
  const [specsDir] = args;
  const { names, problem } = args.length === 1 ? listFolder(specsDir) : { problem: USAGE };
  if (problem) {
    console.error(args.length === 1 ? `guard-changes: ${specsDir}: ${problem}\n${USAGE}` : USAGE);
    return 2;
  }
  const findings = names.filter((name) => name.endsWith(EVIDENCE_SUFFIX)).flatMap((folder) => evidenceFindings(specsDir, folder));
  for (const finding of findings) console.log(inline(finding));
  return findings.length ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  console.error(`guard-changes: internal error: ${err.message}`);
  process.exitCode = 2;
}
