/**
 * The results of a guard's replays: how one is stored, what it was made from, and what all of them together say about the model
 * and the code. The recorder imports this module, so nothing here may lead to an import of `guard-record.mjs`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { modelDirDigest } from "./conformance/traces.mjs";
import { readCoverage } from "./guard-maintain.mjs";
import { driverFilesOf } from "./replay-verdict.mjs";

const RESULT_NAME = /^((\d{8}T\d{6}Z)-(\d{3,}))\.json(\.tmp)?$/;
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERDICTS = ["agrees", "disagrees", "not established"];
const NOT_COMPARED = "model not compared with the code";
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024;

/** The recorder's own guard is compared with the code by a harness of its own, which writes `conformance.json`. */
const RECORDER_GUARD = { slug: "guard-integrity", id: "KI-69", recorder: "plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs", report: "conformance.json" };

/** The variables by which git uses another repo than the one of its working directory. */
export const REPO_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"];

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isSha256 = (value) => typeof value === "string" && SHA256.test(value);
const isCommit = (value) => typeof value === "string" && FULL_COMMIT.test(value);
const readOr = (fallback, read) => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

export const conformanceFolder = (specsDir, slug, id) => path.join(specsDir, `${slug}.conformance`, id);

/** The recorder's `model_digest` of the entries that its `walkModel` lists. */
export const modelDigest = (entries) => sha256(JSON.stringify(entries));

/** What git prints, as bytes, and its exit code, which is null when git did not run. */
function askGit(cwd, ...args) {
  const env = { ...process.env, GIT_LITERAL_PATHSPECS: "1" };
  for (const name of REPO_VARIABLES) delete env[name];
  const run = readOr(null, () => spawnSync("git", ["--no-replace-objects", ...args], { cwd, env, maxBuffer: MAX_GIT_OUTPUT_BYTES, stdio: ["ignore", "pipe", "ignore"] }));
  return { status: run === null || run.error ? null : run.status, output: run?.stdout ?? Buffer.alloc(0) };
}

const digestOfFile = (file) => readOr(null, () => (fs.statSync(file).isFile() ? sha256(fs.readFileSync(file)) : null));

function digestAtCommit(repo, commit, file) {
  const listed = askGit(repo, "ls-tree", "-z", "--full-tree", commit, "--", file);
  const [, oid, name] = /^100(?:644|755) blob ([0-9a-f]+)\t([^\0]*)\0$/.exec(listed.output.toString("utf8")) ?? [];
  if (listed.status !== 0 || name !== file) return null;
  const blob = askGit(repo, "cat-file", "blob", oid);
  return blob.status === 0 ? sha256(blob.output) : null;
}

function driverDigest(folder) {
  const names = readOr([], () => driverFilesOf(folder).names);
  const files = names.map((name) => [name, digestOfFile(path.join(folder, name))]);
  return files.length > 0 && files.every(([, digest]) => digest !== null) ? sha256(JSON.stringify(files)) : null;
}

/**
 * The sha256 of everything a replay is made from: `{model, driver, view, edit, code: {<path>: sha256}}`. One that cannot be taken
 * is null. `model` is handed in, because only the recorder's `walkModel` lists the folder as the recorder does. The driver's is that
 * of the JSON text of `[name, sha256]` per file, in the order of `driverFilesOf`. The covered files are read at the commit.
 */
export function digestsOf({ model, modelDir, folder, repo, commit }) {
  const items = readCoverage(modelDir).coverage?.items ?? [];
  const covered = [...new Set(items.map((item) => item.path))].sort();
  return {
    model: isSha256(model) ? model : null,
    driver: driverDigest(folder),
    view: digestOfFile(path.join(folder, "replay.json")),
    edit: digestOfFile(path.join(folder, "edit.json")),
    code: Object.fromEntries(covered.map((file) => [file, digestAtCommit(repo, commit, file)])),
  };
}

function partsOf(digests) {
  const { model, driver, view, edit, code } = isObject(digests) ? digests : {};
  const files = isObject(code) ? Object.entries(code).map(([file, digest]) => [`the code file ${file}`, digest]) : [];
  return new Map([["the model", model], ["the driver", driver], ["the view", view], ["the edit", edit], ...(files.length ? files : [["the list of code files", null]])]);
}

/** The names of what differs between two results of `digestsOf`. A digest that is missing on either side differs. */
export function differingParts(earlier, later) {
  const [was, now] = [earlier, later].map(partsOf);
  return [...new Set([...was.keys(), ...now.keys()])].filter((part) => !isSha256(was.get(part)) || was.get(part) !== now.get(part));
}

function compareIds(a, b) {
  if (a.time !== b.time) return a.time < b.time ? -1 : 1;
  return a.count < b.count ? -1 : Number(a.count > b.count);
}

/** The ids that the names of files in a results folder take, the earliest first. */
const idsIn = (names) => names.map((name) => RESULT_NAME.exec(name)).filter(Boolean)
  .map(([, id, time, count, unfinished]) => ({ id, time, count: BigInt(count), isFinished: unfinished === undefined })).sort(compareIds);

function idAfter(last) {
  const time = `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
  const next = last === undefined || last.time < time ? { time, count: 1n } : { time: last.time, count: last.count + 1n };
  return `${next.time}-${String(next.count).padStart(3, "0")}`;
}

/** Makes the new file from which the result `id` is renamed, or returns null when another replay has that id. */
function claimId(results, id) {
  const temporary = path.join(results, `${id}.json.tmp`);
  try {
    fs.closeSync(fs.openSync(temporary, "wx"));
  } catch (err) {
    if (err.code === "EEXIST") return null;
    throw err;
  }
  if (fs.lstatSync(path.join(results, `${id}.json`), { throwIfNoEntry: false }) === undefined) return temporary;
  fs.unlinkSync(temporary);
  return null;
}

/**
 * Stores a replay's result as `results/<id>.json` in the guard's conformance folder and returns its id, which comes after every id
 * that is there. The file appears whole, and one that exists is never touched.
 */
export function addResult(folder, result) {
  const results = path.join(folder, "results");
  fs.mkdirSync(results, { recursive: true });
  let id;
  let temporary = null;
  while (temporary === null) {
    id = idAfter(idsIn(fs.readdirSync(results)).at(-1));
    temporary = claimId(results, id);
  }
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(result, null, 2)}\n`);
    fs.renameSync(temporary, path.join(results, `${id}.json`));
  } catch (err) {
    fs.rmSync(temporary, { force: true });
    throw err;
  }
  return id;
}

/** The names in the results folder, none when there is no such folder. Throws when a folder on the way is there and cannot be listed. */
function listResults(folder) {
  let names = [];
  for (const place of [path.dirname(folder), folder, path.join(folder, "results")]) {
    if (fs.lstatSync(place, { throwIfNoEntry: false }) === undefined) return [];
    names = fs.readdirSync(place);
  }
  return names;
}

const isAgreement = ({ verdict, reason, commit, facts }) =>
  verdict === "agrees" && reason === null && isCommit(commit) && Number.isInteger(facts?.runs) && facts.runs > 0 && facts.first_rejected === null;

function readResult(folder, id) {
  const result = readOr(null, () => JSON.parse(fs.readFileSync(path.join(folder, "results", `${id}.json`), "utf8")));
  const isReadable = isObject(result) && VERDICTS.includes(result.verdict) && (result.verdict !== "agrees" || isAgreement(result));
  return isReadable ? { ...result, id } : { id, verdict: "disagrees", isUnreadable: true };
}

/** Whether git can tell that `commit` is not in the history of `later`: both are there and no history is cut off. */
function isKnownNotToPrecede(repo, commit, later) {
  if (typeof repo !== "string" || askGit(repo, "rev-parse", "--is-shallow-repository").output.toString("utf8").trim() !== "false") return false;
  return askGit(repo, "merge-base", "--is-ancestor", commit, later).status === 1;
}

function endsDisagreement(agreement, disagreement, specsDir) {
  if (!isCommit(disagreement.commit) || differingParts(agreement.digests, agreement.digests).length > 0) return false;
  return agreement.commit === disagreement.commit
    || [specsDir, agreement.repo].some((repo) => isKnownNotToPrecede(repo, agreement.commit, disagreement.commit));
}

const answer = (state, text, { id = null, commit = null, runs = null } = {}) => ({ state, text, id, commit, runs });
const notCompared = (reason, of) => answer("not compared", reason ? `${NOT_COMPARED}: ${reason}` : NOT_COMPARED, of);
const changedSince = (parts, of) => answer("changed", `no longer current: ${parts.join(", ")} changed since replay ${of.id}`, of);

function disagrees({ id, commit, facts, isUnreadable }) {
  const { run, line } = facts?.first_rejected ?? {};
  const place = isUnreadable ? ", which cannot be read" : run === undefined ? "" : `, run ${run}, line ${line}`;
  return answer("disagrees", `disagrees with the code (replay ${id}${place})`, { id, commit, runs: facts?.runs });
}

/** The digest that `modelDigest` gives for a folder of plain files. */
const digestOfPlainFolder = (dir) => modelDigest(fs.readdirSync(dir).sort().map((name) => ({ path: name, sha256: sha256(fs.readFileSync(path.join(dir, name))) })));

function readRecorderGuard({ specsDir, slug, id, digests }) {
  const { recorder, report } = RECORDER_GUARD;
  let content;
  try {
    content = JSON.parse(fs.readFileSync(path.join(conformanceFolder(specsDir, slug, id), report), "utf8"));
  } catch (err) {
    return notCompared(err.code === "ENOENT" ? null : `${report} cannot be read: ${err.code ?? "it is not JSON"}`);
  }
  const verdict = typeof content?.verdict === "string" ? content.verdict : `${report} has no verdict`;
  if (!verdict.startsWith("conformance tested:")) return notCompared(verdict);

  const modelDir = path.join(specsDir, `${slug}.guards`, id);
  const isSameModel = readOr(false, () => digestOfPlainFolder(modelDir) === digests.model && modelDirDigest(modelDir) === content.model_dir_digest);
  const recorderDigest = content.recorder?.sha256;
  const isSameRecorder = isSha256(recorderDigest) && recorderDigest === digests?.code?.[recorder];
  const of = { id: report, runs: content.base?.traces_run };
  const changed = [...(isSameModel ? [] : ["the model"]), ...(isSameRecorder ? [] : [`the code file ${recorder}`])];
  if (changed.length) return changedSince(changed, of);
  return answer("agrees", `agreed with the code at recorder ${recorderDigest.slice(0, 12)} in ${of.runs} runs (replay ${report})`, of);
}

/**
 * What the replays of a guard say about its model and the code that `digests`, a result of `digestsOf`, stands for. Returns
 * `{state, text, id, commit, runs}`: the state is `agrees`, `disagrees`, `changed` or `not compared`, the text says it in one line,
 * and the rest is of the replay it rests on, or null.
 *
 * A result that cannot be read, or a results folder that cannot be listed, counts as a disagreement. One ends only with a later
 * agreement that has every digest, on the same commit or on one that is not in its history. While that cannot be told, as for a
 * result that cannot be read, it goes on.
 */
export function modelAndCode({ specsDir, slug, id, digests }) {
  if (slug === RECORDER_GUARD.slug && id === RECORDER_GUARD.id) return readRecorderGuard({ specsDir, slug, id, digests });
  const folder = conformanceFolder(specsDir, slug, id);
  let names;
  try {
    names = listResults(folder);
  } catch (err) {
    return answer("disagrees", `disagrees with the code (the results of its replays cannot be listed: ${err.code ?? err.message})`);
  }
  const results = idsIn(names).filter(({ isFinished }) => isFinished).map((one) => readResult(folder, one.id));
  const isOpen = (result, n) => result.verdict === "disagrees"
    && !results.slice(n + 1).some((later) => later.verdict === "agrees" && endsDisagreement(later, result, specsDir));
  const open = results.findLast(isOpen);
  if (open) return disagrees(open);

  const latest = results.at(-1);
  if (latest === undefined) return notCompared(null);
  const of = { id: latest.id, commit: latest.commit, runs: latest.facts?.runs };
  if (latest.verdict !== "agrees") return notCompared(latest.reason, of);
  const changed = differingParts(latest.digests, digests);
  if (changed.length) return changedSince(changed, of);
  return answer("agrees", `agreed with the code at ${latest.commit.slice(0, 12)} in ${of.runs} runs (replay ${latest.id})`, of);
}
