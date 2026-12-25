import crypto from "node:crypto";
import path from "node:path";

const DEFAULT_MIN_CASES = 100;
const FIELD = /^(reference step|files|corpus|min cases|interface)(?:\s+([\s\S]*))?$/;
const BULLET = /^\s*[-*+]\s+(AC-\d+)\s*:\s*(.*)$/;
const LIST_ITEM = /^[\s>]*(?:[-*+]|\d+[.)])(?:\s|$)/;
const THEMATIC_BREAK = /^[\s>]*([-*_])(?:\s*\1){2,}\s*$/;
const STARTS_WITH_AC = /^[\s>#|*_~`\-+[]*(?:AC-\d+\b|(?<=_)AC-\d+_+(?!\w))/;
const DECLARATION_FORM = "`- AC-<n>: reference step <N>; files ...; corpus ...; interface ...`";
const STARTS_LIKE_DECLARATION =
  /^(?:[\s>#*_~`+-]|\d+[.)]|\[[ x]\])*AC-\d+[\s:.)*_~`\p{Pd}]*reference[\s*_~`]*step(?!\p{L})/iu;
const STARTS_WITH_QUOTE = /^(?:[\s>#*_~`+-]|\d+[.)]|\[[ x]\])*["']/i;
const QUOTED_ATTRIBUTE_VALUE = /=\s*(?:"[^"]*"|'[^']*')/g;
const TAG_START = /<\/?[A-Za-z]/y;
const EMPTY_COMMENT = /<!---?>/y;
const HTML_START = /</g;
const MARKDOWN_START = /[<\\`]/g;
const ORACLE_COMMAND = /^(node|python3) ([A-Za-z0-9_./-]+)$/;

const problemFor = (ac, text) => `reference oracle ${ac}: ${text}`;

function quotedList(rest) {
  if (!rest?.trim()) return [];
  const items = rest.split(",").map((item) => item.trim());
  const paths = [];
  for (const item of items) {
    const m = /^`([^`]+)`$/.exec(item) ?? /^'([^']+)'$/.exec(item);
    if (!m || !m[1].trim()) return null;
    paths.push(m[1]);
  }
  return paths;
}

function parseBullet(ac, body) {
  const problems = [];
  const values = {};
  for (const field of body.split(";").map((f) => f.trim()).filter(Boolean)) {
    const m = FIELD.exec(field);
    if (!m) {
      problems.push(problemFor(ac, `unknown field ${field.split(/\s+/)[0]}`));
      continue;
    }
    const [, name, rest = ""] = m;
    if (name in values) {
      problems.push(problemFor(ac, `field ${name} given twice`));
      continue;
    }
    values[name] = rest.trim();
  }

  const entry = { ac, step: null, files: null, corpus: null, min_cases: DEFAULT_MIN_CASES, interface: null };

  const stepText = values["reference step"];
  if (stepText !== undefined && /^[1-9]\d*$/.test(stepText) && Number.isSafeInteger(Number(stepText))) entry.step = Number(stepText);
  else problems.push(problemFor(ac, "no reference step"));

  const files = quotedList(values.files);
  if (!files?.length) problems.push(problemFor(ac, "no files"));
  else if (new Set(files).size < 2) problems.push(problemFor(ac, "files must name the reference implementation and the harness"));
  else entry.files = files;

  if (values.corpus === undefined || values.corpus === "") problems.push(problemFor(ac, "no corpus"));
  else {
    const corpus = quotedList(values.corpus);
    if (corpus?.length === 1 && corpus[0].endsWith("/")) entry.corpus = corpus[0];
    else problems.push(problemFor(ac, "corpus must be one directory ending in /"));
  }

  if (values["min cases"] !== undefined) {
    const text = values["min cases"];
    if (/^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text))) entry.min_cases = Number(text);
    else problems.push(problemFor(ac, "min cases must be a positive integer"));
  }

  if (values.interface) entry.interface = values.interface;
  else problems.push(problemFor(ac, "no interface"));

  return { entry, problems };
}

const looksLikeDeclaration = (line) => (LIST_ITEM.test(line) && !THEMATIC_BREAK.test(line)) || STARTS_WITH_AC.test(line);

const matchFrom = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

function tagEndsFrom(text) {
  const ends = new Int32Array(text.length + 1).fill(-1);
  const nextQuote = { '"': -1, "'": -1 };
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i];
    ends[i] = ch === ">" ? i + 1 : ends[i + 1];
    if (!(ch in nextQuote)) continue;
    const close = nextQuote[ch];
    nextQuote[ch] = i;
    if (close < 0 || ends[close + 1] < 0) continue;
    let before = i - 1;
    while (before >= 0 && /\s/.test(text[before])) before--;
    if (text[before] === "=") ends[i] = ends[close + 1];
  }
  return ends;
}

function afterSplitTag(text) {
  const start = STARTS_WITH_QUOTE.exec(text)?.[0].length;
  if (start === undefined) return null;
  const end = tagEndsFrom(text)[start];
  if (end < 0 || text.slice(start, end).replace(QUOTED_ATTRIBUTE_VALUE, "").includes("<")) return null;
  return text.slice(end);
}

function startsLikeDeclaration(text) {
  if (STARTS_LIKE_DECLARATION.test(text)) return true;
  const rest = afterSplitTag(text);
  return rest !== null && STARTS_LIKE_DECLARATION.test(rest);
}

function codeSpanEndFinder(text) {
  const closers = new Map();
  for (const { 0: run, index } of [...text.matchAll(/`+/g)].reverse()) {
    if (!closers.has(run.length)) closers.set(run.length, []);
    closers.get(run.length).push(index + run.length);
  }
  return (contentStart, runLength) => {
    const ends = closers.get(runLength) ?? [];
    while (ends.length && ends.at(-1) - runLength < contentStart) ends.pop();
    return ends.at(-1) ?? contentStart;
  };
}

function htmlRegions(text, { markdown, openCommentHides }) {
  const regions = [];
  const tagEnds = tagEndsFrom(text);
  const codeSpanEnd = markdown ? codeSpanEndFinder(text) : null;
  const lastCommentEnd = text.lastIndexOf("-->");
  const commentEnd = (from) => {
    const empty = matchFrom(EMPTY_COMMENT, text, from);
    if (empty) return from + empty[0].length;
    if (lastCommentEnd >= from + 4) return text.indexOf("-->", from + 4) + 3;
    return openCommentHides ? text.length : -1;
  };
  const start = markdown ? MARKDOWN_START : HTML_START;
  let at = 0;
  for (let m = matchFrom(start, text, at); m; m = matchFrom(start, text, at)) {
    const from = m.index;
    at = from + 1;
    if (m[0] === "\\") {
      if (/[<\\`]/.test(text[at] ?? "")) at++;
      continue;
    }
    if (m[0] === "`") {
      while (text[at] === "`") at++;
      at = codeSpanEnd(at, at - from);
      continue;
    }
    const comment = text.startsWith("<!--", from);
    let to = -1;
    if (comment) to = commentEnd(from);
    else if (matchFrom(TAG_START, text, from)) to = tagEnds[at];
    if (to < 0) continue;
    regions.push({ from, to, comment });
    at = to;
  }
  return regions;
}

function linesWithout(regions, text) {
  let kept = "";
  let at = 0;
  for (const { from, to } of regions) {
    kept += text.slice(at, from) + text.slice(from, to).replace(/[^\n]/g, "");
    at = to;
  }
  return (kept + text.slice(at)).split("\n");
}

function linesBegunInside(regions, text) {
  const begun = new Set();
  let line = 0;
  let at = 0;
  for (const { from, to } of regions) {
    line += text.slice(at, from).split("\n").length - 1;
    const last = line + text.slice(from, to).split("\n").length - 1;
    while (line < last) begun.add(++line);
    at = to;
  }
  return begun;
}

/**
 * The texts in which each line of one block is searched for a declaration: the line without comments and HTML tags, the
 * line without comments only, and its line of `visible`, unless a comment covers the start of the line. A tag's attributes
 * may have any name, and a `<!--` or `>` in a quoted value belongs to the value. `markdown`: code spans and
 * backslash-escaped `<` are text. `openCommentHides`: a comment with no `-->` runs to the end of the block; otherwise it is
 * text.
 */
export function scannedLines(text, { markdown = false, openCommentHides = false, visible = [] } = {}) {
  const regions = htmlRegions(text, { markdown, openCommentHides });
  const comments = regions.filter((region) => region.comment);
  const withoutComments = linesWithout(comments, text);
  const inComment = linesBegunInside(comments, text);
  return linesWithout(regions, text).map((line, i) => [
    line,
    withoutComments[i],
    ...(visible[i] === undefined || inComment.has(i) ? [] : [visible[i]]),
  ]);
}

function readSection(text, sources) {
  const entries = [];
  const problems = [];
  const handled = new Set();
  const seen = new Set();
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const quoted = `"${(sources?.[i] ?? line).trim()}"`;
    const m = BULLET.exec(line);
    if (!m) {
      if (looksLikeDeclaration(line)) {
        problems.push(`reference oracle section: cannot read ${quoted}: write ${DECLARATION_FORM}`);
        handled.add(i);
      }
      continue;
    }
    handled.add(i);
    const [, ac, body] = m;
    const quotingLine = (problem) => `${problem} in ${quoted}`;
    if (seen.has(ac)) {
      problems.push(quotingLine(problemFor(ac, "declared twice")));
      continue;
    }
    seen.add(ac);
    const parsed = parseBullet(ac, body);
    problems.push(...parsed.problems.map(quotingLine));
    if (!parsed.problems.length) entries.push(parsed.entry);
  }
  return { entries, problems, handled };
}

/**
 * Parses the body of a plan's `## Reference oracles` section: one bullet per oracle,
 * `- AC-<n>: reference step <N>; files `<path>`, ...; corpus `<dir>/`; min cases <K>; interface <text>`.
 * Returns the well-formed entries `{ ac, step, files, corpus, min_cases, interface }` and the problem texts, each quoting
 * its line. Any other list item, and any other line that starts with an AC id, is a problem; other prose is ignored.
 */
export function parseReferenceOracleSection(text) {
  const { entries, problems } = readSection(String(text ?? ""));
  return { entries, problems };
}

/**
 * Reads the oracles of a whole plan. Each line is `{ source, read, scan }`: the text as written, the text the section's
 * reader gets, and the texts in which a declaration is looked for (`scannedLines`). `sectionLines` holds the same objects
 * as `planLines`.
 * Returns the section's entries and problems, then one problem per line that starts like a declaration and that the
 * section's reader neither turned into an entry nor reported.
 */
export function parsePlanOracles(planLines, sectionLines) {
  const { entries, problems, handled } = readSection(
    sectionLines.map((line) => line.read).join("\n"),
    sectionLines.map((line) => line.source),
  );
  const handledLines = new Set([...handled].map((i) => sectionLines[i]));
  const unread = planLines.filter((line) => !handledLines.has(line) && line.scan.some(startsLikeDeclaration));
  return {
    entries,
    problems: [
      ...problems,
      ...unread.map(
        ({ source }) =>
          `reference oracle declaration that is not read: "${source.trim()}": write it as ${DECLARATION_FORM} in the plan's one "## Reference oracles" section, outside HTML`,
      ),
    ],
  };
}

function harnessCommandOk(cmd, files) {
  if (typeof cmd !== "string") return false;
  const m = ORACLE_COMMAND.exec(cmd);
  return Boolean(m) && !m[2].startsWith("-") && files.includes(m[2]);
}

const pathSegments = (p) => path.posix.normalize(p).split("/").filter((segment) => segment && segment !== ".");
const isPrefix = (prefix, whole) => prefix.length <= whole.length && prefix.every((segment, i) => segment === whole[i]);

function underCorpus(corpus, file) {
  const corpusSegments = pathSegments(corpus);
  const fileSegments = pathSegments(file);
  return isPrefix(corpusSegments, fileSegments) || isPrefix(fileSegments, corpusSegments);
}

function rowsByAc(acRows) {
  const byAc = new Map();
  for (const row of acRows) {
    if (!byAc.has(row.ac)) byAc.set(row.ac, []);
    byAc.get(row.ac).push(row);
  }
  return byAc;
}

/**
 * Checks parsed oracle entries against the plan. `steps` is `[{ n, files, depends }]`; `acRows` is
 * `[{ ac, steps, cmd, spans }]`: the delivering step numbers, the check command picked for the row and every
 * backticked span of its Verified by cell. Returns the problem texts.
 */
export function validateReferenceOracles(entries, { steps = [], acRows = [] } = {}) {
  const problems = [];
  const stepByNumber = new Map(steps.map((s) => [s.n, s]));
  const rowsForAc = rowsByAc(acRows);
  const oracleCommands = [];

  for (const e of entries) {
    const entryProblems = [];
    const say = (text) => {
      const problem = problemFor(e.ac, text);
      if (!entryProblems.includes(problem)) entryProblems.push(problem);
    };
    const rows = rowsForAc.get(e.ac) ?? [];
    const refStep = stepByNumber.get(e.step);
    const countProblem = (delivering) => `${e.ac} has ${delivering.length} delivering steps (${delivering.join(", ")}); an oracle AC must have exactly one`;

    if (!rows.length) say(`${e.ac} is not in the AC trace table`);
    if (!refStep) say(`step ${e.step} does not exist`);
    else for (const file of e.files) if (!(refStep.files ?? []).includes(file)) say(`step ${e.step} does not list ${file} in Files:`);

    for (const other of acRows) {
      if (other.ac !== e.ac && other.steps?.includes(e.step)) say(`reference step ${e.step} delivers ${other.ac}; a reference step delivers no AC`);
    }

    for (const row of rows) {
      const rowSteps = [...new Set(row.steps ?? [])];
      if (rowSteps.includes(e.step)) say(`step ${e.step} delivers ${e.ac}; the reference step must not deliver it`);
      const delivering = rowSteps.filter((m) => m !== e.step);
      for (const m of delivering) {
        const step = stepByNumber.get(m);
        if (!step) continue;
        for (const file of e.files) if ((step.files ?? []).includes(file)) say(`step ${m} delivers ${e.ac} and lists reference file ${file}`);
        if (refStep && !(step.depends ?? []).includes(e.step)) say(`step ${m} delivers ${e.ac} and does not depend on step ${e.step}`);
      }
      if (delivering.length !== 1) say(countProblem(delivering));
      if (!harnessCommandOk(row.cmd, e.files)) {
        say(`check command must be exactly "node <harness>" or "python3 <harness>" with a reference file as the harness`);
      }
      if ((row.spans ?? []).some((span) => span !== row.cmd)) say("check cell must hold only the check command");
    }

    const deliveringAcrossRows = [...new Set(rows.flatMap((r) => r.steps ?? []))].filter((m) => m !== e.step);
    if (deliveringAcrossRows.length > 1) say(countProblem(deliveringAcrossRows));

    for (const file of e.files) if (underCorpus(e.corpus, file)) say(`corpus ${e.corpus} overlaps reference file ${file}`);

    const commands = [...new Set(rows.map((r) => r.cmd).filter((cmd) => typeof cmd === "string"))];
    for (const cmd of commands) {
      const shared = oracleCommands.find((o) => o.cmd === cmd && o.ac !== e.ac);
      if (shared) say(`check command is shared with oracle ${shared.ac}`);
    }
    for (const cmd of commands) oracleCommands.push({ ac: e.ac, cmd });
    problems.push(...entryProblems);
  }
  return problems;
}

/**
 * The repo-relative spelling git reports for `p`: `./a`, `a/./b` and `a//b` are all `a/b`. Null when `p` is not a string,
 * is empty, absolute, holds a NUL, names a directory or the root, or leaves the repo.
 */
export function gitReportedPath(p) {
  if (typeof p !== "string" || !p || p.startsWith("/") || p.includes("\0")) return null;
  const rel = path.posix.normalize(p);
  if (rel === "." || rel === ".." || rel.startsWith("../") || rel.endsWith("/")) return null;
  return rel;
}

const byteOrder = (a, b) => Buffer.compare(Buffer.from(a.path, "utf8"), Buffer.from(b.path, "utf8"));

/** sha256 (hex) of the UTF-8 lines `<path>\0<sha256>\n`, one per file, sorted by path in byte order. */
export function oracleDigest(files) {
  const text = [...(files ?? [])].sort(byteOrder).map((f) => `${f.path}\0${f.sha256}\n`).join("");
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Reads one AC's protocol lines from a harness log: the last `REFERENCE AC-n: cases=<N> seed=<S> corpus=<C>`,
 * the exact line `REFERENCE AC-n: holds`, and every `REFERENCE AC-n: COUNTEREXAMPLE <path>` in output order.
 */
export function harnessFacts(text, ac) {
  const facts = { holds: false, cases: null, seed: null, corpus: null, counterexamples: [] };
  const prefix = `REFERENCE ${ac}: `;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    const rest = line.slice(prefix.length);
    if (rest === "holds") {
      facts.holds = true;
      continue;
    }
    const counts = /^cases=(\d+) seed=(\S+) corpus=(\d+)$/.exec(rest);
    if (counts) {
      facts.cases = Number(counts[1]);
      facts.seed = counts[2];
      facts.corpus = Number(counts[3]);
      continue;
    }
    const counterexample = /^COUNTEREXAMPLE (\S(?:.*\S)?)$/.exec(rest);
    if (counterexample) facts.counterexamples.push(counterexample[1]);
  }
  return facts;
}

/**
 * Judges an oracle AC's check row. Returns `{ pass, reason }` with the first failing condition's reason, or
 * `{ pass: false, reason: null }` for a non-zero exit with no counterexample (the row already fails).
 */
export function judgeOracleRow({ ac, exit, facts, minCases, frozenFiles, startFiles, endFiles, approvedPaths = [], corpusFiles, fileProblem }) {
  const fail = (text) => ({ pass: false, reason: text });
  const f = facts ?? {};
  const counterexamples = f.counterexamples ?? [];

  if (counterexamples.length) return fail(problemFor(ac, `counterexample ${counterexamples[0]}`));
  if (exit !== 0) return { pass: false, reason: null };
  if (fileProblem) return fail(fileProblem);
  if (oracleDigest(startFiles) !== oracleDigest(endFiles)) return fail(problemFor(ac, "reference files changed during the check"));
  if (frozenFiles == null) return fail(`reference oracle ${ac} not landed`);
  const approved = new Set(approvedPaths ?? []);
  const compared = (files) => oracleDigest((files ?? []).filter((file) => !approved.has(file.path)));
  if (compared(frozenFiles) !== compared(startFiles)) return fail(problemFor(ac, "reference digest differs from the frozen one"));
  if (!f.holds) return fail(problemFor(ac, "no holds line"));
  if (typeof f.seed !== "string" || !f.seed.trim()) return fail(problemFor(ac, "no seed"));
  const cases = Number.isInteger(f.cases) ? f.cases : 0;
  if (cases < minCases) return fail(problemFor(ac, `ran ${cases} cases, needs ${minCases}`));
  if (f.corpus !== corpusFiles) return fail(problemFor(ac, `corpus ${f.corpus ?? 0} of ${corpusFiles} cases replayed`));
  return { pass: true, reason: null };
}
