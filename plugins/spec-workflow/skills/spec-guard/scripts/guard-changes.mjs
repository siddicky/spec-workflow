#!/usr/bin/env node
// guard-changes.mjs: lists the recorded guard attempts whose rules or description changed without an approval. It writes nothing.
//
// Usage: node guard-changes.mjs <specs dir>
//   Reads every <slug>.guards.evidence/<KI>/ in the folder. Each attempt that a pinned checker decided (`pass` or `failed`, never
//   custom mode) is compared with the decided attempt before it. A pair is left out only when its records show that nothing changed
//   (the same description, the same set of rules and the same sha256 of Rules.tla) or that the later attempt has an approval of its
//   own rules and description together that settles it. An approval settles only what its hashes cover: where the two attempts have
//   another sha256 of Rules.tla, every full hash of the later one must be that of its Rules.tla. One over the rules' own lines says
//   nothing about the definitions those rules read. An approval also settles a pair in which neither attempt has a full hash; the
//   recorder never writes an approval without full hashes. A pair prints one line at most:
//     <slug> <KI>: <attempt> -> <attempt>: changed <the description, rule names, or the text of Rules.tla>
//       when both attempts recorded what their rules read (rule_reads), each definition that differs is named `<name> in <file>`
//       in the same line, and each `.tla` file below the top of the model that differs is named `the model file <file>`, unless the
//       later one has a reads_approval of exactly its own definitions
//       a rule that only one of them has is named too; the text of Rules.tla is named when the two files differ, no rule is named, and
//       the description changed or every full hash is that file's
//     <slug> <KI> <attempt>: cannot be compared: <why>
//       its hashes do not show which rule a changed Rules.tla changed, its approval covers only the rules' own lines and Rules.tla
//       changed, or its hashes differ from those of the attempt before it for the same Rules.tla (listed also with an approval: one
//       of the two records is wrong)
//   Other lines:
//     <slug> <KI> <attempt>: cannot be compared: <why>
//       the attempt cannot be read or guard-record.mjs could not have written its record (the table above recordProblem); the attempts
//       around it are compared with each other
//     <slug>[ <KI>]: cannot be compared: <why>
//       the folder cannot be listed
//   An approval counts when all its parts are there and are those of its own attempt: by the full hashes when any rule has one (then
//   all must), else by the shorter ones, which end at a rule's first blank line. A whole approval of other rules or of another
//   description does not count; its attempt is listed as one that cannot be compared when its pair prints no line.
//   A decided attempt with a baseline_approval and an approval that counts starts the history anew: it is not compared with the
//   attempts before it, and an id in its `missing` is not listed as one that cannot be read. Without such an approval the
//   baseline_approval changes nothing.
//   Results are read here and not with readAttempts, which lists the folder again and takes one that is gone by then as empty.
//   Exit 0: nothing to list. Exit 1: the list was printed. Exit 2: usage error or internal error.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { changedDefinitions, changedModules } from "./rule-reads.mjs";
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
const CHECKER_MODES = ["local", "container", "custom"];
const APPROVAL_PARTS = ["token", "property_sha256", "rules", "approved_at"];
const FULL_HASH = "full_definition_sha256";
const SHORT_HASH = "definition_sha256";
const COVERS_FIELD = "full_definition_covers";
const RULES_TEXT = "the text of Rules.tla";
const SHORT_HASHES_UNDECIDED = "Rules.tla changed and the older hashes end at a blank line";
const FULL_HASHES_UNDECIDED = "Rules.tla changed and the recorded hashes do not cover every definition a rule reads";
const OWN_LINES_ONLY = "Rules.tla changed and the approval covers only the rules' own lines";
const APPROVES_OTHERS = "its approval is of other rules or another description";

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isSha256 = (value) => typeof value === "string" && SHA256_RE.test(value);
const isDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const firstRepeated = (values) => values.find((value, i) => values.indexOf(value) !== i);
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

const modelHash = ({ model }, name) => model.find((file) => file.path === name)?.sha256;
const rulesFileHash = (record) => modelHash(record, "Rules.tla");

const hashPairs = (rules, field) => rules.map((rule) => [rule.name, rule[field]]);

function ownToken(record) {
  const rules = recordedRules(record);
  const field = rules.some((rule) => rule[FULL_HASH] !== undefined) ? FULL_HASH : SHORT_HASH;
  return rules.every((rule) => rule[field] !== undefined) ? approvalToken(record.property.sha256, hashPairs(rules, field)) : null;
}

function checkerProblem(checker, hasResult, cannotHaveRun) {
  if (typeof checker?.pinned !== "boolean") return "it does not say whether its checker was pinned";
  const { pinned, mode } = checker;
  if (!isText(mode) && (mode !== null || hasResult || pinned)) return "the mode of its checker is not text";
  if (mode !== null && !CHECKER_MODES.includes(mode)) return `its checker has the unknown mode ${mode}`;
  if (cannotHaveRun && mode !== null) return "it names a checker and could not have run one";
  return hasResult && !pinned && mode !== "custom" ? "its result is from a checker that was not pinned" : null;
}

function fileProblem({ path: name, sha256, link, unreadable }, mayBeUnhashed) {
  if (!isSha256(sha256) && !(mayBeUnhashed && sha256 === null)) return `the hash of ${name} is not a sha256`;
  if (link !== undefined && !isText(link)) return `the link of ${name} is not text`;
  if (unreadable !== undefined && !isText(unreadable)) return `the read error of ${name} is not text`;
  if (unreadable !== undefined && (sha256 !== null || link !== undefined)) return `${name} has a read error and was read`;
  return sha256 === null && link === undefined && unreadable === undefined ? `nothing says why ${name} has no hash` : null;
}

function modelProblem(model, isRefused) {
  if (!Array.isArray(model)) return "its model is not a list of files";
  if (!model.every((file) => isText(file?.path))) return "a file of its model has no path";
  const problem = model.map((file) => fileProblem(file, isRefused)).find(Boolean);
  if (problem) return problem;
  const paths = model.map((file) => file.path);
  if (!isRefused && paths.filter((name) => name === "Rules.tla").length !== 1) return "its model does not name Rules.tla once";
  const repeated = firstRepeated(paths);
  return repeated === undefined ? null : `its model names ${repeated} twice`;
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

function propertyProblem(record, hasResult) {
  if (!isSha256(record.property?.sha256)) return "it has no sha256 of the description";
  const propertyFile = modelHash(record, "Property.md");
  if (![undefined, record.property.sha256].includes(propertyFile)) return "the hash of the description is not the one of its Property.md";
  const rules = recordedRules(record);
  if (!Array.isArray(record.property.rules) || (rules.length === 0 && hasResult)) return "it has no rules";
  const rulesFile = rulesFileHash(record);
  const problem = rules.map((rule) => ruleProblem(rule, rulesFile)).find(Boolean);
  if (problem) return problem;
  const repeated = firstRepeated(rules.map((rule) => rule.name));
  return repeated === undefined ? null : `it has rule ${repeated} twice`;
}

function approvalProblem(record) {
  const approval = record.property_approval;
  if (approval === undefined) return null;
  if (!isObject(approval)) return "its approval is not a record";
  if (record.property === null) return "it has an approval and no property";
  const { token, property_sha256: description, rules, approved_at: date } = approval;
  if (token !== undefined && !isSha256(token)) return "the token of its approval is not a sha256";
  if (description !== undefined && !isSha256(description)) return "the hash of the description in its approval is not a sha256";
  if (rules !== undefined && !Array.isArray(rules)) return "the rules of its approval are not a list";
  if (rules?.some((rule) => !isText(rule?.name) || !isSha256(rule[SHORT_HASH]))) return "a rule of its approval has no name or no sha256";
  if (date !== undefined && !isDate(date)) return "the date of its approval is not a date";
  const own = ownToken(record);
  const isOverOwn = (description === undefined || description === record.property.sha256)
    && (rules === undefined || approvalToken(record.property.sha256, hashPairs(rules, SHORT_HASH)) === own);
  const isOverItsParts = [token, description, rules].includes(undefined)
    || token === approvalToken(description, hashPairs(rules, SHORT_HASH));
  return isOverItsParts && (token !== own || isOverOwn) ? null : "the parts of its approval do not agree";
}

// What guard-record.mjs writes into the parts of result.json that are read here:
//   outcome                       checker                         model                    property        property_approval
//   pass, failed                  pinned; local or container      every file hashed        with rules      absent or whole
//   blocked, checker started      any; null only when unpinned    every file hashed        rules or none   absent or whole
//   blocked, checker not started  mode null, not pinned           every file hashed        rules or none   absent or whole
//   blocked, model refused        mode null, not pinned           a null hash is marked    null            absent
//   stale                         mode null, not pinned           every file hashed        rules or none   absent or whole
// model: one entry for each path, with Rules.tla among them unless the model was refused. `link` stands beside a hash or a null one,
//   `unreadable` only beside a null one and without `link`.
// property: sha256 is the hash of Property.md. Each rule has a name of its own and definition_sha256.
// property_approval: a token over property_sha256 and rules, which are those of property, and approved_at.
// Older attempts lack full_definition_sha256, full_definition_covers, property_approval, `link` or `unreadable`; none is ever null.
// The plan's pins also have a pass of a custom checker, an approval of other rules or another description, and one with parts missing:
//   these are read, and none of them decides or approves anything.
function recordProblem(record) {
  if (!OUTCOMES.includes(record?.outcome)) return NOT_A_RECORD;
  const hasResult = RESULT_OUTCOMES.includes(record.outcome);
  const isRefused = record.outcome === "blocked" && record.property === null;
  return checkerProblem(record.checker, hasResult, isRefused || record.outcome === "stale")
    ?? modelProblem(record.model, isRefused)
    ?? (isRefused ? null : propertyProblem(record, hasResult))
    ?? approvalProblem(record);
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

const hasWholeApproval = ({ property_approval: approval }) =>
  approval !== undefined && APPROVAL_PARTS.every((part) => approval[part] !== undefined);
const isApproved = (record) => hasWholeApproval(record) && record.property_approval.token === ownToken(record);
const startsBaseline = (record) => isDecided(record) && isApproved(record) && isObject(record.baseline_approval);
const approvesOthers = (record) => hasWholeApproval(record) && !isApproved(record);
const hasFullHash = (record) => recordedRules(record).some((rule) => rule[FULL_HASH] !== undefined);
const fullHashesCoverFile = (record) => recordedRules(record).every((rule) => rule[FULL_HASH] === rulesFileHash(record));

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
  const changedRules = names.filter((name) => !isShared(name) || differing.includes(name));
  const description = earlier.property.sha256 === later.property.sha256 ? [] : ["the description"];
  const isSameFile = rulesFileHash(earlier) === rulesFileHash(later);
  const isApprovedChange = isApproved(later);

  const isOnlyContradicted = description.length === 0 && changedRules.length === differing.length;
  if (isSameFile && differing.length && (isApprovedChange || isOnlyContradicted)) {
    return { changed: [], problem: `Rules.tla is the same file as in ${earlier.attempt} and the hashes of ${differing.join(", ")} differ` };
  }
  if (isApprovedChange) {
    const isSettled = isSameFile || fullHashesCoverFile(later) || ![earlier, later].some(hasFullHash);
    return { changed: [], problem: isSettled ? null : OWN_LINES_ONLY };
  }
  if (isSameFile || changedRules.length) return { changed: [...description, ...changedRules], problem: null };

  const scopes = [...was.values(), ...now.values()].map((rule) => rule.scope);
  if (description.length || scopes.every((scope) => scope === "file")) return { changed: [...description, RULES_TEXT], problem: null };
  return { changed: [], problem: scopes.includes("none") ? SHORT_HASHES_UNDECIDED : FULL_HASHES_UNDECIDED };
}

function changedReads(earlier, later) {
  const [was, now] = [earlier, later].map((record) => record.rule_reads);
  if (!isObject(was) || !isObject(now) || isDeepStrictEqual(later.reads_approval?.definitions, now.definitions)) return [];
  const definitions = isObject(was.definitions) && isObject(now.definitions) ? changedDefinitions(was.definitions, now.definitions) : [];
  const below = changedModules(earlier.model, later.model).filter((name) => name.includes("/"));
  return [...definitions.map(({ name, file }) => `${name} in ${file}`), ...below.map((name) => `the model file ${name}`)];
}

function pairFinding(guard, earlier, later) {
  const compared = comparePair(earlier, later);
  const { problem } = compared;
  const changed = [...compared.changed, ...changedReads(earlier, later)];
  if (problem) return `${guard} ${later.attempt}: cannot be compared: ${problem}`;
  return changed.length ? `${guard}: ${earlier.attempt} -> ${later.attempt}: changed ${changed.join(", ")}` : null;
}

function entryFindings(entryDir, slug, id) {
  const { names, code, problem } = listFolder(entryDir);
  if (code === "ENOTDIR" && !ENTRY_RE.test(id)) return [];
  if (problem) return [`${slug} ${id}: cannot be compared: ${problem}`];

  const guard = `${slug} ${id}`;
  const attemptIds = orderAttempts(names);
  const findings = names
    .filter((name) => !attemptIds.includes(name) && holdsRecording(path.join(entryDir, name)))
    .map((name) => `${guard} ${name}: cannot be compared: the folder name is not an attempt id`);
  const unreadableLines = new Map();
  const accepted = new Set();
  let earlier = null;
  for (const attempt of attemptIds) {
    const { record, problem: unreadable } = readAttempt(entryDir, attempt);
    const isInPair = record && isDecided(record);
    const isNewStart = isInPair && startsBaseline(record);
    if (isNewStart) {
      const { missing } = record.baseline_approval;
      for (const lost of Array.isArray(missing) ? missing : []) accepted.add(unreadableLines.get(lost));
    }
    const finding = isInPair && earlier && !isNewStart ? pairFinding(guard, earlier, record) : null;
    const why = unreadable ?? (!finding && approvesOthers(record) ? APPROVES_OTHERS : null);
    const notCompared = why && `${guard} ${attempt}: cannot be compared: ${why}`;
    if (unreadable) unreadableLines.set(attempt, notCompared);
    if (finding) findings.push(finding);
    if (notCompared) findings.push(notCompared);
    else if (isInPair) earlier = record;
  }
  return findings.filter((line) => !accepted.has(line));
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
