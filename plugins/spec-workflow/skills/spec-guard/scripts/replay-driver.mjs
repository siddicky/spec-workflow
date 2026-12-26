import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { isTestPath } from "../../../review-tracker/server/test-paths.mjs";

const WATCH_EVERY_MS = 200;
const KILL_LIMIT_MS = 10_000;
const UNLISTED = "the processes that the driver left could not be listed";
const CLOSE_LIMIT_MS = 5_000;
const MAX_TIMEOUT_SEC = 24 * 60 * 60;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_REASON_CHARS = 600;
const SYSTEM_FOLDERS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const END_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const REPO_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"];

const EDIT_KEYS = ["file", "before", "after"];
const LINE_KEYS = new Set(["run", "action", "inputs", "state", "refused"]);
const JSON_TOKEN = /"(?:\\.|[^"\\])*"(\s*:)?|[{}]|-?\d[\d.eE+-]*/g;

class Refusal extends Error {}
const refuse = (why) => { throw new Refusal(why); };

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value !== "";
const oneLine = (text) => text.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, MAX_REASON_CHARS);
const isInside = (target, folder) => target === folder || target.startsWith(`${folder}/`);
const readOr = (fallback, read) => {
  try {
    return read();
  } catch {
    return fallback;
  }
};
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `JSON.parse` keeps the last of two equal keys and rounds a number it cannot hold; here both are errors. */
function parseWhole(text) {
  const value = JSON.parse(text);
  const open = [];
  for (const [token, colon] of text.matchAll(JSON_TOKEN)) {
    if (token === "{") open.push(new Set());
    else if (token === "}") open.pop();
    else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length));
      if (open.at(-1).has(key)) throw new Error(`the key ${JSON.stringify(key)} is there twice`);
      open.at(-1).add(key);
    } else if (token[0] !== '"' && !(/^-?(?:0|[1-9]\d*)$/.test(token) && Number.isSafeInteger(Number(token)))) {
      throw new Error(`${token} is not a whole number that can be read exactly`);
    }
  }
  return value;
}

function run(command, args, options) {
  const r = spawnSync(command, args, { maxBuffer: MAX_OUTPUT_BYTES, stdio: ["ignore", "pipe", "pipe"], ...options });
  if (r.error || r.status !== 0) refuse(`git ${args[0]} failed: ${r.error?.message ?? (r.stderr.toString("utf8").trim() || `exit ${r.status ?? r.signal}`)}`);
  return r.stdout;
}

function askRepo(repo, ...args) {
  const env = { ...process.env };
  for (const name of REPO_VARIABLES) delete env[name];
  return run("git", ["rev-parse", "--path-format=absolute", ...args], { cwd: repo, env }).toString("utf8").replace(/\n$/, "");
}

function makeWorkFolder(repo) {
  const base = fs.realpathSync(os.tmpdir());
  for (const own of [askRepo(repo, "--show-toplevel"), askRepo(repo, "--git-common-dir")]) {
    if (isInside(base, fs.realpathSync(own))) refuse(`the folder for temporary files ${base} lies in the repo`);
  }
  return fs.mkdtempSync(path.join(base, "guard-replay-"));
}

/**
 * Writes the files of the commit to `copy` through a git folder of its own, which only borrows the repo's objects. The repo's
 * configuration, hooks, filters and index play no part, and git has no reason to write there.
 * Returns the mode of each entry by its path, one latin1 character per byte.
 */
function copyCommit({ repo, commit, copy, work, env }) {
  const git = (...args) => run("git", args, {
    cwd: copy,
    env: {
      ...env,
      GIT_DIR: path.join(work, "git"),
      GIT_WORK_TREE: copy,
      GIT_INDEX_FILE: path.join(work, "index"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(askRepo(repo, "--git-path", "objects")),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_ATTR_NOSYSTEM: "1",
    },
  });
  git("init", "-q", "--template=");
  if (git("cat-file", "-t", commit).toString("utf8").trim() !== "commit") refuse(`${commit} is not a commit`);
  git("read-tree", commit);
  git("checkout-index", "-a");
  const modes = new Map();
  for (const entry of git("ls-files", "-s", "-z").toString("latin1").split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    modes.set(entry.slice(tab + 1), entry.slice(0, 6));
  }
  refuseLinksOut(copy, modes);
  return modes;
}

function refuseLinksOut(copy, modes) {
  const root = Buffer.from(copy).toString("latin1");
  for (const [rel, mode] of modes) {
    if (mode !== "120000") continue;
    const target = readOr(null, () => fs.realpathSync.native(Buffer.from(`${root}/${rel}`, "latin1"), { encoding: "buffer" }).toString("latin1"));
    if (target === null || !isInside(target, root)) refuse(`the commit has a symbolic link that does not end in the copy: ${asUtf8(rel)}`);
  }
}

const asBytes = (text) => Buffer.from(text, "utf8").toString("latin1");
const asUtf8 = (bytes) => Buffer.from(bytes, "latin1").toString("utf8");

function copyDriver({ folder, names }, target) {
  const source = fs.realpathSync(folder);
  fs.mkdirSync(target);
  for (const name of names) {
    const from = path.join(source, name);
    if (!fs.statSync(from, { throwIfNoEntry: false })?.isFile()) refuse(`the driver's file ${name} is not a file`);
    if (fs.realpathSync(from) !== from) refuse(`the driver's file ${name} is reached through a symbolic link`);
    fs.mkdirSync(path.dirname(path.join(target, name)), { recursive: true });
    fs.copyFileSync(from, path.join(target, name), fs.constants.COPYFILE_EXCL);
  }
}

function checkRequest({ repo, commit, driverFiles, config, runs }) {
  if (!isText(repo)) refuse("the repo is not a path");
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/i.test(commit)) refuse("the commit is not 40 hex digits");
  if (!Number.isSafeInteger(runs) || runs < 1) refuse("the number of runs is not a whole number above 0");
  if (!isObject(config) || !Array.isArray(config.driver) || !config.driver.length || !config.driver.every(isText)) refuse("the driver's command is not a list of words");
  const limit = config.timeout_sec;
  if (typeof limit !== "number" || !(limit > 0 && limit <= MAX_TIMEOUT_SEC)) refuse(`timeout_sec is not a number above 0 and up to ${MAX_TIMEOUT_SEC}`);
  if (!isObject(driverFiles) || !isText(driverFiles.folder) || !Array.isArray(driverFiles.names) || !driverFiles.names.length) refuse("the driver has no files");
  for (const name of driverFiles.names) {
    const plain = isText(name) && !name.includes("\0") && !path.isAbsolute(name) && path.normalize(name) === name;
    if (!plain || name.split("/").some((part) => ["", ".", ".."].includes(part))) refuse(`${JSON.stringify(name)} is not the name of a file in the driver's folder`);
  }
}

const isProgram = (file) => readOr(false, () => {
  fs.accessSync(file, fs.constants.X_OK);
  return fs.statSync(file).isFile();
});

function searchPath() {
  const gitFolder = (process.env.PATH ?? "").split(path.delimiter).find((folder) => path.isAbsolute(folder) && isProgram(path.join(folder, "git")));
  if (!gitFolder) refuse("there is no git on the PATH");
  return [...new Set([path.dirname(process.execPath), gitFolder, ...SYSTEM_FOLDERS])].join(path.delimiter);
}

function makeEnvironment(work) {
  const folder = (name) => {
    fs.mkdirSync(path.join(work, name));
    return path.join(work, name);
  };
  return {
    HOME: folder("home"),
    TMPDIR: folder("tmp"),
    XDG_STATE_HOME: folder("state"),
    XDG_CONFIG_HOME: folder("config"),
    XDG_CACHE_HOME: folder("cache"),
    XDG_DATA_HOME: folder("data"),
    PATH: searchPath(),
    LANG: "C.UTF-8",
  };
}

function readEdits(text) {
  let edit;
  try {
    edit = parseWhole(text);
  } catch (err) {
    refuse(`it cannot be read: ${err.message}`);
  }
  if (!isObject(edit) || !Array.isArray(edit.edits) || edit.edits.length === 0) refuse('it has no edit in "edits"');
  const unknown = Object.keys(edit).find((key) => key !== "edits");
  if (unknown !== undefined) refuse(`it has the unknown key ${JSON.stringify(unknown)}`);
  for (const [i, one] of edit.edits.entries()) {
    if (!isObject(one) || !EDIT_KEYS.every((key) => typeof one[key] === "string" && one[key].isWellFormed())) refuse(`edit ${i + 1} needs the texts file, before and after`);
    const extra = Object.keys(one).find((key) => !EDIT_KEYS.includes(key));
    if (extra !== undefined) refuse(`edit ${i + 1} has the unknown key ${JSON.stringify(extra)}`);
    if (one.before === one.after) refuse(`edit ${i + 1} changes nothing: before equals after`);
  }
  return edit.edits;
}

function editableFile(file, covered, modes) {
  const rel = path.posix.normalize(file);
  const named = JSON.stringify(file);
  if (path.posix.isAbsolute(file)) refuse(`${named} is an absolute path`);
  if (rel === "." || rel === ".." || rel.startsWith("../") || rel.includes("\0")) refuse(`${named} leaves the repo`);
  if (rel.startsWith(".claude/")) refuse(`${named} lies under .claude/`);
  if (isTestPath(rel)) refuse(`${named} is a test file`);
  if (!covered.includes(rel)) refuse(`${named} is not a file that Coverage.json covers`);
  if (!["100644", "100755"].includes(modes.get(asBytes(rel)))) refuse(`${named} is not a regular file of the commit`);
  return rel;
}

// One latin1 character per byte, so a file that is not UTF-8 survives the edit unchanged.
function applyEdits({ text, covered }, copy, modes) {
  if (typeof text !== "string" || !Array.isArray(covered) || !covered.every(isText)) refuse("its text or the list of covered files is missing");
  const files = new Map();
  for (const [i, { file, before, after }] of readEdits(text).entries()) {
    const rel = editableFile(file, covered, modes);
    if (!files.has(rel)) {
      const original = fs.readFileSync(path.join(copy, rel), "latin1");
      files.set(rel, { original, edited: original });
    }
    const entry = files.get(rel);
    const wanted = asBytes(before);
    const at = wanted ? entry.edited.indexOf(wanted) : -1;
    if (at < 0) refuse(`edit ${i + 1}: before is not found in ${rel}`);
    if (entry.edited.lastIndexOf(wanted) !== at) refuse(`edit ${i + 1}: before is found more than once in ${rel}`);
    entry.edited = entry.edited.slice(0, at) + asBytes(after) + entry.edited.slice(at + wanted.length);
  }
  for (const [rel, { original, edited }] of files) {
    if (edited === original) refuse(`its edits change nothing in ${rel}`);
    fs.writeFileSync(path.join(copy, rel), edited, "latin1");
  }
}

function editCopy(edit, copy, modes) {
  try {
    applyEdits(edit, copy, modes);
  } catch (err) {
    throw new Refusal(`the edit is refused: ${err.message}`);
  }
}

/** Every process as `{pid, ppid, pgid, zombie, start}` by pid, or null when they cannot be listed. `start` grows with time. */
const listProcesses = process.platform === "linux" ? listFromProc : listFromPs;

function listFromProc() {
  const processes = new Map();
  for (const name of readOr([], () => fs.readdirSync("/proc"))) {
    const stat = /^\d+$/.test(name) ? readOr(null, () => fs.readFileSync(`/proc/${name}/stat`, "latin1")) : null;
    if (!stat) continue;
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    processes.set(Number(name), { pid: Number(name), ppid: Number(fields[1]), pgid: Number(fields[2]), zombie: "ZX".includes(fields[0]), start: Number(fields[19]) });
  }
  return processes.size ? processes : null;
}

function ps(...args) {
  const r = spawnSync("/bin/ps", args, { encoding: "latin1", maxBuffer: MAX_OUTPUT_BYTES, env: { LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "ignore"] });
  return r.error || r.status !== 0 ? null : r.stdout.split("\n");
}

function listFromPs() {
  const lines = ps("-axo", "pid=,ppid=,pgid=,stat=,lstart=");
  if (!lines) return null;
  const processes = new Map();
  for (const line of lines) {
    const [, pid, ppid, pgid, stat, start] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*\S)\s*$/.exec(line) ?? [];
    if (pid) processes.set(Number(pid), { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), zombie: stat.startsWith("Z"), start: Date.parse(`${start} UTC`) });
  }
  return processes.size ? processes : null;
}

/** The pids that were started with this home folder. macOS shows no environment for the programs of the system. */
function pidsWithHome(home, candidates) {
  const entry = asBytes(`HOME=${home}`);
  if (process.platform === "linux") {
    return candidates.filter(({ pid }) => readOr("", () => fs.readFileSync(`/proc/${pid}/environ`, "latin1")).split("\0").includes(entry)).map(({ pid }) => pid);
  }
  const lines = ps("-axEww", "-o", "pid=,command=");
  if (!lines) throw new Error("ps did not list the environments");
  return lines.filter((line) => `${line} `.includes(` ${entry} `)).map((line) => Number.parseInt(line, 10));
}

/** The pids whose working directory or an open file lies in the folder. */
function pidsUsing(folder, candidates) {
  if (candidates.length === 0) return [];
  const own = asBytes(folder);
  if (process.platform === "linux") {
    return candidates.filter(({ pid }) => {
      const fds = readOr([], () => fs.readdirSync(`/proc/${pid}/fd`)).map((fd) => `fd/${fd}`);
      return ["cwd", ...fds].some((link) => isInside(readOr("", () => fs.readlinkSync(`/proc/${pid}/${link}`, "latin1")), own));
    }).map(({ pid }) => pid);
  }
  const r = spawnSync("/usr/sbin/lsof", ["-nP", "-w", "-Fpn", "-p", candidates.map(({ pid }) => pid).join(",")], { encoding: "latin1", maxBuffer: MAX_OUTPUT_BYTES, timeout: CLOSE_LIMIT_MS });
  if (r.error) throw r.error;
  const pids = new Set();
  let pid = 0;
  for (const line of r.stdout.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && isInside(line.slice(1), own)) pids.add(pid);
  }
  return [...pids];
}

/**
 * Follows the driver and everything it starts. A process belongs to the driver when its parent does, when it is in a process
 * group of the driver's, when it was started with the driver's own home folder, or when it lost its parent and uses the run's
 * folder. It is known by its pid and its start time together, so a pid that was given to another process is never signalled.
 * `look` has to be called while the driver runs; `end` kills them all and returns what went wrong, or null.
 */
function followProcesses(child, work, home) {
  const known = new Map();
  const groups = new Set([child.pid]);
  const isKnown = (p) => p !== undefined && known.get(p.pid) === p.start;
  const mayBeOurs = (p) => p.pid > 1 && p.pid !== process.pid && !p.zombie && !isKnown(p);
  let since = Infinity;
  let outcome;

  const look = () => {
    const processes = listProcesses();
    if (!processes) return null;
    const all = [...processes.values()];
    if (known.size === 0 && processes.has(child.pid)) {
      since = processes.get(child.pid).start;
      known.set(child.pid, since);
    }
    for (const group of groups) if (!all.some((p) => p.pgid === group)) groups.delete(group);
    for (let grew = true; grew;) {
      grew = false;
      for (const p of all) {
        if (isKnown(p)) groups.add(p.pgid);
        if (!mayBeOurs(p)) continue;
        const leader = processes.get(p.pgid);
        const inGroup = groups.has(p.pgid) && p.start >= since && (!leader || isKnown(leader));
        if (!inGroup && !isKnown(processes.get(p.ppid))) continue;
        known.set(p.pid, p.start);
        grew = true;
      }
    }
    return { all, live: all.filter((p) => isKnown(p) && !p.zombie) };
  };

  const findStrays = (all) => {
    const candidates = all.filter((p) => mayBeOurs(p) && p.start >= since);
    const pids = new Set([...pidsWithHome(home, candidates), ...pidsUsing(work, candidates.filter(({ ppid }) => ppid === 1))]);
    const strays = candidates.filter(({ pid }) => pids.has(pid));
    for (const { pid, start } of strays) known.set(pid, start);
    return strays.length;
  };

  const kill = (pid) => readOr(false, () => process.kill(pid, "SIGKILL"));

  const endAll = () => {
    const until = Date.now() + KILL_LIMIT_MS;
    for (;;) {
      const seen = look();
      if (!seen || known.size === 0) {
        if (child.exitCode === null && child.signalCode === null) kill(-child.pid);
        return UNLISTED;
      }
      const { all, live } = seen;
      if (live.length === 0) {
        const strays = readOr(null, () => findStrays(all));
        if (strays === null) return UNLISTED;
        if (strays === 0) return null;
      }
      if (Date.now() > until) return `processes of the driver could not be ended: ${live.map(({ pid }) => pid).join(", ")}`;
      const isOurs = (group) => group > 1 && all.every((p) => p.pgid !== group || p.zombie || isKnown(p));
      for (const group of new Set(live.map(({ pgid }) => pgid))) if (isOurs(group)) kill(-group);
      for (const { pid } of live) kill(pid);
      sleepSync(10);
    }
  };

  look();
  return { look, end: () => (outcome === undefined ? (outcome = endAll()) : outcome) };
}

function whyItFailed(stderr) {
  const lines = stderr.toString("utf8").split("\n").filter((line) => line.trim());
  const line = lines.find((text) => /^\s*(?:\w*Error|Uncaught)\b/.test(text)) ?? lines.at(-1);
  return line ? `: ${line}` : "";
}

/** Runs the command and returns what it printed. Every process of the driver has ended when the promise settles. */
function runCommand({ command, cwd, env, limitSec, held }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid === undefined) {
      child.once("error", (err) => reject(new Refusal(`the driver did not start: ${err.message}`)));
      return;
    }
    held.processes = followProcesses(child, held.work, env.HOME);
    const output = [];
    const errors = [];
    let size = 0;
    let stopped = null;
    const stop = (why) => {
      stopped ??= why;
      held.processes.end();
    };
    const limit = setTimeout(() => stop(`the driver did not end within ${limitSec} s`), Math.ceil(limitSec * 1000));
    const watch = setInterval(held.processes.look, WATCH_EVERY_MS);
    let closing;
    const collect = (chunks) => (chunk) => {
      if (stopped) return;
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) stop(`the driver printed more than ${MAX_OUTPUT_BYTES} bytes`);
      else chunks.push(chunk);
    };
    child.stdout.on("data", collect(output));
    child.stderr.on("data", collect(errors));
    child.on("error", (err) => stop(`the driver failed: ${err.message}`));
    child.once("exit", () => {
      clearTimeout(limit);
      clearInterval(watch);
      held.processes.end();
      closing = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, CLOSE_LIMIT_MS);
    });
    child.once("close", (code, signal) => {
      clearTimeout(closing);
      if (stopped) reject(new Refusal(stopped));
      else if (signal) reject(new Refusal(`the driver was killed by ${signal}`));
      else if (code !== 0) reject(new Refusal(`the driver ended with exit ${code}${whyItFailed(Buffer.concat(errors))}`));
      else resolve(Buffer.concat(output));
    });
  });
}

function readLine(text) {
  const line = parseWhole(text);
  if (!isObject(line)) throw new Error("it is not an object");
  if (!Number.isSafeInteger(line.run)) throw new Error("it has no number of its run");
  if (Object.hasOwn(line, "end")) {
    if (line.end !== true || Object.keys(line).length !== 2) throw new Error('the last line of a run has only its "run" and "end": true');
    return line;
  }
  const unknown = Object.keys(line).find((key) => !LINE_KEYS.has(key));
  if (unknown !== undefined) throw new Error(`it has the unknown key ${JSON.stringify(unknown)}`);
  if (!isText(line.action)) throw new Error("it has no action");
  if (!isObject(line.inputs)) throw new Error("its inputs are not an object");
  if (!isObject(line.state)) throw new Error("its state is not an object");
  if (Object.hasOwn(line, "refused") && typeof line.refused !== "boolean") throw new Error("its refused is not true or false");
  if (line.action === "Init" && line.refused) throw new Error("Init cannot be refused");
  return line;
}

function readRuns(output, count) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output);
  } catch {
    refuse("the driver's output is not UTF-8");
  }
  const runs = [];
  let current = null;
  const lines = text.replace(/\n$/, "").split("\n");
  for (const [n, raw] of (text === "" ? [] : lines).entries()) {
    try {
      const line = readLine(raw);
      if (current === null) {
        if (line.run !== runs.length + 1) throw new Error(`it is of run ${line.run}, and run ${runs.length + 1} comes next`);
        if (line.action !== "Init") throw new Error(`run ${line.run} does not start with Init`);
        current = [line];
      } else {
        if (line.run !== runs.length + 1) throw new Error(`it is of run ${line.run}, and run ${runs.length + 1} has not ended`);
        if (line.action === "Init") throw new Error(`run ${line.run} has a second Init`);
        if (line.end) {
          runs.push(current);
          current = null;
        } else current.push(line);
      }
    } catch (err) {
      refuse(`line ${n + 1} of the driver's output cannot be read: ${err.message}`);
    }
  }
  if (current) refuse(`run ${runs.length + 1} of the driver has no end`);
  if (runs.length !== count) refuse(`the driver made ${runs.length} runs and not the ${count} asked for`);
  return runs;
}

function removeTree(target) {
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isDirectory()) {
    fs.unlinkSync(target);
    return;
  }
  if ((st.mode & 0o700) !== 0o700) fs.chmodSync(target, 0o700);
  for (const name of fs.readdirSync(target, { encoding: "buffer" })) removeTree(Buffer.concat([target, Buffer.from("/"), name]));
  fs.rmdirSync(target);
}

/** Ends the driver and removes the run's folder. Returns what is left behind, or null. */
function letGo(held) {
  const left = held.processes?.end() ?? null;
  if (held.work === null) return left;
  try {
    removeTree(Buffer.from(held.work));
    held.work = null;
    return left;
  } catch (err) {
    return [left, `the temporary folder ${held.work} could not be removed: ${err.message}`].filter(Boolean).join("; ");
  }
}

const holding = new Set();

const letGoOfAll = () => holding.forEach(letGo);

function onSignal(signal) {
  letGoOfAll();
  if (process.listenerCount(signal) > 1) return;
  process.removeListener(signal, onSignal);
  process.kill(process.pid, signal);
}

function hold(held) {
  if (holding.size === 0) {
    process.on("exit", letGoOfAll);
    for (const signal of END_SIGNALS) process.on(signal, onSignal);
  }
  holding.add(held);
}

function release(held) {
  holding.delete(held);
  if (holding.size > 0) return;
  process.removeListener("exit", letGoOfAll);
  for (const signal of END_SIGNALS) process.removeListener(signal, onSignal);
}

async function drive({ repo, commit, driverFiles, config, runs, edit }, held) {
  checkRequest({ repo, commit, driverFiles, config, runs });
  held.work = makeWorkFolder(repo);
  const { work } = held;
  const env = makeEnvironment(work);
  const copy = path.join(work, "copy");
  const driver = path.join(work, "driver");
  fs.mkdirSync(copy);
  const modes = copyCommit({ repo, commit, copy, work, env });
  copyDriver(driverFiles, driver);
  if (edit !== undefined && edit !== null) editCopy(edit, copy, modes);
  const words = config.driver.map((word) => (driverFiles.names.includes(path.normalize(word)) ? path.join(driver, word) : word));
  const output = await runCommand({ command: [...words, "--runs", String(runs)], cwd: copy, env, limitSec: config.timeout_sec, held });
  return readRuns(output, runs);
}

/**
 * Runs a guard's driver on a copy of a commit and reads the runs it prints. The driver gets the copy as its working directory
 * and folders and an environment of its own; nothing is written to the repo.
 * `driverFiles` is `{folder, names}`, the driver's folder and the files of it to copy, relative to it. `config` is the guard's
 * `replay.json`, of which `driver` and `timeout_sec` are used. `edit`, when there is one, is `{text, covered}`: the text of the
 * guard's `edit.json` and the paths that its `Coverage.json` covers.
 * Resolves to `{runs}`, a list of lines per run without the line that ends it, or to `{reason}`. It never rejects, and the
 * driver has ended and its folder is gone when it resolves.
 */
export async function runDriver(request) {
  const held = { work: null, processes: null };
  hold(held);
  let result;
  try {
    result = { runs: await drive(request, held) };
  } catch (err) {
    result = { reason: oneLine(err instanceof Refusal ? err.message : `the driver could not be run: ${err.message}`) };
  }
  const left = letGo(held);
  release(held);
  return left ? { reason: oneLine([result.reason, left].filter(Boolean).join("; ")) } : result;
}
