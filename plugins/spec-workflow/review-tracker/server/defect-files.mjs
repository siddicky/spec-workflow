// The DEFECT-FILES line of a DEVIATES review (hold_policy always_back and auto_policy): the reviewer lists the files
// that hold the deviation and its remaining defects, and the tracker accepts the list only when each is test or helper
// code. Every doubt about the list or a file rejects it, so the hold is then answered as if there were no list.

import path from "node:path";
import { spawnSync } from "node:child_process";
import { TEST_PROGRAM_RE, TEST_SUBCOMMAND_RE, testPathMatcher } from "./test-paths.mjs";

const LINE_BREAK_RE = /\r\n|\r|\n/;
const MENTION_RE = /defect-files/i;
const BARE_LIST_RE = /^DEFECT-FILES:\s*(`[^`]*`(?:\s*,\s*`[^`]*`)*)$/;
const DEFECT_LINE_RE = /^\P{L}*defect-files/iu;
const LINE_REF_RE = /:\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/;
const JUDGED_LINE_RE = /^\P{L}*(?:PLAN\s*:|ATTEST\s+T-\d+\s*:)/iu;
const PRODUCT_LABEL_RE = /^[\s>*_+-]*(?:\d+[.)]\s+)?[*_]*product files[*_]*\s*:/i;
const SPANS_ONLY_RE = /^[\s*+-]*(?:`[^`]+`[\s,]*)+$/;
const ASSIGNMENT_RE = /^[A-Za-z_]\w*=/;
const INTERPRETERS = new Set(["node", "python", "python3", "bash", "sh", "zsh", "ruby", "perl", "php"]);
const PYTHONS = new Set(["python", "python3"]);
const PYTHON_OPTIONS = new Set(["-B", "-E", "-I", "-s", "-u"]);
const LAUNCHERS = new Set(["npx", "bunx"]);
const TASK_RUNNERS = new Set(["gradle", "./gradlew", "mvn", "./mvnw"]);
const TEST_TASK_RE = /^(?!-)(?:\S*:)?test$/;
const EXCLUDE_TASK_OPTIONS = new Set(["-x", "--exclude-task"]);

const repoRelative = (file) => file.replace(LINE_REF_RE, "").replace(/^\.\//, "");

export const withoutDefectLines = (text) => String(text).split(LINE_BREAK_RE).filter((line) => !DEFECT_LINE_RE.test(line)).join("\n");

// `scan`: the review without the code blocks of its REPRO segments. Returns {files, why}; `why` is null for a usable list.
export function readDefectFiles(scan) {
  const unusable = (why, files = []) => ({ files, why });
  const mentions = String(scan).split(LINE_BREAK_RE).filter((line) => MENTION_RE.test(line));
  if (!mentions.length) return unusable("the review has no DEFECT-FILES line.");
  if (mentions.length > 1) return unusable("more than one line of the review mentions DEFECT-FILES.");
  const list = mentions[0].trimEnd().match(BARE_LIST_RE);
  if (!list) return unusable("the line that mentions DEFECT-FILES is not a bare `DEFECT-FILES:` followed by backticked paths separated by commas.");
  const files = [...new Set([...list[1].matchAll(/`([^`]*)`/g)].map(([, file]) => repoRelative(file)))];
  const outside = files.find((file) => !file || path.posix.isAbsolute(file) || file.split("/").includes(".."));
  return outside === undefined ? { files, why: null } : unusable(`\`${outside}\` is not a path relative to the repo root.`, files);
}

/** The backticked paths of the `Product files:` lines of a plan step. */
export function productFilePaths(stepText) {
  const files = [];
  let listing = false;
  for (const line of String(stepText).split(LINE_BREAK_RE)) {
    listing = PRODUCT_LABEL_RE.test(line) || (listing && SPANS_ONLY_RE.test(line));
    if (listing) for (const [, file] of line.matchAll(/`([^`]+)`/g)) files.push(repoRelative(file.trim()));
  }
  return files;
}

function simpleCommand(cmd) {
  const text = String(cmd ?? "").trim();
  const words = [];
  let word = null;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
      continue;
    }
    if ("$`()".includes(c)) return null;
    if (quote === '"') {
      if (c === '"') quote = null;
      else word += c === "\\" && '"\\'.includes(text[i + 1]) ? text[++i] : c;
      continue;
    }
    if ("&|;\r\n".includes(c)) return null;
    if (c === " " || c === "\t") {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    if (c === "#" && word === null) {
      if (LINE_BREAK_RE.test(text.slice(i))) return null;
      break;
    }
    if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
      continue;
    }
    if (c === "\\" && /[$`()&|;\r\n]/.test(text[i + 1] ?? "")) return null;
    word = (word ?? "") + (c === "\\" ? text[++i] ?? "" : c);
  }
  if (quote) return null;
  if (word !== null) words.push(word);
  return words.includes("cd") || words.includes("pushd") ? null : words;
}

function scriptOf(words) {
  let at = words.findIndex((word) => !ASSIGNMENT_RE.test(word));
  if (at < 0) return null;
  const program = words[at];
  if (INTERPRETERS.has(program)) {
    for (at += 1; words[at]?.startsWith("-"); at += 1) if (!PYTHONS.has(program) || !PYTHON_OPTIONS.has(words[at])) return null;
  } else if (!program.includes("/")) return null;
  const script = words[at];
  if (!script || path.posix.isAbsolute(script)) return null;
  return { script: path.posix.normalize(script), rest: words.slice(at + 1) };
}

const isRunnerProgram = (word) => TEST_PROGRAM_RE.test(word) && (!word.includes("/") || /(^|\/)\.?bin\/[^/]+$/.test(word));

// node passes everything behind its script to the script, so `--test` is node's own only among its leading options.
function nodeRunsTests(args) {
  const at = args.indexOf("--test");
  return at >= 0 && args.slice(0, at).every((arg) => arg.startsWith("-") && arg !== "-" && arg !== "--");
}

function startsRunner(words) {
  const shown = words.map((word) => (/\s/.test(word) ? "?" : word));
  const [first = "", second = ""] = shown;
  if (first === "node") return nodeRunsTests(words.slice(1));
  if (TASK_RUNNERS.has(first)) return words.some((word, i) => TEST_TASK_RE.test(word) && !EXCLUDE_TASK_OPTIONS.has(words[i - 1]));
  return isRunnerProgram(LAUNCHERS.has(first) ? second : first) || TEST_SUBCOMMAND_RE.exec(shown.join(" "))?.index === 0;
}

// The scripts that a check executed to run tests: the check counted a test, and its command starts a runner behind the script.
export function helperScripts(rows) {
  const scripts = new Set();
  for (const row of rows ?? []) {
    if (row.repro || !(row.executed_count >= 1)) continue;
    const words = simpleCommand(row.cmd);
    const found = words && scriptOf(words);
    if (!found) continue;
    const tails = [found.rest, ...found.rest.flatMap((word, i) => (word === "--" ? [found.rest.slice(i + 1)] : []))];
    if (tails.some(startsRunner)) scripts.add(found.script);
  }
  return scripts;
}

// Whether the text names the file: by its path or an end of it from a `/` on, whatever marks stand around it, unless path
// characters join a letter or digit to it. An end without a `/` or a `.` counts only behind a `/`.
const names = (text, file) =>
  file.split("/").some((_, i, parts) => {
    const end = parts.slice(i).join("/");
    if (!text.includes(end)) return false;
    const literal = end.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
    const behindSlash = /[/.]/.test(end) ? "" : "(?<=/)";
    return new RegExp(`(?<![\\p{L}\\p{N}][._/-]*)${behindSlash}${literal}(?:-\\d+)*(?![._/-]*[\\p{L}\\p{N}])`, "u").test(text);
  });

function trackedFiles(repo, commit) {
  const listed = spawnSync("git", ["-C", repo, "ls-tree", "-r", "-z", "--full-tree", commit], { encoding: "utf8", maxBuffer: Infinity });
  if (listed.status !== 0) return null;
  return new Map(listed.stdout.split("\0").filter(Boolean).map((entry) => {
    const tab = entry.indexOf("\t");
    return [entry.slice(tab + 1), entry.startsWith("100")];
  }));
}

/**
 * The reviewer's list judged at the reviewed commit. `scan`: the review without the code blocks of its REPRO segments.
 * `rows`: the check rows of the lane's latest recorded iteration. `productFiles`: what the plan names as product code, or
 * null when the plan cannot be trusted, and then no script is helper code.
 * @returns {{files: string[], accepted: boolean, why: string|null}}
 */
export function judgeDefectFiles({ scan, repo, commit, worktree, testGlobs = [], rows = [], productFiles = [] }) {
  const { files, why } = readDefectFiles(scan);
  const rejected = (reason) => ({ files, accepted: false, why: reason });
  if (why) return rejected(why);
  const tracked = trackedFiles(repo, commit);
  if (!tracked) return rejected("the files of the reviewed commit cannot be listed.");
  const untracked = files.find((file) => !tracked.get(file));
  if (untracked !== undefined) return rejected(`\`${untracked}\` is not a regular file tracked at the reviewed commit.`);
  const isTest = testPathMatcher(testGlobs);
  const helpers = productFiles === null ? new Set() : helperScripts(rows);
  const plannedProduct = (file) => (productFiles ?? []).some((entry) => file === entry || file.startsWith(entry.replace(/\/*$/, "/")));
  const isProduct = (file) => !isTest(file) && (!helpers.has(file) || plannedProduct(file));
  const product = files.find(isProduct);
  if (product !== undefined)
    return rejected(`\`${product}\` is product code${productFiles === null ? " (the plan file cannot be read or has changed, so no script counts as helper code)" : ""}.`);
  const judged = String(scan).split(LINE_BREAK_RE).filter((line) => JUDGED_LINE_RE.test(line)).join("\n").replaceAll(`${worktree}/`, " ./");
  const unlisted = [...tracked.keys()].find((file) => !files.includes(file) && isProduct(file) && names(judged, file));
  if (unlisted !== undefined) return rejected(`the PLAN or ATTEST line names \`${unlisted}\`, which is product code and not listed.`);
  return { files, accepted: true, why: null };
}
