#!/usr/bin/env node
// guard-changes.mjs: lists the recorded guard attempts whose rules or description changed without an approval. It writes nothing.
//
// Usage: node guard-changes.mjs <specs dir>
//   Reads every <slug>.guards.evidence/<KI>/ in the folder. Each attempt that a pinned checker decided (`pass` or `failed`, never
//   custom mode) is compared with the decided attempt before it, and one line is printed for each finding:
//     <slug> <KI>: <attempt> -> <attempt>: changed <the description, rule names>
//       the later attempt has no approval of its own rules and description together; a rule that only one of them has is named too
//     <slug> <KI> <attempt>: cannot be compared: <why>
//       the attempt cannot be read, has no hash in common with the one before it, or has equal hashes that do not show that its
//       rules are the same; the attempts around one that cannot be read are compared with each other
//     <slug>[ <KI>]: cannot be compared: <why>
//       the folder cannot be listed
//   The full hashes are compared when both attempts have them for every rule, else the ones that end at a rule's first blank line.
//   Exit 0: nothing to list. Exit 1: the list was printed. Exit 2: usage error or internal error.
import fs from "node:fs";
import path from "node:path";
import { approvalToken, orderAttempts, readAttempts, recordedRules } from "./guard-record.mjs";

const USAGE = "usage: guard-changes.mjs <specs dir>";
const EVIDENCE_SUFFIX = ".guards.evidence";
const ENTRY_RE = /^KI-\d+$/;
const FULL_HASH = "full_definition_sha256";
const SHORT_HASH = "definition_sha256";
const HASH_FIELDS = [FULL_HASH, SHORT_HASH];
const COVERS_FIELD = "full_definition_covers";
const SHORT_HASHES_UNDECIDED = "Rules.tla changed and the older hashes end at a blank line";
const HASHES_NOT_COVERING = "the recorded hashes do not cover every definition a rule reads";

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isAbsent = (value) => value === undefined || value === null;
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

function holdsResult(dir) {
  try {
    fs.lstatSync(path.join(dir, "result.json"));
    return true;
  } catch (err) {
    return !["ENOENT", "ENOTDIR"].includes(err.code);
  }
}

function ruleProblem(rule) {
  if (!isText(rule.name)) return "a rule has no name";
  if (HASH_FIELDS.some((field) => !isAbsent(rule[field]) && !isText(rule[field]))) return `a hash of rule ${rule.name} is not text`;
  if (HASH_FIELDS.every((field) => isAbsent(rule[field]))) return `rule ${rule.name} has no hash`;
  if (!isAbsent(rule[COVERS_FIELD]) && !["rule", "file"].includes(rule[COVERS_FIELD])) {
    return `${COVERS_FIELD} of rule ${rule.name} is neither rule nor file`;
  }
  return null;
}

function propertyProblem(attempt) {
  const rules = recordedRules(attempt);
  if (!isText(attempt.property?.sha256)) return "it has no sha256 of the description";
  if (rules.length === 0) return "it has no rules";
  const problem = rules.map(ruleProblem).find(Boolean);
  if (problem) return problem;
  const names = rules.map((rule) => rule.name);
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  return repeated === undefined ? null : `it has rule ${repeated} twice`;
}

function unreadableReason({ attempt, missing }, faults) {
  if (missing) return "result.json is missing";
  const fault = faults.find((f) => f.attempt === attempt);
  return fault ? `result.json cannot be read: ${errorText(fault.err)}` : "result.json is not an attempt record";
}

function classify(attempt, faults) {
  if (attempt.unreadable) return { problem: unreadableReason(attempt, faults) };
  if (!["pass", "failed"].includes(attempt.outcome)) return { decided: false };
  const { pinned, mode } = attempt.checker ?? {};
  if (mode === "custom" || pinned === false) return { decided: false };
  if (pinned !== true) return { problem: "it does not say whether its checker was pinned" };
  const problem = propertyProblem(attempt);
  return problem ? { problem } : { decided: true };
}

const hasForEveryRule = (attempt, field) => recordedRules(attempt).every((rule) => !isAbsent(rule[field]));

function isApproved(attempt) {
  const field = HASH_FIELDS.find((f) => hasForEveryRule(attempt, f));
  if (!field) return false;
  const pairs = recordedRules(attempt).map((rule) => [rule.name, rule[field]]);
  return attempt.property_approval?.token === approvalToken(attempt.property.sha256, pairs);
}

function rulesFileHash({ model }) {
  const entries = Array.isArray(model) ? model.filter((entry) => entry?.path === "Rules.tla") : [];
  return entries.length === 1 && isText(entries[0].sha256) ? entries[0].sha256 : null;
}

function comparePair(earlier, later) {
  const was = new Map(recordedRules(earlier).map((rule) => [rule.name, rule]));
  const now = new Map(recordedRules(later).map((rule) => [rule.name, rule]));
  const names = [...new Set([...was.keys(), ...now.keys()])];
  const bothHave = (name, field) => !isAbsent(was.get(name)[field]) && !isAbsent(now.get(name)[field]);
  const isEqual = (name, field) => bothHave(name, field) && was.get(name)[field] === now.get(name)[field];

  const byFullHashes = [earlier, later].every((attempt) => hasForEveryRule(attempt, FULL_HASH));
  const fields = byFullHashes ? [FULL_HASH, SHORT_HASH] : [SHORT_HASH, FULL_HASH];
  const [fileBefore, fileAfter] = [rulesFileHash(earlier), rulesFileHash(later)];
  const filesNamed = fileBefore !== null && fileAfter !== null;
  const sameFile = filesNamed && fileBefore === fileAfter;

  const shared = names.filter((name) => was.has(name) && now.has(name));
  const withoutCommonHash = shared.filter((name) => !fields.some((field) => bothHave(name, field)));
  const isChanged = (name) => {
    if (!shared.includes(name)) return true;
    const field = fields.find((f) => bothHave(name, f));
    const onlyCutDiffers = sameFile && isEqual(name, SHORT_HASH);
    return field !== undefined && !isEqual(name, field) && !onlyCutDiffers;
  };
  const changed = [
    ...(earlier.property.sha256 === later.property.sha256 ? [] : ["the description"]),
    ...names.filter(isChanged),
  ];

  const undecided = () => {
    if (withoutCommonHash.length) return `no hash in common with ${earlier.attempt} for ${withoutCommonHash.join(", ")}`;
    if (changed.length || sameFile || isApproved(later)) return null;
    if (!byFullHashes) return SHORT_HASHES_UNDECIDED;
    if ([earlier, later].every((attempt) => hasForEveryRule(attempt, COVERS_FIELD))) return null;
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
    .filter((name) => !attemptIds.includes(name) && holdsResult(path.join(entryDir, name)))
    .map((name) => `${slug} ${id} ${name}: cannot be compared: the folder name is not an attempt id`);
  const faults = [];
  let earlier = null;
  for (const attempt of readAttempts(entryDir, slug, id, faults)) {
    const state = classify(attempt, faults);
    const pair = state.decided && earlier ? comparePair(earlier, attempt) : { changed: [], problem: null };
    if (pair.changed.length) findings.push(`${slug} ${id}: ${earlier.attempt} -> ${attempt.attempt}: changed ${pair.changed.join(", ")}`);
    const why = state.problem ?? pair.problem;
    if (why) findings.push(`${slug} ${id} ${attempt.attempt}: cannot be compared: ${why}`);
    if (state.decided) earlier = attempt;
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
