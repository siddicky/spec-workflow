#!/usr/bin/env node
/**
 * Compares a guard's model with the real code of a commit and stores the result in the guard's conformance folder,
 * `<specs dir>/<slug>.conformance/<KI>/`. It runs the repo's own code. After `disagrees` it also takes back what the guards file and
 * the known-issues file show of a pass of the guard. While it runs, a claim in the results folder says so. The claim stays when the
 * replay is killed or its result cannot be stored, and blocks a recording until a later replay agrees.
 *
 *   node guard-replay.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>]
 *
 * Without --repo the repo is the one that holds <specs dir>. The last line and the exit code say the same:
 *   0  agrees
 *   1  disagrees: <reason>
 *   2  not established: <reason>, also when the replay itself failed
 *   3  refused: <reason>, on stderr: the driver was not started and nothing was written
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readCoverage } from "./guard-maintain.mjs";
import { findRow, resolveCommit, walkModel, withdrawPass } from "./guard-record.mjs";
import { REPO_VARIABLES, addResult, claimReplay, conformanceFolder, differingParts, digestsOf, modelDigest, renewClaim } from "./replay-results.mjs";
import { pinnedChecker } from "./replay-trace.mjs";
import { decide, driverFilesOf } from "./replay-verdict.mjs";

const USAGE = "usage: guard-replay.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>]";
const EXIT_CODES = { agrees: 0, disagrees: 1, "not established": 2 };
const EXIT_REFUSED = 3;
const VIEW_KEYS = ["schema_version", "driver", "timeout_sec", "runs", "control_runs", "view"];

export class Refusal extends Error {}
export const refuse = (why) => { throw new Refusal(why); };

export const oneLine = (text) => String(text).replace(/[\s\p{Cc}]+/gu, " ").trim();
const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
const notEstablished = (reason) => ({ verdict: "not established", reason });

/** The recorder's functions throw a refusal of their own, which is one of this command too. */
export function orRefuse(work) {
  try {
    return work();
  } catch (err) {
    return refuse(err.message);
  }
}

function parseArguments(argv, usage) {
  const positional = argv.slice(0, 4);
  const options = {};
  for (let at = 4; at < argv.length; at += 2) {
    const [name, value] = argv.slice(at, at + 2);
    if (!["--commit", "--repo"].includes(name) || !value || Object.hasOwn(options, name)) refuse(usage);
    options[name] = value;
  }
  if (positional.length < 4 || positional.some((word) => !word || word.startsWith("--"))) refuse(usage);
  const [specsDir, slug, id, modelDir] = positional;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) refuse(`not a slug: ${slug}`);
  if (!/^KI-\d+$/.test(id)) refuse(`not a known-issue id: ${id}`);
  const commit = options["--commit"] ?? "";
  if (!/^[0-9a-f]{40}$/i.test(commit)) refuse(`the commit is not 40 hex digits: ${commit || "there is no --commit"}`);
  return { specsDir: path.resolve(specsDir), slug, id, modelDir: path.resolve(modelDir), commit, repo: options["--repo"] };
}

function repoRoot(place) {
  const run = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: place, encoding: "utf8" });
  return run.status === 0 ? run.stdout.replace(/\n$/, "") : refuse(`${place} is not in a git repo`);
}

function checkCoverage(modelDir) {
  const { coverage, absent, reason } = readCoverage(modelDir);
  if (absent) refuse(`there is no Coverage.json in ${modelDir}`);
  if (reason) refuse(reason);
  if (Object.keys(coverage.repos).length !== 1) refuse("Coverage.json names more than one repo");
}

/** What the arguments of a replay stand for. Refuses with `usage` when they cannot be read, and what no replay can be made of. */
export function readRequest(argv, usage = USAGE) {
  const { specsDir, slug, id, modelDir, commit: given, repo: place } = parseArguments(argv, usage);
  const folder = conformanceFolder(specsDir, slug, id);
  for (const name of ["replay.json", "edit.json"]) if (!isFile(path.join(folder, name))) refuse(`there is no ${name} in ${folder}`);
  orRefuse(() => findRow(fs.readFileSync(path.join(specsDir, `${slug}.known-issues.md`), "utf8").split("\n"), id));
  checkCoverage(modelDir);
  const repo = repoRoot(place === undefined ? specsDir : path.resolve(place));
  const commit = orRefuse(() => resolveCommit(repo, given, given, repo));
  const { reason } = pinnedChecker();
  if (reason) refuse(`no pinned checker: ${reason}`);
  readConfig(folder);
  return { specsDir, slug, id, folder, modelDir, repo, commit };
}

function realPathOf(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
}

function pathIn(text) {
  try {
    return fileURLToPath(text);
  } catch {
    return text;
  }
}

/** Whether a word of the command leads from the driver's folder to one of its files, read as `runDriver` reads the word. */
function leadsToDriver(word, { folder, names }) {
  const source = fs.realpathSync(folder);
  const files = new Set(names.map((name) => realPathOf(path.join(source, name))).filter((file) => file !== null));
  const value = word.slice(word.indexOf("=") + 1);
  return (word.startsWith("-") ? [value] : [word, value]).map(pathIn)
    .flatMap((file) => [path.resolve(source, file), path.isAbsolute(file) ? file : `${source}/${file}`])
    .some((file) => files.has(realPathOf(file)));
}

export function readConfig(folder) {
  const config = orRefuse(() => JSON.parse(fs.readFileSync(path.join(folder, "replay.json"), "utf8")));
  if (config === null || typeof config !== "object" || Array.isArray(config)) refuse("replay.json is not an object");
  const missing = VIEW_KEYS.filter((key) => !Object.hasOwn(config, key));
  const unknown = Object.keys(config).filter((key) => !VIEW_KEYS.includes(key));
  if (missing.length) refuse(`replay.json has no ${missing.join(", ")}`);
  if (unknown.length) refuse(`replay.json has the unknown key ${unknown.join(", ")}`);
  if (config.schema_version !== 1) refuse("the schema_version of replay.json is not 1");
  const words = Array.isArray(config.driver) ? config.driver.map(String) : [];
  const driverFiles = driverFilesOf(folder);
  if (!words.some((word) => leadsToDriver(word, driverFiles))) refuse(`there is no driver: the command of replay.json names no file in ${folder}`);
  return config;
}

export function takeDigests({ folder, modelDir, repo, commit }) {
  const { entries, special } = walkModel(modelDir);
  const isWhole = special.length === 0 && entries.every((entry) => entry.sha256 !== null);
  return digestsOf({ model: isWhole ? modelDigest(entries) : null, modelDir, folder, repo, commit });
}

/** Everything below a folder. It does not go through links, which a listing by name does. */
const pathsBelow = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => path.join(entry.parentPath, entry.name));

/** A program can set an mtime back, but not a ctime. */
function stampOf(file) {
  return [fs.lstatSync, fs.statSync].map((stat) => {
    try {
      const { dev, ino, size, mtimeNs, ctimeNs } = stat(file, { bigint: true });
      return [dev, ino, size, mtimeNs, ctimeNs].join(" ");
    } catch (err) {
      return err.code;
    }
  }).join(", ");
}

function takeStamps({ folder, modelDir }) {
  const partOf = (file) => ({ "replay.json": "the view", "edit.json": "the edit" })[path.relative(folder, file)] ?? "the driver";
  const isOfResults = (file) => path.relative(folder, file).split(path.sep)[0] === "results";
  const places = [
    ["the model", modelDir],
    ...pathsBelow(modelDir).map((file) => ["the model", file]),
    ["the conformance folder", folder],
    ...pathsBelow(folder).filter((file) => !isOfResults(file)).map((file) => [partOf(file), file]),
    ["the folder that holds the model folder", path.dirname(modelDir)],
    ["the folder that holds the conformance folder", path.dirname(folder)],
  ];
  return new Map(places.map(([part, file]) => [file, { part, stamp: stampOf(file) }]));
}

const touchedParts = (before, after) => [...new Set([...before.keys(), ...after.keys()])]
  .filter((file) => before.get(file)?.stamp !== after.get(file)?.stamp)
  .map((file) => (before.get(file) ?? after.get(file)).part);

/** An agreement needs every digest, and nothing counts that was made while something changed or was written to. */
function settle({ verdict, reason }, before, after, touched) {
  const missing = differingParts(before, before);
  const changed = [...new Set([...differingParts(before, after).filter((part) => !missing.includes(part)), ...touched])];
  if (changed.length) return notEstablished(`${changed.join(", ")} changed during the replay`);
  if (verdict === "agrees" && missing.length) return notEstablished(`${missing.join(", ")} cannot be read`);
  return { verdict, reason: reason === null ? null : oneLine(reason) };
}

const notWritten = (err) => `the result could not be written: ${oneLine(err.message)}`;

function complainUnless(work, complaint) {
  try {
    work();
  } catch (err) {
    console.error(`guard-replay: ${complaint}: ${oneLine(err.message)}`);
  }
}

const dropClaim = (claim) => complainUnless(() => fs.rmSync(claim, { force: true }), `the claim ${claim} could not be removed; delete it`);

function store(folder, claim, result) {
  let id;
  try {
    id = addResult(folder, result);
  } catch (err) {
    const problem = notWritten(err);
    console.error(`guard-replay: ${problem}; the guard cannot be recorded until a later replay agrees`);
    complainUnless(() => renewClaim(claim), `the claim ${claim} could not be put behind the results that were stored since it was made`);
    return { id: null, problem };
  }
  dropClaim(claim);
  console.log(`replay ${id}: ${path.join(folder, "results", `${id}.json`)}`);
  return { id, problem: null };
}

function withdraw({ specsDir, slug, id }, replayId, reason) {
  const { problem } = withdrawPass({ specsDir, slug, id, reason: `the model disagrees with the code (${replayId}): ${reason}` });
  if (problem !== null) console.error(`guard-replay: ${id} still shows its old result: ${oneLine(problem)}; run this command again`);
}

/** What the replay starts from. The view is read again here, so that a change of it since the refusals were found out is seen. */
function readStart(request, claim) {
  try {
    return { stamps: takeStamps(request), digests: takeDigests(request), config: readConfig(request.folder) };
  } catch (err) {
    dropClaim(claim);
    throw new Error(err.message, { cause: err });
  }
}

async function replay(argv) {
  const request = readRequest(argv);
  const { folder, repo, commit } = request;
  let claim;
  try {
    claim = claimReplay(folder, { commit, repo, date: new Date().toISOString() });
  } catch (err) {
    return notEstablished(notWritten(err));
  }
  const { stamps, digests, config } = readStart(request, claim);
  const { facts, ...decided } = await decide({ ...request, config });
  const digestsAfter = takeDigests(request);
  const outcome = settle(decided, digests, digestsAfter, touchedParts(stamps, takeStamps(request)));
  const { id, problem } = store(folder, claim, { ...outcome, date: new Date().toISOString(), repo, commit, facts, digests });
  if (outcome.verdict === "disagrees") withdraw(request, id === null ? problem : `replay ${id}`, outcome.reason);
  return problem !== null && outcome.verdict === "agrees" ? notEstablished(problem) : outcome;
}

function finish({ verdict, reason }) {
  console.log(reason === null ? verdict : `${verdict}: ${reason}`);
  return EXIT_CODES[verdict];
}

const failed = (err) => finish(notEstablished(`the replay failed: ${oneLine(err?.message ?? err)}`));

async function main(argv) {
  for (const name of REPO_VARIABLES) delete process.env[name];
  try {
    return finish(await replay(argv));
  } catch (err) {
    if (!(err instanceof Refusal)) return failed(err);
    console.error(`refused: ${oneLine(err.message)}`);
    return EXIT_REFUSED;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.on("uncaughtException", (err) => process.exit(failed(err)));
  process.exitCode = await main(process.argv.slice(2));
}
