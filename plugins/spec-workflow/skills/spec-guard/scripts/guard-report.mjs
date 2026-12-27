#!/usr/bin/env node
// guard-report.mjs: writes the recorded guard attempts of a spec into the report of the build they were checked against.
//
// Usage: node guard-report.mjs <specs dir> <slug> <tracker file>
//   Replaces the text of "Checked within bounded models" in the report.md of the slug's last run, which must be closed
//   `complete`. Each entry under <slug>.guards.evidence/ is listed from its latest attempt:
//     - <KI>: checked: <rule names>; bounds <constants>; at <sha12>
//     - <KI>: not checked: failed | blocked (<reason>) | stale (<reason>) | passed on another commit (<sha12>) |
//       recorded before this release; record it again | the attempt cannot be read | the model disagrees with the code |
//       a replay has not finished or could not save its result
//   Every entry's line ends with what its replays (guard-replay.mjs) say of its model and the code of the build:
//     ; the model agrees with the code (<n> runs)             the model as it is now, which is the one the attempt passed with,
//                                                             and the code of the build's final head, by a replay on that head
//                                                             or on a later commit that changed nothing but .claude/specs/
//     ; the model disagrees with the code (replay <id>)       the entry then reads not checked, whatever its attempt says
//     ; the model was not compared with the code at this commit
//   and then with how the changes of its model (guard-mutate.mjs) went:
//     ; mutation: complete (<numbers>), judged at <sha12>     the model, the driver, the view and the edit as they are now, and the
//     ; mutation: open (<numbers>), judged at <sha12>         covered files of the build's final head, are those that were judged
//     ; mutation: not run on this version                     one of them is another
//     ; mutation: not run                                     there is no result, or it cannot be relied on
//   Exit 0: the report was written, or already said the same. Exit 2: refused or failed, and the report is unchanged.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { BOUNDED_MODELS_TITLE, boundedModelsSection } from "../../../review-tracker/server/evidence-report.mjs";
import { readCoverage } from "./guard-maintain.mjs";
import { orderAttempts, walkModel } from "./guard-record.mjs";
import { mutationState } from "./mutation-results.mjs";
import { conformanceFolder, digestsOf, modelAndCode, modelDigest } from "./replay-results.mjs";

const USAGE = "usage: guard-report.mjs <specs dir> <slug> <tracker file>";
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ENTRY_RE = /^KI-(\d+)$/;
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SPECS_PREFIX = ".claude/specs/";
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
  return path.join(run.repo, ".spec-ralph", "report.md");
}

function buildRepos(run) {
  if (isObject(run.repos)) {
    return Object.entries(run.repos).map(([alias, repo]) => ({ alias, path: repo?.path, finalHead: ownValue(run.final_heads, alias) }));
  }
  return [{ alias: null, path: run.repo, finalHead: run.final_head }];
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
  if (!isFullSha(sha)) return false;
  const resolved = git(cwd, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
  return resolved.ok && resolved.stdout.trim() === sha;
}

function isBuildCommit({ path: cwd, finalHead }, head) {
  if (!isText(cwd) || !isCommit(cwd, finalHead) || !isCommit(cwd, head)) return false;
  if (head === finalHead) return true;
  if (!git(cwd, ["merge-base", "--is-ancestor", finalHead, head]).ok) return false;
  const diff = git(cwd, ["diff", "--no-renames", "--ignore-submodules=none", "--name-only", "-z", finalHead, head]);
  return diff.ok && diff.stdout.split("\0").filter(Boolean).every((file) => file.startsWith(SPECS_PREFIX));
}

function commitBinding(repos, recorded) {
  const pairs = repos.map((repo) => {
    const matches = recorded.filter((r) => r.alias === repo.alias);
    return { repo, head: matches.length === 1 ? matches[0].head : undefined };
  });
  const failed = pairs.find(({ repo, head }) => !isBuildCommit(repo, head))
    ?? recorded.find((r) => !repos.some((repo) => repo.alias === r.alias));
  const { head } = failed ?? pairs[0] ?? {};
  return { onBuild: !failed && pairs.length > 0, commit: isFullSha(head) ? head : "unknown" };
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

const isRecordedRepo = (repo) => isObject(repo) && (repo.alias === null || isText(repo.alias)) && isText(repo.head);

function passEntry(id, attempt, repos) {
  const { checker, bounds } = attempt;
  const rules = Array.isArray(attempt.property?.rules) ? attempt.property.rules.map((rule) => rule?.name) : [];
  const readable = isObject(checker) && typeof checker.pinned === "boolean" && [...PINNED_CHECKER_MODES, "custom"].includes(checker.mode)
    && isTextList(rules) && isTextList(bounds) && !bounds.some(breaksLineInString)
    && Array.isArray(attempt.repos) && attempt.repos.every(isRecordedRepo);
  if (!readable) return { id, checked: false, why: CANNOT_READ };
  if (!checker.pinned || !PINNED_CHECKER_MODES.includes(checker.mode)) return { id, checked: false, why: "blocked (unpinned checker)" };
  if (attempt.bounds_without_comments !== true) return { id, checked: false, why: "recorded before this release; record it again" };
  const { onBuild, commit } = commitBinding(repos, attempt.repos);
  if (!onBuild) return { id, checked: false, why: `passed on another commit (${commit.slice(0, 12)})` };
  return { id, checked: true, rules: rules.map(inline), bounds: boundsText(bounds), commit };
}

function reportEntry(id, attempt, repos) {
  if (attempt?.outcome === "pass") return passEntry(id, attempt, repos);
  if (attempt?.outcome === "failed") return { id, checked: false, why: "failed" };
  if (attempt?.outcome === "blocked" || attempt?.outcome === "stale") {
    const reason = isText(attempt.reason) ? inline(attempt.reason) : "no reason recorded";
    return { id, checked: false, why: `${attempt.outcome} (${reason})` };
  }
  return { id, checked: false, why: CANNOT_READ };
}

function coveredRepo(modelDir, repos) {
  const aliases = Object.keys(readCoverage(modelDir).coverage?.repos ?? {});
  return aliases.length === 1 ? repos.find(({ alias }) => (alias ?? "repo") === aliases[0]) : undefined;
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

function currentGuard({ specsDir, slug, id, repos }) {
  const modelDir = path.join(specsDir, `${slug}.guards`, id);
  const repo = coveredRepo(modelDir, repos);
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
  const { state, id: replay, commit, runs, openClaim } = askReplays(guard);
  if (state === "disagrees") return { id: entry.id, checked: false, why: DISAGREES, modelAndCode: `${DISAGREES} (replay ${replay ?? "unknown"})` };
  if (entry.checked && openClaim !== undefined) return { id: entry.id, checked: false, why: UNFINISHED_REPLAY, modelAndCode: NOT_COMPARED };
  const isOfBuild = repo !== undefined && isBuildCommit(repo, commit ?? repo.finalHead);
  const agrees = state === "agrees" && attempt?.outcome === "pass" && attempt.model_digest === model && isOfBuild;
  return { ...entry, modelAndCode: agrees ? `the model agrees with the code (${runs} runs)` : NOT_COMPARED };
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

function checkReportIsOf(report, run, reportFile) {
  const lines = report.split("\n");
  const title = lines[0].startsWith(REPORT_TITLE_PREFIX) ? asReadable(lines[0].slice(REPORT_TITLE_PREFIX.length)) : null;
  const runLine = lines.find((line) => line.startsWith(RUN_LINE_PREFIX));
  const runId = runLine === undefined ? null : asReadable(runLine.slice(RUN_LINE_PREFIX.length));
  if (title === run.slug && runId === run.run_id) return;
  refuse(`${reportFile} is the report of run ${runId ?? "(no run line)"} of ${title ?? "(no report title)"}, not of run ${run.run_id} of ${run.slug}`);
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
  return [label, blank, ...lines.map((line, i) => (entries[i] ? `${line}; ${entries[i].modelAndCode}; mutation: ${entries[i].mutation}` : line))];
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

function main(args) {
  if (args.length !== 3 || args.some((arg) => arg === "")) refuse(USAGE);
  const [specsDir, slug, trackerFile] = args;
  if (!SLUG_RE.test(slug)) refuse(`not a slug: ${slug}`);
  const run = completedRun(trackerFile, slug);
  const reportFile = reportFileOf(run);
  const evidenceDir = path.join(specsDir, `${slug}.guards.evidence`);
  const repos = buildRepos(run);
  const entries = entryIds(evidenceDir).map((id) => {
    const attempt = readLatestAttempt(path.join(evidenceDir, id), slug, id);
    const guard = currentGuard({ specsDir, slug, id, repos });
    return { ...withModelAndCode(reportEntry(id, attempt, repos), attempt, guard), mutation: mutationText(guard) };
  });

  const report = fromBytes(readInput(reportFile, "report"));
  checkReportIsOf(report, run, reportFile);
  const updated = withEntries(report, entries, reportFile);
  const checked = entries.filter((entry) => entry.checked).length;
  const summary = `${checked} checked, ${entries.length - checked} not checked`;
  if (updated === report) {
    console.log(`guard-report: ${reportFile} already up to date (${summary})`);
    return;
  }
  replaceFile(reportFile, toBytes(updated));
  console.log(`guard-report: wrote ${reportFile} (${summary})`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(`guard-report: ${err instanceof Refusal ? "refused" : "failed"}: ${err.message}`);
  process.exitCode = 2;
}
