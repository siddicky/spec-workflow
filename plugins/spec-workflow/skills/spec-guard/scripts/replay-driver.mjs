/**
 * Runs a guard's driver on a throwaway copy of a commit, with folders and an environment of its own.
 * Known limit: the driver is not locked out of the disk, so it can still reach a file whose absolute path it is given.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isTestPath } from "../../../review-tracker/server/test-paths.mjs";
import { toTla } from "./replay-trace.mjs";

const TWIN_RUNNER = new URL("../../../review-tracker/bin/twin-run.mjs", import.meta.url).href;

const WATCH_EVERY_MS = 200;
const KILL_LIMIT_MS = 10_000;
const UNLISTED = "the processes of the driver could not be listed";
const CLOSE_LIMIT_MS = 5_000;
const MAX_TIMEOUT_SEC = 24 * 60 * 60;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_REASON_CHARS = 600;
const SYSTEM_TEMPORARY_FOLDER = "/tmp";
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

/** `keys` are the keys that lead to the number and `value` is all of the text, as `JSON.parse` reads it. */
class InexactNumber extends Error {
  constructor(token, keys, value) {
    super(`${token} is not a whole number that can be read exactly`);
    Object.assign(this, { keys, value });
  }
}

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
      throw new InexactNumber(token, open.map((keys) => [...keys].at(-1)), value);
    }
  }
  return value;
}

function run(command, args, options) {
  const r = spawnSync(command, args, { maxBuffer: MAX_OUTPUT_BYTES, stdio: ["ignore", "pipe", "pipe"], ...options });
  if (r.error || r.status !== 0) refuse(`git ${args[0]} failed: ${r.error?.message ?? (r.stderr.toString("utf8").trim() || `exit ${r.status ?? r.signal}`)}`);
  return r.stdout;
}

function askGit(cwd, ...args) {
  const env = { ...process.env };
  for (const name of REPO_VARIABLES) delete env[name];
  return run("git", args, { cwd, env });
}

const askPath = (cwd, encoding, ...args) => askGit(cwd, "rev-parse", "--path-format=absolute", ...args).toString(encoding).replace(/\n$/, "");

/** The folder's device and inode, which are the same by every path that leads to it, or null when there is no such folder. */
function identityOf(folder) {
  const st = fs.statSync(Buffer.from(folder, "latin1"), { bigint: true, throwIfNoEntry: false });
  return st ? `${st.dev}:${st.ino}` : null;
}

/** A place that exists, by its real path, and every folder above it. */
function* upwardsFrom(place) {
  for (let at = fs.realpathSync.native(place); ; at = path.dirname(at)) {
    yield at;
    if (at === path.dirname(at)) return;
  }
}

function liesUnder(place, folder) {
  const wanted = identityOf(asBytes(folder));
  return upwardsFrom(place).some((at) => identityOf(asBytes(at)) === wanted);
}

/** Whether a place lies in a checkout of the repo, the primary one and every linked worktree, or in its common git folder. */
function checkoutTest(repo) {
  const commonOf = (folder) => identityOf(askPath(folder, "latin1", "--git-common-dir"));
  const common = commonOf(repo);
  const listed = askGit(repo, "worktree", "list", "--porcelain", "-z").toString("latin1").split("\0")
    .filter((line) => line.startsWith("worktree ")).map((line) => identityOf(line.slice("worktree ".length)));
  const own = new Set([common, identityOf(askPath(repo, "latin1", "--show-toplevel")), ...listed]);
  const isCheckout = (folder) => fs.existsSync(path.join(folder, ".git")) && readOr(null, () => commonOf(folder)) === common;
  return (place) => upwardsFrom(place).some((at) => own.has(identityOf(asBytes(at))) || isCheckout(at));
}

function makeWorkFolder(liesInRepo) {
  const folders = [os.tmpdir(), SYSTEM_TEMPORARY_FOLDER];
  const base = folders.find((folder) => !liesInRepo(fs.realpathSync(folder)));
  if (base === undefined) refuse(`every folder for temporary files lies in the repo: ${[...new Set(folders)].join(", ")}`);
  return fs.mkdtempSync(path.join(fs.realpathSync(base), "guard-replay-"));
}

/** The environment in which git uses the run's own git folder, which only borrows the repo's objects. */
const gitEnvironment = ({ repo, copy, work, env }) => ({
  ...env,
  GIT_DIR: path.join(work, "git"),
  GIT_WORK_TREE: copy,
  GIT_INDEX_FILE: path.join(work, "index"),
  GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(askPath(repo, "utf8", "--git-path", "objects")),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_ATTR_NOSYSTEM: "1",
});

/**
 * Writes the files of the commit to `copy` through the run's own git folder. The repo's configuration, hooks, filters and index
 * play no part, and git has no reason to write there.
 * Returns the mode of each entry by its path, one latin1 character per byte.
 */
function copyCommit({ commit, copy, gitEnv }) {
  const git = (...args) => run("git", args, { cwd: copy, env: gitEnv });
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

/** The path a text stands for, which may be written as a `file:` URL, and how to write another path in the same way. */
function readPath(text) {
  const url = readOr(null, () => new URL(text));
  const file = url?.protocol === "file:" ? readOr(null, () => fileURLToPath(url)) : null;
  if (file === null) return { file: text, rewrite: (target) => target };
  return { file, rewrite: (target) => pathToFileURL(target).href + url.search + url.hash };
}

/** Both readings of a path with `..` after a link: node takes the `..` off the text, and the system follows the link first. */
const followed = (file, base) => (path.isAbsolute(file) ? file : `${base}/${file}`);
const readingsOf = (file, base) => [path.resolve(base, file), followed(file, base)];

const realPathOf = (file) => readOr(null, () => fs.realpathSync.native(file));

function nearestPlace(file) {
  let at = file;
  while (realPathOf(at) === null) at = path.dirname(at);
  return at;
}

/**
 * Makes the function that gives a word of the command as the driver gets it. A path is the word itself or what follows its
 * first `=`: in an option only the latter, elsewhere the latter first unless there is a file with the name of the whole word.
 * One that leads to a declared file of the driver, from the driver's folder or from the copy, becomes the copied file. Any other
 * that leads from the copy into the driver's real folder or into the repo is refused, also when only the folder it would be made
 * in is there.
 */
function wordReader({ folder, names }, { work, copy, driver, liesInRepo }) {
  const source = fs.realpathSync(folder);
  const copied = new Map(names.map((name) => [realPathOf(path.join(source, name)), path.join(driver, name)]));
  const copiedFile = (file) => [source, copy].flatMap((base) => readingsOf(file, base)).map((reading) => copied.get(realPathOf(reading))).find(Boolean);
  const isThere = (word) => [source, copy].some((base) => realPathOf(followed(word, base)) !== null);
  const isReal = (place) => !liesUnder(place, work) && (liesUnder(place, source) || liesInRepo(place));
  return (word) => {
    const value = word.indexOf("=") + 1;
    const starts = value === 0 ? [0] : word.startsWith("-") ? [value] : isThere(word) ? [0, value] : [value, 0];
    const paths = starts.map((start) => ({ before: word.slice(0, start), ...readPath(word.slice(start)) }));
    for (const { before, file, rewrite } of paths) {
      const target = copiedFile(file);
      if (target !== undefined) return before + rewrite(target);
    }
    const leadsOut = paths.some(({ file }) => readingsOf(file, copy).some((reading) => isReal(nearestPlace(reading))));
    if (leadsOut) refuse(`the word ${JSON.stringify(word)} of the driver's command leads into the repo or the driver's real folder`);
    return word;
  };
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

function makeEnvironment(work, homeName) {
  const folder = (name) => {
    fs.mkdirSync(path.join(work, name));
    return path.join(work, name);
  };
  return {
    HOME: folder(homeName),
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

const EDIT_JUDGE = `const [module, request] = process.argv.slice(1);
const { runTwins } = await import(module);
process.stdout.write(JSON.stringify(await runTwins(JSON.parse(request))));`;
const SCRIPTS_WITHOUT_REPORT = "true npm";
const EDIT_ALLOWED = "the check has no test report that names its tests";

/**
 * Refuses the edit of a file that Spec A's twins may not edit, by asking `runTwins` itself. Its check is a command that counts
 * as one that runs the repo's scripts, so a file that a package script or a recipe names is refused, and that has no test
 * report, so `runTwins` ends after the rules for edits, before it makes a worktree or runs anything.
 * The test globs, checks and setup commands of a plan cannot be known from the repo. They count only when the caller, who may
 * know the plan, hands them in as `testGlobs` and `checks`. Commands of a CI workflow are not looked at.
 */
function refuseWhatTwinsRefuse({ text, covered, testGlobs = [], checks = [] }, { commit, copy, work, gitEnv }) {
  const dir = path.join(work, "twin");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "edit.json"), text);
  const request = {
    repo: copy, worktree: copy, headSha: commit, dir, outDir: dir, testGlobs, checks: checks.map((cmd) => ({ cmd })),
    twins: [{ pin: "edit", cmd: SCRIPTS_WITHOUT_REPORT, files: covered }],
  };
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", EDIT_JUDGE, TWIN_RUNNER, JSON.stringify(request)], { cwd: work, env: gitEnv, maxBuffer: MAX_OUTPUT_BYTES });
  if (r.error || r.status !== 0) refuse(`the rules for edits could not be read${r.error ? `: ${r.error.message}` : whyItFailed(r.stderr)}`);
  const [{ outcome, reason }] = JSON.parse(r.stdout.toString("utf8"));
  if (outcome === "refused") refuse(reason);
  if (reason !== EDIT_ALLOWED) refuse(`the rules for edits gave no answer: ${reason}`);
}

// One latin1 character per byte, so a file that is not UTF-8 survives the edit unchanged.
function applyEdits(edit, place, modes) {
  const { text, covered, testGlobs = [], checks = [] } = edit;
  const { copy } = place;
  if (typeof text !== "string" || !Array.isArray(covered) || !covered.every(isText)) refuse("its text or the list of covered files is missing");
  if (![testGlobs, checks].every((list) => Array.isArray(list) && list.every(isText))) refuse("its test globs or checks are not lists of texts");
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
  for (const [rel, { original, edited }] of files) if (edited === original) refuse(`its edits change nothing in ${rel}`);
  refuseWhatTwinsRefuse(edit, place);
  for (const [rel, { edited }] of files) fs.writeFileSync(path.join(copy, rel), edited, "latin1");
}

function editCopy(edit, place, modes) {
  try {
    applyEdits(edit, place, modes);
  } catch (err) {
    throw new Refusal(`the edit is refused: ${err.message}`);
  }
}

/**
 * Every process, or those of `pids`, as `{pid, ppid, pgid, zombie, start}` by pid, or null when none can be listed.
 * `start` grows with time.
 */
const listProcesses = process.platform === "linux" ? listFromProc : listFromPs;

function listFromProc(pids = readOr([], () => fs.readdirSync("/proc"))) {
  const processes = new Map();
  for (const name of pids) {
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

function listFromPs(pids) {
  const lines = ps(...(pids ? ["-p", pids.join(",")] : ["-ax"]), "-o", "pid=,ppid=,pgid=,stat=,lstart=");
  if (!lines) return null;
  const processes = new Map();
  for (const line of lines) {
    const [, pid, ppid, pgid, stat, start] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*\S)\s*$/.exec(line) ?? [];
    if (pid) processes.set(Number(pid), { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), zombie: stat.startsWith("Z"), start: Date.parse(`${start} UTC`) });
  }
  return processes.size ? processes : null;
}

/**
 * What only the driver and its descendants can have inherited: a random name in `HOME`, and on Linux a random limit of the
 * address space, larger than any program can use, which also stays when a program is started without its environment.
 */
const makeMark = () => ({
  homeName: `home-${crypto.randomBytes(8).toString("hex")}`,
  addressSpace: String(2n ** 61n + BigInt(`0x${crypto.randomBytes(6).toString("hex")}`)),
});

/** Makes the function that finds, among processes whose parent is not known, those that the driver's family started. */
const makeFinder = process.platform === "linux" ? findOnLinux : findOnMac;

function findOnLinux(child, { addressSpace }, env) {
  spawnSync("prlimit", ["--pid", String(child.pid), `--as=${addressSpace}:`], { env, stdio: "ignore" });
  const read = (pid, name) => readOr("", () => fs.readFileSync(`/proc/${pid}/${name}`, "latin1"));
  const home = asBytes(`HOME=${env.HOME}`);
  const limit = new RegExp(`^Max address space +${addressSpace} `, "m");
  return (family, orphans) => orphans.filter(({ pid }) => read(pid, "environ").split("\0").includes(home) || limit.test(read(pid, "limits")));
}

// proc_pidinfo(pid, PROC_PIDUNIQIDENTIFIERINFO): the version of a process, a number the kernel gives out once, and the version
// of the parent that started it, which stays when that parent ends. No program of macOS prints them.
const READ_VERSIONS = `for my $pid (@ARGV) {
  my $info = "\\0" x 56;
  print join(" ", $pid, unpack("x32LL", $info)), "\\n" if syscall(336, 2, $pid + 0, 17, 0, $info, 56) == 56;
}`;

function findOnMac(child, { homeName }) {
  const versions = new Set();
  const readVersions = (processes) => {
    const r = spawnSync("/usr/bin/perl", ["-e", READ_VERSIONS, ...processes.map(({ pid }) => String(pid))], { encoding: "latin1", env: {}, stdio: ["ignore", "pipe", "ignore"] });
    return new Map((r.stdout ?? "").split("\n").filter(Boolean).map((line) => line.split(" ").map(Number)).map(([pid, own, parent]) => [pid, { own, parent }]));
  };
  const remember = (version) => { if (version?.own) versions.add(version.own); };
  remember(readVersions([child]).get(child.pid));
  return (family, orphans) => {
    const found = readVersions([...family, ...orphans]);
    for (const { pid } of family) remember(found.get(pid));
    const marked = pidsWithHome(homeName, orphans);
    return orphans.filter(({ pid }) => marked.has(pid) || versions.has(found.get(pid)?.parent));
  };
}

/** The pids that have the run's `HOME` in their environment. macOS shows no environment for the programs of the system. */
function pidsWithHome(homeName, candidates) {
  if (candidates.length === 0) return new Set();
  const list = (...options) => {
    const lines = ps(...options, "-ww", "-o", "pid=,command=", "-p", [1, ...candidates.map(({ pid }) => pid)].join(","));
    if (!lines) throw new Error("ps did not list the processes");
    return new Map(lines.map((line) => /^\s*(\d+) (.*)$/.exec(line)).filter(Boolean).map(([, pid, text]) => [Number(pid), text]));
  };
  const home = new RegExp(` HOME=(?:(?! \\w+=).)*/${homeName}(?: |$)`);
  const commands = list();
  const withEnvironment = list("-E");
  return new Set(candidates.map(({ pid }) => pid).filter((pid) => {
    const command = commands.get(pid);
    const text = withEnvironment.get(pid);
    return command !== undefined && text?.startsWith(command) && home.test(text.slice(command.length));
  }));
}

/**
 * Follows the driver and everything it starts. A process belongs to the driver when its parent does, when it is in a process
 * group of the driver's, when it has inherited the run's mark, or, on macOS, when the kernel says that a process of the driver
 * started it. A path it uses proves nothing. It is known by its pid and its start time together, and both are read again right
 * before it is signalled, so a pid that was given to another process is left alone.
 * `look` has to be called while the driver runs, so that a process that loses its parent is known by then. `end` kills them all
 * and returns what went wrong, or null.
 * Known limit: a process is missed when no look saw it or its parent and it has no mark that can be read. On macOS that is a
 * program of the system whose parent also came and went between two looks, on Linux one without the run's `HOME` where there is
 * no `prlimit`.
 * Known limit: a process that something else started with this run's `HOME` on purpose is taken for the driver's and is ended.
 * Known limit: the driver's own group is signalled without reading its start time again while the driver was not waited for.
 */
function followProcesses(child, mark, env) {
  const find = makeFinder(child, mark, env);
  const known = new Map();
  const groups = new Set([child.pid]);
  const isKnown = (p) => p !== undefined && known.get(p.pid) === p.start;
  const holdsItsPid = () => child.exitCode === null && child.signalCode === null;
  let since = Infinity;
  let outcome;

  const addFamily = (processes, all, mayBeOurs) => {
    for (let grew = true; grew;) {
      grew = false;
      for (const p of all) {
        if (isKnown(p)) groups.add(p.pgid);
        if (!mayBeOurs(p)) continue;
        const leader = processes.get(p.pgid);
        const inGroup = groups.has(p.pgid) && (!leader || isKnown(leader));
        if (!inGroup && !isKnown(processes.get(p.ppid))) continue;
        known.set(p.pid, p.start);
        grew = true;
      }
    }
  };

  const look = () => {
    const processes = listProcesses();
    if (!processes) return null;
    const all = [...processes.values()];
    if (known.size === 0 && holdsItsPid() && processes.has(child.pid)) {
      since = processes.get(child.pid).start;
      known.set(child.pid, since);
    }
    for (const group of groups) if (!all.some((p) => p.pgid === group)) groups.delete(group);
    const mayBeOurs = (p) => p.pid > 1 && p.pid !== process.pid && !p.zombie && !isKnown(p) && p.start >= since;
    const live = () => all.filter((p) => isKnown(p) && !p.zombie);
    for (;;) {
      addFamily(processes, all, mayBeOurs);
      const orphans = all.filter((p) => mayBeOurs(p) && (process.platform === "linux" || p.ppid === 1));
      const found = readOr(null, () => find(live(), orphans));
      if (!found) return null;
      if (found.length === 0) return live();
      for (const { pid, start } of found) known.set(pid, start);
    }
  };

  const signal = (pid) => readOr(false, () => process.kill(pid, "SIGKILL"));
  // While the driver was not waited for, no other process or group can get its number.
  const endOwnGroup = () => holdsItsPid() && signal(-child.pid);
  const isStillThere = ({ pid, start }) => listProcesses([pid])?.get(pid)?.start === start;

  const endAll = () => {
    const until = Date.now() + KILL_LIMIT_MS;
    let quietLooks = 0;
    for (;;) {
      const live = look();
      if (!live || known.size === 0) {
        endOwnGroup();
        return UNLISTED;
      }
      quietLooks = live.length === 0 ? quietLooks + 1 : 0;
      if (quietLooks === 2) return null;
      if (Date.now() > until) return `processes of the driver could not be ended: ${live.map(({ pid }) => pid).join(", ")}`;
      endOwnGroup();
      for (const p of live) if (isStillThere(p)) signal(p.pid);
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
function runCommand({ command, cwd, env, mark, limitSec, held }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid === undefined) {
      child.once("error", (err) => reject(new Refusal(`the driver did not start: ${err.message}`)));
      return;
    }
    held.processes = followProcesses(child, mark, env);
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

function parseLine(text) {
  try {
    return parseWhole(text);
  } catch (err) {
    if (!(err instanceof InexactNumber) || !Number.isSafeInteger(err.value?.run)) throw err;
    const [part, name] = err.keys;
    const place = name === undefined ? `a wrong ${JSON.stringify(part)}` : `${JSON.stringify(name)} in its ${part}`;
    throw new Error(`run ${err.value.run} has ${place}: ${err.message}`);
  }
}

function readLine(text) {
  const line = parseLine(text);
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
  for (const part of ["inputs", "state"]) {
    for (const [name, value] of Object.entries(line[part])) {
      try {
        toTla(value);
      } catch (err) {
        throw new Error(`run ${line.run} has ${JSON.stringify(name)} in its ${part}: ${err.message}`);
      }
    }
  }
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
  const liesInRepo = checkoutTest(repo);
  held.work = makeWorkFolder(liesInRepo);
  const { work } = held;
  const mark = makeMark();
  const env = makeEnvironment(work, mark.homeName);
  const copy = path.join(work, "copy");
  const driver = path.join(work, "driver");
  fs.mkdirSync(copy);
  const gitEnv = gitEnvironment({ repo, copy, work, env });
  const modes = copyCommit({ commit, copy, gitEnv });
  copyDriver(driverFiles, driver);
  if (edit !== undefined && edit !== null) editCopy(edit, { commit, copy, work, gitEnv }, modes);
  const words = config.driver.map(wordReader(driverFiles, { work, copy, driver, liesInRepo }));
  const output = await runCommand({ command: [...words, "--runs", String(runs)], cwd: copy, env, mark, limitSec: config.timeout_sec, held });
  return readRuns(output, runs);
}

/**
 * Runs a guard's driver on a copy of a commit and reads the runs it prints. The driver gets the copy as its working directory
 * and folders and an environment of its own; nothing is written to the repo.
 * `driverFiles` is `{folder, names}`, the driver's folder and the files of it to copy, relative to it. `config` is the guard's
 * `replay.json`, of which `driver` and `timeout_sec` are used. A word of `driver`, or the path after its first `=`, that leads to
 * one of the driver's files means the copied file, and one that leads elsewhere into the driver's folder or the repo is refused:
 * a path of the commit is written relative to the copy. `edit`, when there is one, is `{text, covered}`: the text of the
 * guard's `edit.json` and the paths that its `Coverage.json` covers. It may also have `testGlobs` and `checks`, the extra test
 * globs and the commands of the plan the code was built from.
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
