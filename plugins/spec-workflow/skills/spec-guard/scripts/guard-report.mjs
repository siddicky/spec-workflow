#!/usr/bin/env node
// guard-report.mjs: writes the recorded guard attempts of a spec into the report of the build they were checked against.
//
// Usage: node guard-report.mjs <specs dir> <slug> <tracker file>
//   Replaces the text of "Checked within bounded models" in the report.md of the slug's last run, which must be closed
//   `complete`. Each entry under <slug>.guards.evidence/ is listed from its latest attempt:
//     - <KI>: checked: <rule names>; bounds <constants>; at <sha12>
//     - <KI>: checked in the model only: ...                  a pass whose model does not agree with the code
//     - <KI>: not checked: failed | blocked (<reason>) | stale (<reason>) | passed on another commit (<sha12>) |
//       recorded before this release; record it again | the attempt cannot be read | the model disagrees with the code |
//       a replay has not finished or could not save its result | no repo of the build matches <alias> |
//       the build's commit <sha12> is not in this repo | Coverage.json changed since the recording; record it again |
//       the covered code is not the build's: <symbol> in <path>, ... | the covered code cannot be compared with the build's (<why>)
//   A pass counts for the build when the code its Coverage.json covers is the same at the build's final head as when it was
//   recorded, no new writer is there, and each covered range is followed at both commits by the same line and by the same
//   first line that is not blank. Without Coverage.json, no file outside .claude/specs/ may differ between the two
//   commits. A pass recorded on another commit than the final head says so after `at <sha12>`:
//     ; the covered code is the same as in the build (<sha12>)
//     ; nothing outside .claude/specs/ differs from the build (<sha12>)
//   Every entry's line ends with what its replays (guard-replay.mjs) say of its model and the code of the build:
//     ; the model agrees with the code (<n> runs)             the latest attempt passed or failed with the model as it is now,
//                                                             and a replay ran the model, driver, view, edit and covered files
//                                                             that the build's final head has
//     ; the model disagrees with the code (replay <id>)       the entry then reads not checked, whatever its attempt says
//     ; the model was not compared with the code at this commit
//   and then with how the changes of its model (guard-mutate.mjs) went:
//     ; mutation: complete (<numbers>), judged at <sha12>     the model, the driver, the view and the edit as they are now, and the
//     ; mutation: open (<numbers>), judged at <sha12>         covered files of the build's final head, are those that were judged
//     ; mutation: not run on this version                     one of them is another
//     ; mutation: not run                                     there is no result, or it cannot be relied on
//   When the folder that the run records is gone, the report is the one beside <tracker file>. When report.md is missing or
//   is another run's, the results go into the tracker's copy, <state folder>/records/<run id>/report.md.
//   Exit 0: the report or the copy was written, or already said the same. Exit 2: refused or failed, and both are unchanged.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { BOUNDED_MODELS_TITLE, boundedModelsSection } from "../../../review-tracker/server/evidence-report.mjs";
import { driftReport, readCoverage } from "./guard-maintain.mjs";
import { orderAttempts, walkModel } from "./guard-record.mjs";
import { mutationState } from "./mutation-results.mjs";
import { conformanceFolder, digestsOf, modelAndCode, modelDigest } from "./replay-results.mjs";

const USAGE = "usage: guard-report.mjs <specs dir> <slug> <tracker file>";
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ENTRY_RE = /^KI-(\d+)$/;
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SPECS_PREFIX = ".claude/specs/";
const STATE_ROOT_NAME = ".spec-ralph";
const EVIDENCE_TITLE = "Evidence by class";
const REPORT_TITLE_PREFIX = "# spec-ralph report: ";
const RUN_LINE_PREFIX = "- run: ";
const CANNOT_READ = "the attempt cannot be read";
const DISAGREES = "the model disagrees with the code";
const NOT_COMPARED = "the model was not compared with the code at this commit";
const UNFINISHED_REPLAY = "a replay has not finished or could not save its result";
const PINNED_CHECKER_MODES = ["local", "container"];
const TLA_STRING_RE = /("(?:[^"\\]|\\.)*(?:"|\\?$))/s;
const LINE_BREAK_RE = /[\r\n\v\f\u0085\u2028\u2029]/;
const GIT_LOCATION_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];

class Refusal extends Error {}
const refuse = (message) => { throw new Refusal(message); };

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const ownValue = (object, key) => (isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined);
const isTextList = (value) => Array.isArray(value) && value.length > 0 && value.every(isText);
const isFullSha = (value) => typeof value === "string" && FULL_SHA_RE.test(value);
const collapseSpace = (text) => text.replace(/[\s\u0085]+/g, " ");
const inline = (text) => collapseSpace(String(text)).trim();
const splitAtStrings = (text) => text.split(TLA_STRING_RE).map((part, i) => ({ part, isString: i % 2 === 1 }));
const inlineOutsideStrings = (text) => splitAtStrings(text).map(({ part, isString }) => (isString ? part : collapseSpace(part))).join("").trim();
const breaksLineInString = (text) => splitAtStrings(text).some(({ part, isString }) => isString && LINE_BREAK_RE.test(part));

function readInput(file, what) {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    return refuse(`cannot read the ${what} ${file}: ${err.message}`);
  }
}

function completedRun(trackerFile, slug) {
  const text = readInput(trackerFile, "tracker file").toString("utf8");
  let doc;
  try { doc = JSON.parse(text); } catch { refuse(`the tracker file ${trackerFile} is not JSON`); }
  const runs = Array.isArray(doc) ? doc : Array.isArray(doc?.runs) ? doc.runs : [doc];
  const run = runs.filter((r) => isObject(r) && r.slug === slug).at(-1);
  if (!run) refuse(`the tracker file ${trackerFile} has no build of ${slug}`);
  if (run.status !== "closed") refuse(`the build of ${slug} is ${run.status ?? "not closed"}, not closed complete`);
  if (run.outcome !== "complete") refuse(`the build of ${slug} is closed with outcome ${run.outcome}, not complete`);
  if (!isText(run.run_id)) refuse(`the build of ${slug} has no run id in ${trackerFile}`);
  return run;
}

function reportFileOf(run) {
  if (isObject(run.repos)) {
    if (!isText(run.state_root)) refuse(`the run ${run.run_id} records no state directory`);
    return path.join(run.state_root, "report.md");
  }
  if (!isText(run.repo)) refuse(`the run ${run.run_id} records no repository`);
  return path.join(run.repo, STATE_ROOT_NAME, "report.md");
}

function buildRepos(run) {
  if (isObject(run.repos)) {
    return Object.entries(run.repos).map(([alias, repo]) => ({ alias, path: repo?.path, finalHead: ownValue(run.final_heads, alias) }));
  }
  return [{ alias: null, path: run.repo, finalHead: run.final_head }];
}

function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function placesOf(run, trackerFile) {
  const reportFile = reportFileOf(run);
  const repos = buildRepos(run);
  const isWorkspace = isObject(run.repos);
  if (isDirectory(isWorkspace ? run.state_root : run.repo)) return { reportFile, repos };
  const beside = path.dirname(path.resolve(trackerFile));
  if (!isWorkspace && path.basename(beside) !== STATE_ROOT_NAME) refuse(`cannot read the report ${reportFile}: ${run.repo} is not there`);
  return { reportFile: path.join(beside, "report.md"), repos: isWorkspace ? repos : [{ ...repos[0], path: path.dirname(beside) }] };
}

function git(cwd, args) {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  try {
    const { error, status, stdout } = spawnSync("git", ["--no-replace-objects", ...args], { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    return { ok: !error && status === 0, stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

function isCommit(cwd, sha) {
  if (!isText(cwd) || !isFullSha(sha)) return false;
  const resolved = git(cwd, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
  return resolved.ok && resolved.stdout.trim() === sha;
}

function isSameOutsideSpecs({ path: cwd, finalHead }, head) {
  if (!isCommit(cwd, head)) return false;
  if (head === finalHead) return true;
  const diff = git(cwd, ["diff", "--no-renames", "--ignore-submodules=none", "--name-only", "-z", finalHead, head]);
  return diff.ok && diff.stdout.split("\0").filter(Boolean).every((file) => file.startsWith(SPECS_PREFIX));
}

function realFolder(dir) {
  try {
    return isText(dir) ? fs.realpathSync(dir) : null;
  } catch {
    return null;
  }
}

const isSameFolder = (a, b) => realFolder(a) !== null && realFolder(a) === realFolder(b);
const aliasName = (alias) => alias ?? "repo";
const noRepoMatches = (alias) => `no repo of the build matches ${inline(aliasName(alias))}`;

function pairRepos(build, recorded) {
  const pairs = new Map();
  const isFree = (repo) => ![...pairs.values()].includes(repo);
  const pairBy = (matches) => {
    for (const record of recorded) {
      if (pairs.has(record)) continue;
      const repo = build.find((candidate) => isFree(candidate) && matches(record, candidate));
      if (repo) pairs.set(record, repo);
    }
  };
  pairBy((record, repo) => record.alias === repo.alias);
  if (build.length === 1 && recorded.length === 1) pairBy(() => true);
  pairBy((record, repo) => isSameFolder(record.path, repo.path));
  return pairs;
}

const isRecordedRepo = (repo) => isObject(repo) && (repo.alias === null || isText(repo.alias)) && isText(repo.head);
const recordedRepos = (attempt) => (Array.isArray(attempt?.repos) && attempt.repos.every(isRecordedRepo) ? attempt.repos : []);

function coveredRepos(aliases, attempt, build) {
  const recorded = recordedRepos(attempt);
  const records = recorded.length ? recorded : aliases.map((alias) => ({ alias }));
  const pairs = pairRepos(build, records);
  return aliases.map((alias) => {
    const record = records.find((candidate) => aliasName(candidate.alias) === alias);
    return [alias, pairs.get(record), record];
  });
}

function readLatestAttempt(entryDir, slug, id) {
  try {
    const latest = orderAttempts(fs.readdirSync(entryDir)).at(-1);
    const attempt = JSON.parse(fs.readFileSync(path.join(entryDir, latest, "result.json"), "utf8"));
    return isObject(attempt) && attempt.slug === slug && attempt.entry === id ? attempt : null;
  } catch {
    return null;
  }
}

function boundsText(lines) {
  return lines
    .map((line) => inlineOutsideStrings(line).replace(/^CONSTANTS?(?:\s+|$)/, ""))
    .filter(Boolean)
    .reduce((items, line) => {
      const startsItem = items.length === 0 || /^(?:\w+\s*(?:=|<-)|(?:ACTION_)?CONSTRAINTS?\b)/.test(line);
      return startsItem ? [...items, line] : [...items.slice(0, -1), `${items.at(-1)} ${line}`];
    }, [])
    .join(", ") || "none";
}

function coverageFileDigest(modelDir) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(path.join(modelDir, "Coverage.json"))).digest("hex");
  } catch (err) {
    return err.code === "ENOENT" ? undefined : null;
  }
}

const rangeKey = (item) => JSON.stringify([item?.repo, item?.path, item?.symbol, item?.head_sha256]);
const rangeName = (item) => `${item?.symbol} in ${item?.head_path ?? item?.path}`;

function compareRanges(now, recorded) {
  const unmatched = Array.isArray(recorded) ? [...recorded] : [];
  const differing = [];
  const same = [];
  now.forEach((item, index) => {
    const at = typeof item.head_sha256 === "string" ? unmatched.findIndex((was) => rangeKey(was) === rangeKey(item)) : -1;
    if (at < 0) differing.push(item);
    else same.push({ item, index, was: unmatched.splice(at, 1)[0] });
  });
  return { differing: (differing.length ? differing : unmatched).map(rangeName), same };
}

function whatFollows(cwd, commit, file, lastLine) {
  const shown = git(cwd, ["cat-file", "blob", `${commit}:${file}`]);
  if (!shown.ok) return null;
  const rest = shown.stdout.replace(/\r?\n$/, "").split(/\r?\n/).slice(lastLine);
  return JSON.stringify([rest[0] ?? null, rest.find((line) => line.trim() !== "") ?? null]);
}

function coveredCodeProblem(modelDir, attempt, build) {
  const cannotCompare = (why) => `the covered code cannot be compared with the build's (${inline(why)})`;
  const { coverage, reason } = readCoverage(modelDir);
  if (!coverage) return cannotCompare(reason);
  const repoPaths = Object.create(null);
  const head = Object.create(null);
  const recordedHead = Object.create(null);
  for (const [alias, repo, record] of coveredRepos(Object.keys(coverage.repos), attempt, build)) {
    if (!repo) return noRepoMatches(alias);
    repoPaths[alias] = repo.path;
    head[alias] = repo.finalHead;
    recordedHead[alias] = record.head;
  }
  let report;
  try {
    report = driftReport(coverage, repoPaths, { head });
  } catch (err) {
    return cannotCompare(err.message);
  }
  if (report.reason) return cannotCompare(report.reason);
  const ranges = compareRanges(report.state.items, attempt.coverage?.items);
  const followedByOther = [];
  for (const { item, index, was } of ranges.same) {
    const alias = item.repo;
    if (recordedHead[alias] === head[alias]) continue;
    const [first, last] = coverage.items[index].head_lines ?? coverage.items[index].lines;
    const followingAt = (commit, place) => whatFollows(repoPaths[alias], commit, place.head_path, place.head_line + last - first);
    const before = followingAt(recordedHead[alias], was);
    if (before === null) return cannotCompare(`${was.head_path} cannot be read at ${recordedHead[alias].slice(0, 12)}`);
    const after = followingAt(head[alias], item);
    if (after === null) return cannotCompare(`${item.head_path} cannot be read at ${head[alias].slice(0, 12)}`);
    if (before !== after) followedByOther.push(rangeName(item));
  }
  const differing = [
    ...ranges.differing,
    ...followedByOther,
    ...report.writers.map((writer) => `new writer in ${writer.path}:${writer.line}`),
  ];
  return differing.length ? `the covered code is not the build's: ${differing.map(inline).join(", ")}` : null;
}

/** Runs at most one name-only diff per repository of the build, and none for a repository at its final head. */
function bindToBuild(attempt, build, modelDir) {
  const onAnotherCommit = (head) => ({ why: `passed on another commit (${isFullSha(head) ? head.slice(0, 12) : "unknown"})` });
  const recorded = attempt.repos;
  const pairs = pairRepos(build, recorded);
  const stray = recorded.find((record) => !pairs.has(record));
  if (stray) return { why: noRepoMatches(stray.alias) };
  const repos = build.map((repo) => ({ repo, head: recorded.find((record) => pairs.get(record) === repo)?.head }));
  const bound = repos.filter(({ head }) => head !== undefined);
  if (bound.length === 0) return onAnotherCommit();
  const unnamed = bound.find(({ repo, head }) => !isFullSha(head) || !isFullSha(repo.finalHead));
  if (unnamed) return onAnotherCommit(unnamed.head);
  const gone = bound.find(({ repo }) => !isCommit(repo.path, repo.finalHead));
  if (gone) return { why: `the build's commit ${gone.repo.finalHead.slice(0, 12)} is not in this repo` };

  const recordedCoverage = Array.isArray(attempt.model) ? attempt.model.find((entry) => entry?.path === "Coverage.json")?.sha256 : undefined;
  const currentCoverage = coverageFileDigest(modelDir);
  const isCovered = Boolean(attempt.coverage) || recordedCoverage !== undefined || currentCoverage !== undefined;
  if (isCovered) {
    if (typeof recordedCoverage !== "string" || recordedCoverage !== currentCoverage) return { why: "Coverage.json changed since the recording; record it again" };
    const why = coveredCodeProblem(modelDir, attempt, build);
    if (why) return { why };
  } else {
    const other = repos.find(({ repo, head }) => !isSameOutsideSpecs(repo, head));
    if (other) return onAnotherCommit(other.head);
  }
  const { repo, head } = bound.find((pair) => pair.head !== pair.repo.finalHead) ?? bound[0];
  const same = isCovered ? "the covered code is the same as in the build" : "nothing outside .claude/specs/ differs from the build";
  return { commit: head, since: head === repo.finalHead ? "" : `; ${same} (${repo.finalHead.slice(0, 12)})` };
}

function passEntry(id, attempt, build, modelDir) {
  const { checker, bounds } = attempt;
  const rules = Array.isArray(attempt.property?.rules) ? attempt.property.rules.map((rule) => rule?.name) : [];
  const readable = isObject(checker) && typeof checker.pinned === "boolean" && [...PINNED_CHECKER_MODES, "custom"].includes(checker.mode)
    && isTextList(rules) && isTextList(bounds) && !bounds.some(breaksLineInString)
    && Array.isArray(attempt.repos) && attempt.repos.every(isRecordedRepo);
  if (!readable) return { id, checked: false, why: CANNOT_READ };
  if (!checker.pinned || !PINNED_CHECKER_MODES.includes(checker.mode)) return { id, checked: false, why: "blocked (unpinned checker)" };
  if (attempt.bounds_without_comments !== true) return { id, checked: false, why: "recorded before this release; record it again" };
  const { why, commit, since } = bindToBuild(attempt, build, modelDir);
  if (why) return { id, checked: false, why };
  return { id, checked: true, rules: rules.map(inline), bounds: boundsText(bounds), commit, since };
}

function reportEntry(id, attempt, build, modelDir) {
  if (attempt?.outcome === "pass") return passEntry(id, attempt, build, modelDir);
  if (attempt?.outcome === "failed") return { id, checked: false, why: "failed" };
  if (attempt?.outcome === "blocked" || attempt?.outcome === "stale") {
    const reason = isText(attempt.reason) ? inline(attempt.reason) : "no reason recorded";
    return { id, checked: false, why: `${attempt.outcome} (${reason})` };
  }
  return { id, checked: false, why: CANNOT_READ };
}

function coveredRepo(modelDir, attempt, build) {
  const aliases = Object.keys(readCoverage(modelDir).coverage?.repos ?? {});
  return aliases.length === 1 ? coveredRepos(aliases, attempt, build)[0][1] : undefined;
}

function currentModelDigest(modelDir) {
  const { entries, special } = walkModel(modelDir);
  const isWhole = special.length === 0 && entries.every((entry) => entry.sha256 !== null);
  return isWhole ? modelDigest(entries) : null;
}

function takeDigests(options) {
  try {
    return digestsOf(options);
  } catch {
    return null;
  }
}

function currentGuard({ specsDir, slug, id, modelDir, attempt, build }) {
  const repo = coveredRepo(modelDir, attempt, build);
  const model = currentModelDigest(modelDir);
  const folder = conformanceFolder(specsDir, slug, id);
  return { specsDir, slug, id, repo, model, digests: takeDigests({ model, modelDir, folder, repo: repo?.path, commit: repo?.finalHead }) };
}

function askReplays({ specsDir, slug, id, digests }) {
  try {
    return modelAndCode({ specsDir, slug, id, digests });
  } catch {
    return { state: "not compared" };
  }
}

function mutationText(guard) {
  const { state, text, commit } = mutationState(guard);
  if (state === "changed") return "not run on this version";
  return commit === null ? "not run" : `${text}, judged at ${commit.slice(0, 12)}`;
}

function withModelAndCode(entry, attempt, guard) {
  const { repo, model } = guard;
  const { state, id: replay, runs, openClaim } = askReplays(guard);
  if (state === "disagrees") return { id: entry.id, checked: false, why: DISAGREES, modelAndCode: `${DISAGREES} (replay ${replay ?? "unknown"})` };
  if (entry.checked && openClaim !== undefined) return { id: entry.id, checked: false, why: UNFINISHED_REPLAY, modelAndCode: NOT_COMPARED };
  const isCurrent = ["pass", "failed"].includes(attempt?.outcome) && attempt.model_digest === model;
  const agrees = state === "agrees" && isCurrent && isFullSha(repo?.finalHead);
  return { ...entry, model_only: entry.checked && !agrees, modelAndCode: agrees ? `the model agrees with the code (${runs} runs)` : NOT_COMPARED };
}

function entryIds(evidenceDir) {
  let names;
  try {
    names = fs.readdirSync(evidenceDir);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    return refuse(`cannot read ${evidenceDir}: ${err.message}`);
  }
  const numberOf = (id) => Number(ENTRY_RE.exec(id)[1]);
  return names.filter((name) => ENTRY_RE.test(name)).sort((a, b) => numberOf(a) - numberOf(b));
}

// The report is handled as latin1 text, one character per byte, so that bytes outside the section survive as they are.
const fromBytes = (bytes) => bytes.toString("latin1");
const toBytes = (text) => Buffer.from(text, "latin1");
const asReadable = (byteText) => inline(toBytes(byteText).toString("utf8"));

function runOfReport(report) {
  const lines = report.split("\n");
  const title = lines[0].startsWith(REPORT_TITLE_PREFIX) ? asReadable(lines[0].slice(REPORT_TITLE_PREFIX.length)) : null;
  const runLine = lines.find((line) => line.startsWith(RUN_LINE_PREFIX));
  return { title, runId: runLine === undefined ? null : asReadable(runLine.slice(RUN_LINE_PREFIX.length)) };
}

function otherReport(report, run, reportFile) {
  const { title, runId } = runOfReport(report);
  if (title === run.slug && runId === run.run_id) return null;
  return `${reportFile} is the report of run ${runId ?? "(no run line)"} of ${title ?? "(no report title)"}, not of run ${run.run_id} of ${run.slug}`;
}

function readReport(file) {
  try {
    return { text: fromBytes(fs.readFileSync(file)) };
  } catch (err) {
    const why = `cannot read the report ${file}: ${err.message}`;
    return err.code === "ENOENT" ? { missing: why } : refuse(why);
  }
}

function fencedLines(lines) {
  const fenced = new Set();
  for (let open = 0; open < lines.length; open++) {
    const [, fence] = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(lines[open]) ?? [];
    if (!fence) continue;
    const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
    const close = lines.findIndex((line, i) => i > open && closing.test(line));
    if (close === -1) continue;
    for (let i = open; i <= close; i++) fenced.add(i);
    open = close;
  }
  return fenced;
}

function headingsOf(report) {
  const headings = [];
  const rawLines = report.split("\n");
  const lines = rawLines.map((line) => line.replace(/\r$/, ""));
  const fenced = fencedLines(lines);
  let start = 0;
  for (const [i, line] of lines.entries()) {
    const next = start + rawLines[i].length + 1;
    const match = fenced.has(i) ? null : /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    if (match) headings.push({ level: match[1].length, text: (match[2] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim(), start, next });
    start = next;
  }
  return headings;
}

function sectionBody(entries) {
  const [, label, blank, ...lines] = boundedModelsSection(entries);
  return [label, blank, ...lines.map((line, i) => (entries[i] ? `${line}${entries[i].since ?? ""}; ${entries[i].modelAndCode}; mutation: ${entries[i].mutation}` : line))];
}

function withEntries(report, entries, reportFile) {
  const headings = headingsOf(report);
  const titles = headings.flatMap((h, i) => (h.level === 3 && h.text === BOUNDED_MODELS_TITLE ? [i] : []));
  if (titles.length > 1) refuse(`${reportFile} has ${titles.length} "${BOUNDED_MODELS_TITLE}" sections`);
  const [at] = titles;
  const parent = headings.slice(0, at ?? 0).findLast((h) => h.level <= 2);
  if (at === undefined || parent?.level !== 2 || parent.text !== EVIDENCE_TITLE) {
    refuse(`${reportFile} has no "${BOUNDED_MODELS_TITLE}" section inside "${EVIDENCE_TITLE}"`);
  }
  const following = headings.slice(at + 1).find((h) => h.level === 2 || h.level === 3);
  const text = fromBytes(Buffer.from(`${sectionBody(entries).join("\n")}\n${following ? "\n" : ""}`, "utf8"));
  const before = report.slice(0, headings[at].next);
  return `${before}${before.endsWith("\n") ? "" : "\n"}${text}${following ? report.slice(following.start) : ""}`;
}

function replaceFile(file, bytes) {
  const target = fs.realpathSync(file);
  const temporary = `${target}.tmp.${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temporary, bytes, { flag: "wx", mode: fs.statSync(target).mode });
    fs.renameSync(temporary, target);
  } catch (err) {
    fs.rmSync(temporary, { force: true });
    throw err;
  }
}

function writeSection(file, report, entries) {
  const updated = withEntries(report, entries, file);
  if (updated === report) return false;
  replaceFile(file, toBytes(updated));
  return true;
}

function stateFolder() {
  const { REVIEW_TRACKER_STATE_DIR, XDG_STATE_HOME } = process.env;
  return REVIEW_TRACKER_STATE_DIR || path.join(XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "review-tracker");
}

function updateCopy(copyFile, run, entries) {
  try {
    if (!fs.existsSync(copyFile)) return;
    const report = fromBytes(fs.readFileSync(copyFile));
    const other = otherReport(report, run, copyFile);
    if (other) refuse(other);
    writeSection(copyFile, report, entries);
  } catch (err) {
    console.error(`guard-report: the tracker's copy ${copyFile} was not updated: ${err.message}`);
  }
}

function writeResults({ run, reportFile, entries, summary }) {
  const copyFile = path.join(stateFolder(), "records", run.run_id, "report.md");
  const own = readReport(reportFile);
  const notOwn = own.missing ?? otherReport(own.text, run, reportFile);
  if (!notOwn) {
    const wrote = writeSection(reportFile, own.text, entries);
    console.log(wrote ? `guard-report: wrote ${reportFile} (${summary})` : `guard-report: ${reportFile} already up to date (${summary})`);
    updateCopy(copyFile, run, entries);
    return;
  }
  const { text: copy } = readReport(copyFile);
  const isCopyOfRun = copy !== undefined && otherReport(copy, run, copyFile) === null;
  if (!isCopyOfRun) refuse(`${notOwn} and the tracker has no copy of the report of run ${run.run_id}`);
  let wrote;
  try {
    wrote = writeSection(copyFile, copy, entries);
  } catch (err) {
    refuse(`cannot write the tracker's copy ${copyFile}: ${err.message}`);
  }
  const found = own.missing ? "is missing" : `is of run ${runOfReport(own.text).runId ?? "(no run line)"}`;
  const done = wrote ? `wrote the tracker's copy ${copyFile}` : `the tracker's copy ${copyFile} is already up to date`;
  console.log(`guard-report: ${reportFile} ${found}; ${done} (${summary})`);
}

function main(args) {
  if (args.length !== 3 || args.some((arg) => arg === "")) refuse(USAGE);
  const [specsDir, slug, trackerFile] = args;
  if (!SLUG_RE.test(slug)) refuse(`not a slug: ${slug}`);
  const run = completedRun(trackerFile, slug);
  const { reportFile, repos: build } = placesOf(run, trackerFile);
  const evidenceDir = path.join(specsDir, `${slug}.guards.evidence`);
  const entries = entryIds(evidenceDir).map((id) => {
    const attempt = readLatestAttempt(path.join(evidenceDir, id), slug, id);
    const modelDir = path.join(specsDir, `${slug}.guards`, id);
    const guard = currentGuard({ specsDir, slug, id, modelDir, attempt, build });
    return { ...withModelAndCode(reportEntry(id, attempt, build, modelDir), attempt, guard), mutation: mutationText(guard) };
  });

  const checked = entries.filter((entry) => entry.checked && !entry.model_only).length;
  const modelOnly = entries.filter((entry) => entry.model_only).length;
  const summary = `${checked} checked, ${modelOnly} checked in the model only, ${entries.length - checked - modelOnly} not checked`;
  writeResults({ run, reportFile, entries, summary });
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(`guard-report: ${err instanceof Refusal ? "refused" : "failed"}: ${err.message}`);
  process.exitCode = 2;
}
