#!/usr/bin/env node
// guard-changes.mjs: lists the recorded guard attempts whose rules or description changed without an approval. It writes nothing.
//
// Usage: node guard-changes.mjs <specs dir>
//   Reads every <slug>.guards.evidence/<KI>/ in the folder. Each attempt that a pinned checker decided (`pass` or `failed`, never
//   custom mode) is compared with the decided attempt before it. A pair is left out only when its records show that nothing changed
//   (the same description, the same set of rules and the same sha256 of Rules.tla) or that the later attempt has an approval of its
//   own rules and description together. One line is printed for each finding:
//     <slug> <KI>: <attempt> -> <attempt>: changed <the description, rule names, or the text of Rules.tla>
//       a rule that only one of them has is named too; the text of Rules.tla is named when no rule is and every full hash is that file's
//     <slug> <KI> <attempt>: cannot be compared: <why>
//       the attempt cannot be read or its record is not of the shape guard-record.mjs writes (the attempts around it are compared
//       with each other), its hashes do not show which rule a changed Rules.tla changed, or they differ from those of the attempt
//       before it for the same Rules.tla (listed also with an approval: one of the two records is wrong)
//     <slug>[ <KI>]: cannot be compared: <why>
//       the folder cannot be listed
//   An approval counts by the full hashes when any rule of its attempt has one (then all must), else by the shorter ones, which end
//   at a rule's first blank line.
//   Results are read here and not with readAttempts, which lists the folder again and takes one that is gone by then as empty.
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
const COVERS_FIELD = "full_definition_covers";
const SHORT_HASHES_UNDECIDED = "Rules.tla changed and the older hashes end at a blank line";
const FULL_HASHES_UNDECIDED = "Rules.tla changed and the recorded hashes do not cover every definition a rule reads";

const isText = (value) => typeof value === "string" && value.trim() !== "";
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

const rulesFileHash = ({ model }) => model.find((file) => file.path === "Rules.tla").sha256;

function checkerProblem(checker, hasNoResult) {
  if (typeof checker?.pinned !== "boolean") return "it does not say whether its checker was pinned";
  if (!isText(checker.mode) && !(hasNoResult && checker.mode === null)) return "the mode of its checker is not text";
  return hasNoResult || checker.pinned || checker.mode === "custom" ? null : "its result is from a checker that was not pinned";
}

function modelProblem(model, mayBeUnread) {
  if (!Array.isArray(model)) return "its model is not a list of files";
  if (!model.every((file) => isText(file?.path))) return "a file of its model has no path";
  const unhashed = model.find(({ sha256 }) => !isSha256(sha256) && !(mayBeUnread && sha256 === null));
  if (unhashed) return `the hash of ${unhashed.path} is not a sha256`;
  return mayBeUnread || model.filter((file) => file.path === "Rules.tla").length === 1 ? null : "its model does not name Rules.tla once";
}

function ruleProblem(rule, rulesFile) {
  if (!isText(rule.name)) return "a rule has no name";
  const hashes = [FULL_HASH, SHORT_HASH].map((field) => rule[field]).filter((hash) => hash !== undefined);
  if (hashes.length === 0) return `rule ${rule.name} has no hash`;
  if (!hashes.every(isText)) return `a hash of rule ${rule.name} is not text`;
  if (!hashes.every(isSha256)) return `a hash of rule ${rule.name} is not a sha256`;
  if (rule[SHORT_HASH] === undefined) return `rule ${rule.name} has no shorter hash`;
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
  const hasNoResult = !RESULT_OUTCOMES.includes(record.outcome);
  const hasUnreadModel = hasNoResult && record.property === null;
  return checkerProblem(record.checker, hasNoResult) ?? modelProblem(record.model, hasUnreadModel)
    ?? (hasUnreadModel ? null : propertyProblem(record));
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

const isDecided = ({ outcome, checker }) => RESULT_OUTCOMES.includes(outcome) && checker.mode !== "custom";

function isApproved(record) {
  const rules = recordedRules(record);
  const field = rules.some((rule) => rule[FULL_HASH] !== undefined) ? FULL_HASH : SHORT_HASH;
  return rules.every((rule) => rule[field] !== undefined)
    && record.property_approval?.token === approvalToken(record.property.sha256, rules.map((rule) => [rule.name, rule[field]]));
}

function fullHashScope(rule, rulesFile) {
  if (rule[FULL_HASH] === undefined) return "none";
  return rule[COVERS_FIELD] ?? (rule[FULL_HASH] === rulesFile ? "file" : "unstated");
}

const rulesByName = (record) => new Map(recordedRules(record).map((rule) => [
  rule.name, { short: rule[SHORT_HASH], full: rule[FULL_HASH], scope: fullHashScope(rule, rulesFileHash(record)) },
]));

const hashesDiffer = (was, now) =>
  was.short !== now.short || (was.scope === now.scope && was.scope !== "file" && was.full !== now.full);

function comparePair(earlier, later) {
  const [was, now] = [earlier, later].map(rulesByName);
  const names = [...new Set([...was.keys(), ...now.keys()])];
  const isShared = (name) => was.has(name) && now.has(name);
  const differing = names.filter((name) => isShared(name) && hashesDiffer(was.get(name), now.get(name)));
  const description = earlier.property.sha256 === later.property.sha256 ? [] : ["the description"];
  const approved = isApproved(later);

  if (rulesFileHash(earlier) === rulesFileHash(later)) {
    return {
      changed: approved ? [] : [...description, ...names.filter((name) => !isShared(name))],
      problem: differing.length
        ? `Rules.tla is the same file as in ${earlier.attempt} and the hashes of ${differing.join(", ")} differ` : null,
    };
  }
  if (approved) return { changed: [], problem: null };

  const named = names.filter((name) => !isShared(name) || differing.includes(name));
  if (named.length) return { changed: [...description, ...named], problem: null };
  const scopes = [...was.values(), ...now.values()].map((rule) => rule.scope);
  if (scopes.every((scope) => scope === "file")) return { changed: [...description, "the text of Rules.tla"], problem: null };
  return { changed: description, problem: scopes.includes("none") ? SHORT_HASHES_UNDECIDED : FULL_HASHES_UNDECIDED };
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
