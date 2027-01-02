#!/usr/bin/env node
// guard-record.mjs: the guard stage's recording step. It checks that the build closed `complete`, runs the checker runner
// (tlc-check.sh, beside this script) on one entry's model directory, and records every run as an append-only evidence attempt:
//   <specs>/<slug>.guards.evidence/<KI-n>/<attempt>/   result.json, runner.stdout, runner.stderr, runner.json, tlc/<pin>.<run>.{out,rc}
// An attempt is never rewritten or removed; a later run adds a new attempt dir that sorts after every existing one.
// After every attempt, blocked included, the entry's section and Status are derived from all of its attempts' result.json:
//   <specs>/<slug>.guards.md            the entry's section: the latest attempt's result, binding and evidence, and the history
//   <specs>/<slug>.known-issues.md      the entry's Status cell, and nothing else in the file
//
// Usage:
//   node guard-record.mjs <specs-dir> <slug> <KI-n> <model-dir> (<tracker-file> | --commit <sha> | --commit <alias>=<sha> ...)
//       [<fix-slug>] [--check] [--approve-property <token> --go "<words>"] [--run-replay]
//     Options may appear anywhere after <model-dir>. With --commit no tracker file is read: the spec <slug>.md must be approved
//     (line 2 `> Status: APPROVED by user`) and each commit an ancestor of its repo's HEAD; a bare --commit binds the repo that
//     holds <specs-dir>, <alias>=<sha> a repo of the nearest workspace (.spec-workspace.json). result.json records bound_by
//     `commit` or `build`. --check refuses when <model-dir> has no Coverage.json and no earlier attempt recorded coverage;
//     otherwise it is a recording like any other. An input that is there but cannot be read (the tracker, the spec, the workspace
//     marker, a model file, Coverage.json, an earlier attempt's result.json) is never a refusal: the attempt is blocked with it.
//     --run-replay: when the runner printed VIOLATED and Coverage.json has a `replay`, the replay's argv runs (no shell) in a throwaway
//     `git worktree add --detach` of the replay repo's bound head, and result.json.replay records its verdict (reproduced, not
//     reproduced, inconclusive); a replay never changes the attempt's outcome or reason. The worktree is owned from the moment
//     creation begins, not from the moment it succeeds: whatever `worktree add` reports — a non-zero status or a thrown error
//     alike — one cleanup routine, called from a single finally, recognises what is its own only by identities recorded before
//     the replay command ran: the checkout's creation identity, the admin entry's path and identity, and the pre-add worktree
//     listings. An admin entry is the replay's only when it is proven new — its name absent from the pre-add listing of
//     <git common dir>/worktrees and its `lstat` birth time not earlier than the attempt's start — and its `gitdir` names the
//     temporary path; every capture and every use in cleanup proves this again. Every deletion runs from one function that
//     performs the proof itself — a directory goes only under its creation identity or its own `.git` file naming this
//     replay's admin entry; the admin entry only under its recorded identity and the same newness proofs re-checked; nothing
//     is ever unlocked by path. So a replay that moves its own worktree — and an add that errors or throws
//     after creating the checkout — still leave nothing registered or on disk; when no proof anywhere holds, only the admin
//     entry goes, nothing on disk is touched, and the verdict is inconclusive naming `worktree remove`. Nothing of anyone
//     else's is ever touched. Without the option nothing is spawned.
//     When the runner printed VIOLATED, Review.md of the model snapshot is validated against the raw `Normal.cfg` trace and stored as
//     result.json.review ({status: missing | invalid | valid}).
//     Property approval (every guard, with or without coverage): the approval token is the sha256 of
//     JSON.stringify({property: <Property.md sha256>, rules: [[name, <Rules.tla sha256>], ...] sorted by name}). Rules.tla stands for
//     each rule as a whole, so any change to it asks once, a comment or the Witness too; each of result.json's property.rules records
//     its sha256 as full_definition_sha256, with full_definition_covers `file`. When Property.md, Rules.tla or the set of rules differs from the
//     latest earlier attempt that a pinned checker decided (`pass` or `failed`, never custom mode), or that attempt names no sha256
//     for Rules.tla, the attempt is blocked `property changed; not approved: <what> (approve with --approve-property <token> --go
//     "<the operator's words>")` and the checker is not run. Every refusal that offers a token ends that way. <what> names the description, then each rule that came, went or has another definition_sha256 (its
//     `<name> ==` line and the indented lines after it), or `the text of Rules.tla` when that file differs and no rule is named.
//     --approve-property <token> records result.json.property_approval. It needs --go with the operator's words (`words` there,
//     shown in the section); either option without the other, blank words, or one of
//     the recorder's options in the place of the words or the token, is a usage refusal. A token other than the needed one (the current property's own
//     when nothing changed) never starts the checker: a guard with Coverage.json, or whose history recorded coverage, is
//     refused and nothing is written; any other is blocked. An approval on an attempt that the checker did not decide has to be
//     given again.
//     Read definitions (rule-reads.mjs): what a rule or `Witness` reads in the model's other modules is frozen too, and recorded as
//     result.json.rule_reads ({definitions, problem}). It is compared with the same attempt when a `.tla` file other than Rules.tla
//     differs from the ones that attempt lists. A changed definition is named `<name> in <file>` after `property changed; not
//     approved:`; when the current model or that attempt's cannot be read, every such file is named `the model file <file>`. A file
//     below the top of the model dir is not read for definitions, so a changed, added or removed one is always named that way. An
//     attempt without rule_reads has its `.tla` files looked up by their sha256 in the model dir and then in git. The token is then
//     the approval token with the property's own token in place of the Property.md sha256 and [name or file, sha256] of each change
//     in place of the rules (a definition that moved to another file adds that file and its sha256), and
//     result.json.reads_approval ({token, definitions, approved_at}) records it. A changed bound's token goes on top of that one. An
//     error while an older attempt's files are written out, read or removed blocks the attempt with it. A definition that names a constant in which a Broken*.cfg differs from Normal.cfg is warned about on
//     stderr and in the section (result.json.switch_warnings); it changes no result.
//     Bounds approval (every guard, with or without coverage): the constants are the `Name = value` pairs of Normal.cfg, compared
//     as a map with the spaces outside strings removed. When a CONSTANT or CONSTANTS section holds anything but such pairs, or a
//     name twice, the attempt is blocked `the constants of Normal.cfg cannot be read: <text>; ...`, a first recording too: the
//     checker is not run and no token is offered. When they differ from those of the latest earlier attempt that a pinned
//     checker decided (`pass` or `failed`, never custom mode), the attempt is blocked `bounds changed; not approved: <Name> <old>
//     -> <new>[, ...] (approve with --approve-property <token> ...)` and the checker is not run. That token is the approval token with
//     the property's own token in place of the Property.md sha256 and [name, value] of each new constant in place of the rules, so
//     it also approves a property changed at the same time (one reason then names both changes); it is then the only token
//     --approve-property takes. It records result.json.bounds_approval ({token, constants, approved_at}), and property_approval with
//     the property's own token. result.json.bounds_without_comments is true when bounds holds Normal.cfg's lines without their comments.
//     An older attempt's bounds are never read for its constants: they come from the Normal.cfg it was made with, found by the
//     sha256 in its configs, which is the model's Normal.cfg now or a version of it in git (the index or a commit). When none has
//     that sha256, or the constants in it cannot be read, the attempt is blocked the same way, with the new constants in place of
//     the changes.
//     Missing history (before the lock): the recording is refused when a decided attempt that the entry's section names has no
//     folder or no result.json, or when the evidence folder holds no decided attempt that the Status can stand for. The token of
//     the refusal (the property's own token with the missing ids, the read definitions and the constants) and --go record the
//     attempt as a first one with result.json.baseline_approval ({token, missing, approved_at}). Once such an attempt is decided
//     it is the start of the history: nothing before it is compared or counts as missing.
//     A Coverage.json in <model-dir> (guard-maintain.mjs) is read with the model: its drift report decides `stale`
//     (`blocked` when the bounds changed without approval or cannot be read), and result.json.coverage records its state ({repos, items}), the report
//     lines and the new writers (null without Coverage.json).
//     <fix-slug> defaults to <slug>-ki-<n>. The checker runs with pin id P-<n>.1 on <model-dir> as given.
//     The model dir is read once, into a snapshot (the digest, the content check, the token, the config hashes); the coverage and
//     the checker read a recorder-owned copy of the snapshot (guard-model-* under TMPDIR, removed when the recording ends), and
//     the runner's output names <model-dir> in place of the copy. Only the line on the changes of the model (guard-mutate.mjs)
//     is about <model-dir> as it is when the section is written: its digest and its list of changes are read from there.
//
// Result of an attempt (exit code):
//   pass     the checker is pinned, the model, revision and runner evidence agree, the runner said holds           0
//   failed   the same, and the runner said VIOLATED (the counterexample trace is recorded)                          1
//   blocked  one reason, the first that fails: model content, coverage, a replay that disagreed, has not finished or could not
//            save its result, or replays that cannot be read (guard-replay.mjs), approval, revision, consistency,
//            checker, the runner's reason                                                                           2
//   stale    the drift report of Coverage.json has a finding: the checker is not run                              4
//   refused  usage error, missing, directory or non-JSON tracker, no closed `complete` build of the slug, missing known-issues file or
//            entry: nothing is written, no attempt dir                                                              3
//   not recorded  the publication lock cannot be taken, or the write-ahead fails (a guards-file or known-issues read, validation
//            or write fault): no attempt dir is created and exit 2 prints
//            `guard-record: not recorded: <reason>; no attempt was recorded`                                         2
// A recording writes ahead: after the refusal checks and under the publication lock it first demotes a `guarded` Status, then
// publishes the entry as if its latest attempt were a blocked one ("recheck <attempt> in progress since <time>"), and only then
// creates the attempt dir and runs the checker. A recording that fails or is interrupted later still leaves a non-pass on show:
// a `guarded` Status is written only as the very last write, after result.json and the guards section are final.
// An unexpected error exits 2 with `guard-record: internal error: <message>`, never 1.
// Environment (the runner's): TLC_CMD, TLA2TOOLS_JAR, TLC_FORCE_CONTAINER, TLC_IMAGE, TMPDIR. GUARD_RECORD_NOW (an ISO time)
// replaces the clock for the attempt id only, and only when TLC_CMD is set (custom mode, which is never credited).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { ALIAS_RE, WorkspaceError, findWorkspace, workspaceRepos } from "../../../review-tracker/server/workspace.mjs";
import { driftReport, readCoverage } from "./guard-maintain.mjs";
import { mutationState } from "./mutation-results.mjs";
import { changedDefinitions, changedModules, modulesOf, ruleReads, switchUses } from "./rule-reads.mjs";
import { conformanceFolder, digestsOf, modelAndCode, modelDigest } from "./replay-results.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, "tlc-check.sh");

class Refusal extends Error {}
const refuse = (msg) => { throw new Refusal(msg); };

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, text);
  try { fs.renameSync(tmp, file); } catch (err) {
    try { fs.unlinkSync(tmp); } catch (uerr) {
      if (uerr?.code !== "ENOENT") err.message += `; the temp file ${tmp} cannot be removed: ${errText(uerr)}`;   // ENOENT: nothing was left
    }
    throw err;
  }
}

// The test-only seam for the statements after a `guarded` Status write: honoured only when TLC_CMD is set (custom mode, never credited).
// A preload sets globalThis[Symbol.for("spec-guard.record.step")] to a function taking the step's name; it may throw. Nothing here is
// reached in a credited run.
function seamStep(name) {
  if (!process.env.TLC_CMD) return;
  const hook = globalThis[Symbol.for("spec-guard.record.step")];
  if (typeof hook === "function") hook(name);
}

// The build: the last run in the tracker file for this slug must be closed with outcome `complete`.
function checkBuild(trackerFile, slug) {
  let raw;
  try { raw = fs.readFileSync(trackerFile, "utf8"); } catch (err) {
    // a tracker file that is there but cannot be read: the build is not known, and the attempt is recorded as blocked with the reason.
    // A path that names no file (missing, or a directory) is a bad argument: a refusal.
    if (err?.code !== "ENOENT" && err?.code !== "EISDIR") return { unreadable: unreadable(path.basename(trackerFile), err) };
    refuse(`cannot read the tracker file ${trackerFile}`);
  }
  let doc;
  try { doc = JSON.parse(raw); } catch { refuse(`the tracker file ${trackerFile} is not JSON`); }
  const runs = Array.isArray(doc) ? doc : Array.isArray(doc?.runs) ? doc.runs : [doc];
  const mine = runs.filter((r) => r && typeof r === "object" && r.slug === slug);
  if (!mine.length) refuse(`the tracker file ${trackerFile} has no build of ${slug}`);
  const run = mine[mine.length - 1];
  if (run.status !== "closed" || run.outcome !== "complete") {
    refuse(`the build of ${slug} is ${run.status === "closed" ? `closed with outcome ${run.outcome}` : run.status ?? "not closed"}, not closed complete`);
  }
  return run;
}

// the known-issues row of the entry: the line index, or a refusal
export function findRow(lines, id) {
  const idx = lines.findIndex((l) => {
    const cells = l.split("|");
    return cells.length >= 3 && cells[0].trim() === "" && cells[1].trim() === id;
  });
  if (idx < 0) refuse(`${id} is not in the known-issues file`);
  return idx;
}

// the text of the row's last cell (before the closing pipe)
function statusOf(line) {
  const m = /^(.*\|)([^|]*)\|(\s*)$/.exec(line);
  if (!m) refuse(`the ${line.split("|")[1]?.trim()} row has no Status cell`);
  return m[2].trim();
}

// the line with its last cell (before the closing pipe) replaced
function withStatus(line, status) {
  const m = /^(.*\|)([^|]*)\|(\s*)$/.exec(line);
  if (!m) refuse(`the ${line.split("|")[1]?.trim()} row has no Status cell`);
  return `${m[1]} ${status} |${m[3]}`;
}

// ---- the model's own words: the rule and the bounds ----
const KEYWORDS = new Set("INIT NEXT SPECIFICATION INVARIANT INVARIANTS PROPERTY PROPERTIES CONSTANT CONSTANTS CONSTRAINT CONSTRAINTS ACTION_CONSTRAINT ACTION_CONSTRAINTS SYMMETRY VIEW TYPE TYPE_CONSTRAINT ALIAS POSTCONDITION CHECK_DEADLOCK TERMINAL".split(" "));
const BOUNDS_KEYWORD = /^(?:CONSTANTS?|CONSTRAINTS?|ACTION_CONSTRAINTS?)$/;

// the lines of a cfg text without their comments, read the way the checker runner (tlc-check.sh cfg_tool) and TLC read them:
// a line ends at a newline, a carriage return or both; block comments "(* *)" nest and run across lines; "\*" outside a block
// comment drops the rest of the line; neither opens a comment inside a "string", which ends with its line when it is never closed.
function stripComments(text) {
  let depth = 0;
  return text.split(/\r\n?|\n/).map((line) => {
    let code = "";
    let rest = line;
    while (rest) {
      const mark = (depth > 0 ? /\(\*|\*\)/ : /"(?:[^"\\]|\\[^])*(?:"|\\?$)|\(\*|\\\*/).exec(rest);
      if (!mark) return depth > 0 ? code : code + rest;
      const [token] = mark;
      if (depth === 0) code += rest.slice(0, mark.index);
      if (token === "\\*") return code;
      rest = rest.slice(mark.index + token.length);
      if (token === "(*") {
        if (depth === 0) code += " ";
        depth++;
      } else if (depth > 0) depth--;
      else code += token;
    }
    return code;
  });
}

// Cfg lines without comments, split into directives: [{ kw, lines: [its lines, keyword included], body: [its lines without the
// keyword] }]. As in cfg_tool, a keyword outside a "string" starts a directive wherever it stands on its line, and WF_ and SF_ are
// tokens of their own. Text before the first keyword is a directive whose kw is null.
const CFG_WORD = /"(?:[^"\\]|\\[^])*(?:"|\\?$)|[WS]F_|\w+/g;
function directivesOf(codeLines) {
  const out = [];
  for (const code of codeLines) {
    const keywords = [...code.matchAll(CFG_WORD)].filter(([word]) => KEYWORDS.has(word));
    const pieces = [{ kw: null, from: 0 }, ...keywords.map((m) => ({ kw: m[0], from: m.index }))];
    pieces.forEach(({ kw, from }, i) => {
      const line = code.slice(from, pieces[i + 1]?.from).replace(/^[ \t]+|[ \t]+$/g, "");
      if (!line) return;
      if (kw !== null || !out.length) out.push({ kw, lines: [], body: [] });
      const directive = out[out.length - 1];
      directive.lines.push(line);
      directive.body.push(line.slice(kw?.length ?? 0));
    });
  }
  return out;
}
const cfgDirectives = (text) => directivesOf(stripComments(text));

// the definition of a rule in Rules.tla: the `<name> ==` line and its indented continuation lines, verbatim; null when absent
function ruleDefinition(tlaLines, name) {
  const re = new RegExp(`^${name.replace(/[^\w]/g, "\\$&")}\\s*==`);
  const at = tlaLines.findIndex((l) => re.test(l));
  if (at < 0) return null;
  const body = [tlaLines[at]];
  for (let i = at + 1; i < tlaLines.length && /^\s+\S/.test(tlaLines[i]); i++) body.push(tlaLines[i]);
  return body;
}

// the approval token (F-024) of a property: Property.md's sha256 and each rule's [name, full definition sha256], sorted by name
export function approvalToken(propertySha, rules) {
  const sorted = rules.map(([n, h]) => [n, h]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha256(JSON.stringify({ property: propertySha, rules: sorted }));
}

const invariantNames = (directives) => directives.filter((d) => d.kw === "INVARIANT" || d.kw === "INVARIANTS")
  .flatMap((d) => d.body).flatMap((line) => line.split(/[ \t]+/).filter(Boolean));

// the bounds: every directive of Normal.cfg that is not a rule and not the spec wiring
const boundsLines = (directives) => directives.filter((d) => BOUNDS_KEYWORD.test(d.kw)).flatMap((d) => d.lines);

function modelWords(snap) {
  const directives = cfgDirectives(snap.text("Normal.cfg"));
  const names = invariantNames(directives);
  const tla = snap.text("Rules.tla").split(/\r?\n/);
  const rules = names.map((name) => {
    const body = ruleDefinition(tla, name);
    return body ? `${name}: ${body.map((l) => l.trim()).join(" ")}` : name;
  });
  return { rules, bounds: boundsLines(directives), constants: readConstants(directives) };
}

// One `Name = value` binding. The value is what value_ok of tlc-check.sh accepts: a whole number, a plain name, a "string" without a
// quote, backslash or brace inside, or one flat set of these. A string holding U+FFFD is not read: it stands for any undecodable byte.
const CFG_NAME = String.raw`(?![WS]F_)[A-Za-z_]\w*`;
const CFG_STRING = String.raw`"[^"\\{}\n\uFFFD]*"`;
const CFG_SCALAR = String.raw`(?:${CFG_STRING}|-?[0-9]+|${CFG_NAME})`;
const CFG_SET = String.raw`\{[ \t]*(?:${CFG_SCALAR}[ \t]*(?:,[ \t]*${CFG_SCALAR}[ \t]*)*)?\}`;
const BINDING = new RegExp(String.raw`(${CFG_NAME})[ \t]*=[ \t]*(${CFG_STRING}|${CFG_SET}|(?:-?[0-9]+|${CFG_NAME})(?=[ \t\n]|$))[ \t\n]*`, "y");

// The constants of a cfg's directives: { constants: a map from name to value, the spaces outside strings removed } when every
// CONSTANT and CONSTANTS section is bindings from its first to its last character and each name is bound once, else { unread: the
// text that breaks this }.
function readConstants(directives) {
  const constants = new Map();
  for (const { kw, body } of directives) {
    if (kw === null) return { unread: body[0] };
    if (!/^CONSTANTS?$/.test(kw)) continue;
    const text = body.join("\n").replace(/^[ \t\n]+/, "");
    BINDING.lastIndex = 0;
    for (let at = 0; at < text.length; at = BINDING.lastIndex) {
      const [binding, name, value] = BINDING.exec(text) ?? [];
      if (binding === undefined) return { unread: text.slice(at).split("\n", 1)[0] };
      if (constants.has(name)) return { unread: `${binding.trim()} (${name} is bound twice)` };
      constants.set(name, value.replace(/("[^"]*")|[ \t]+/g, (_, string) => string ?? ""));
    }
  }
  return { constants };
}

// A constant is a switch when a broken configuration gives it another value than Normal.cfg, or only one of the two sets it.
function switchWarnings(copyDir, snap, ruleNames, constants) {
  if (!constants) return [];
  const switches = new Set();
  for (const { path: name } of snap.entries) {
    if (!/^Broken[^/]*\.cfg$/.test(name) || !snap.bytes.has(name)) continue;
    const broken = readConstants(cfgDirectives(snap.text(name))).constants;
    if (!broken) continue;
    for (const constant of new Set([...constants.keys(), ...broken.keys()])) {
      if (constants.get(constant) !== broken.get(constant)) switches.add(constant);
    }
  }
  return switchUses(copyDir, ruleNames, [...switches].sort()).map(({ definition, file, constant }) =>
    `${definition} in ${file} uses ${constant}, which switches the guard off; the rule may hold for that reason alone`);
}

// ---- the guards file ----
const header = (slug) =>
  `# Guards: ${slug}\nRules checked after the build closed complete, one section per known issue. Written by the guard stage; each re-run replaces its own section, found by the guard markers around it.\n\n`;

function fence(text) {
  text = String(text);
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((s) => s.length));
  const f = "`".repeat(longest + 1);
  return `${f}\n${text}\n${f}`;
}

// ---- the entry's history: one result.json per attempt ----
const UNREADABLE = "attempt record unreadable";
// the date an attempt id carries (`20261102T000000Z-001` is 2026-11-02), or null when the name is not an attempt id; an attempt
// whose record cannot be read is dated by this, never by the clock, so the same history always yields the same Status
const attemptDate = (name) => {
  const m = /^(\d{4})(\d{2})(\d{2})T\d{6}Z-\d{3,}$/.exec(String(name));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

// every attempt of the entry in order, as its result.json object; an attempt whose result.json cannot be read for any reason
// (missing, not JSON, no outcome, an I/O error) stands in as a blocked attempt, so one broken attempt cannot stop a publication
// A read error (not bad content) is pushed on faults when the caller passes one, so a caller that must not hide an I/O error can raise it.
export function readAttempts(entryDir, slug, id, faults = null) {
  let names = [];
  try { names = fs.readdirSync(entryDir); } catch (err) { if (err.code !== "ENOENT") throw err; }
  return orderAttempts(names).map((attempt) => {
    let text;
    let missing = false;
    try { text = fs.readFileSync(path.join(entryDir, attempt, "result.json"), "utf8"); } catch (err) {
      if (err?.code === "ENOENT") missing = true;
      else if (faults) faults.push({ attempt, err });
    }
    try {
      const doc = JSON.parse(text);
      if (doc && typeof doc === "object" && ["pass", "failed", "blocked", "stale"].includes(doc.outcome)) return { ...doc, attempt };
    } catch { /* unreadable, below */ }
    return { entry: id, slug, attempt, outcome: "blocked", reason: UNREADABLE, date: attemptDate(attempt), unreadable: true, ...(missing ? { missing } : {}) };
  });
}

// result.json is untrusted text: read every field defensively, and never let a value change the shape of the section
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
// one line, whatever the value holds: every kind of line break becomes a space
const inline = (v) => String(v).replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, " ");
const validDate = (d) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);

// A covered range has no identity in its position or in how many sibling ranges share its `repo:path:symbol`: it is identified by
// that triple and the hashes it records. pairRanges matches the current ranges with a pass's ranges of the same triple, one to one:
// first by equal content at HEAD (unchanged), then by equal content at the synced revision (the same registry range); a current
// range left over while the pass still has an unmatched range of its triple cannot be told apart from a changed one and is
// [item, null] (fail-safe: stale); one whose triple has no range left in the pass is new and not compared (no pair).
// [[current item, recorded item | null]] for the compared ranges, in current order.
const rangeTriple = (i) => JSON.stringify([i.repo ?? null, i.path ?? null, i.symbol ?? null]);
function pairRanges(current, recorded) {
  const left = new Map();
  for (const r of recorded) {
    if (typeof r.head_sha256 !== "string") continue;   // a range the pass did not hash is not compared
    const k = rangeTriple(r);
    if (!left.has(k)) left.set(k, []);
    left.get(k).push(r);
  }
  const pair = new Map();
  for (const field of ["head_sha256", "synced_sha256"]) {
    for (const c of current) {
      if (pair.has(c) || typeof c[field] !== "string") continue;
      const pool = left.get(rangeTriple(c)) ?? [];
      const at = pool.findIndex((r) => r[field] === c[field]);
      if (at >= 0) pair.set(c, pool.splice(at, 1)[0]);
    }
  }
  const out = [];
  for (const c of current) {
    if (pair.has(c)) out.push([c, pair.get(c)]);
    else if ((left.get(rangeTriple(c)) ?? []).length) out.push([c, null]);
  }
  return out;
}

// the parts of an attempt that bind its result to what was checked; the repos are keyed by alias, never by position, and the
// covered code as a multiset of (range triple, hash at HEAD), independent of item order, so a pass under other covered code is
// not the same binding and a pass whose ranges were only reordered is
const bindingOf = (a) => ({
  repos: new Map(list(a.repos).map((r) => [obj(r).alias ?? null, [obj(r).build_head ?? null, obj(r).head ?? null]])),
  model_digest: a.model_digest ?? null,
  configs: a.configs ?? null,
  checker: a.checker ?? null,
  property: obj(a.property).sha256 ?? null,
  coverage: list(obj(a.coverage).items).map(obj).map((i) => JSON.stringify([rangeTriple(i), i.head_sha256 ?? null])).sort(),
});
const sameBinding = (a, b) => isDeepStrictEqual(bindingOf(a), bindingOf(b));

// the label of the earlier attempt at index i: only a pass is labelled. stale: a later attempt is not a pass, or is a pass under
// another binding; superseded: every later attempt is a pass under the same binding
function historyLabel(attempts, i) {
  const a = attempts[i];
  if (a.outcome !== "pass") return "";
  const later = attempts.slice(i + 1);
  return later.every((b) => b.outcome === "pass" && sameBinding(a, b)) ? " superseded" : " stale";
}

// An entry's section sits between two marker lines the recorder writes; the markers are the only way a section is found. Every
// value in a section is one line behind a "- " or "  - " prefix except the trace, whose lines are indented when they could pass
// for a marker or a heading, so no recorded text can be taken for either.
const markerLine = (id, edge) => `<!-- guard:${id}:${edge} -->`;
const defuse = (text) => String(text).split("\n").map((l) => (/^(<!-- guard:|## )/.test(l) ? ` ${l}` : l)).join("\n");

const shown = (v, none = "none") => (v === null || v === undefined || v === "" ? none : inline(v));

const agreesWithCode = (attempt) => obj(attempt.model_and_code).state === "agrees";
const disagreesWithCode = (attempt) => obj(attempt.model_and_code).state === "disagrees";

function isConfirmed(attempt) {
  if (disagreesWithCode(attempt)) return false;
  return obj(attempt.replay).verdict === "reproduced" || (obj(attempt.scenario).state === "reached" && agreesWithCode(attempt));
}

const COMPARE_NEXT = "compare it with guard-replay.mjs, or reproduce the counterexample with --run-replay";

function unconfirmed(attempt) {
  const { state, text } = obj(attempt.model_and_code);
  if (disagreesWithCode(attempt)) return { why: `the model ${text}`, next: COMPARE_NEXT };
  const scenario = obj(attempt.scenario);
  const detail = scenario.why ? `: ${scenario.why}` : "";
  if (scenario.state === "not reached") return { why: `the scenario is not reached${detail}`, next: "correct the model" };
  if (scenario.state !== "reached") {
    return { why: `the scenario is not established${detail}`, next: "record again, or a smaller model with the operator's approval" };
  }
  if (state === "changed") return { why: `the comparison with the code is out of date: ${text}`, next: COMPARE_NEXT };
  return { why: shown(text, NOT_COMPARED), next: COMPARE_NEXT };
}

// What a result calls for, one line of the section: drift in the verified code is not a defect (re-verify it), a confirmed
// counterexample is (fix spec), an unconfirmed one names what would settle it; every other outcome asks for nothing. The fix slug
// defaults to <slug>-ki-<n>, as the recorder's main does.
function dispositionOf(id, last, fixSlug) {
  if (last.outcome === "stale") return `verification drift; next: /spec-guard ${shown(last.slug, "(none recorded)")} --maintain`;
  if (last.outcome === "failed") {
    if (!isConfirmed(last)) {
      const { why, next } = unconfirmed(last);
      return `fails in the model, not confirmed (${inline(why)}); next: ${next}`;
    }
    const n = /^KI-(\d+)$/.exec(id)?.[1];
    return `product defect; next: fix spec ${fixSlug ?? `${shown(last.slug, "(none recorded)")}-ki-${n ?? "?"}`} through /spec-flow`;
  }
  return "none";
}

// The evidence classes of an attempt, three lines under `- Evidence classes:`, and a fourth in the attempts that recorded how the changes
// of the model went (guard-mutate.mjs). The model checker's class follows the outcome: only a
// pass is `model checked`, so a stale or drifted attempt never is. The replay's class is read defensively from result.json.replay
// (written by a later step). An attempt that did not record what the replays of its model say was not compared with the code.
// Drift in recorded coverage, as the recorder itself decides `stale` (any coverage report line): a tracked item with a non-null
// drift, a non-empty report or a non-empty new_writers. Defensive: coverage may be null or malformed.
function coverageShowsDrift(coverage) {
  if (!coverage || typeof coverage !== "object") return false;
  const nonEmpty = (v) => Array.isArray(v) && v.length > 0;
  if (nonEmpty(coverage.report) || nonEmpty(coverage.new_writers)) return true;
  return Array.isArray(coverage.items) && coverage.items.some((i) => i && typeof i === "object" && i.drift !== null && i.drift !== undefined);
}
function checkerClass(attempt) {
  if (attempt.outcome === "pass") {
    if (attempt.coverage === null || attempt.coverage === undefined) return "model checked (coverage: none declared; drift not detected)";
    return coverageShowsDrift(attempt.coverage) ? "stale" : "model checked";
  }
  if (attempt.outcome === "failed") return "violated";
  if (attempt.outcome === "blocked") return "blocked";
  if (attempt.outcome === "stale") return "stale";
  return "blocked";
}
function replayClass(replay) {
  if (replay === null || replay === undefined || typeof replay !== "object") return "not run";
  const commit = typeof replay.commit === "string" && replay.commit ? inline(replay.commit.slice(0, 8)) : "unknown commit";
  if (replay.verdict === "not reproduced") return `empirically tested (no violation reproduced at ${commit})`;
  if (replay.verdict === "reproduced") return `violated (reproduced at ${commit})`;
  if (replay.verdict === "inconclusive") return `inconclusive (${shown(replay.why, "no reason recorded")})`;
  return "not run";
}
const NOT_COMPARED = "model not compared with the code";
function evidenceClassLines(attempt) {
  const { text } = obj(attempt.model_and_code);
  const { text: mutation } = obj(attempt.mutation);
  return [
    "- Evidence classes:",
    `  - model checker: ${checkerClass(attempt)}`,
    `  - counterexample replay: ${replayClass(attempt.replay)}`,
    `  - model and code: ${typeof text === "string" && text ? inline(text) : NOT_COMPARED}`,
    ...(typeof mutation === "string" && mutation ? [`  - mutation: ${inline(mutation)}`] : []),
  ];
}

// The counterexample review of an attempt, from result.json.review only (pure). A failed attempt with no review object prints
// `- Review: missing`; another attempt without one prints nothing. The basis of a `Real bug` is `observed` only when the attempt's
// replay reproduced the violation, else `judgment`.
function reviewLines(attempt) {
  const review = attempt.review;
  if (review === null || review === undefined || typeof review !== "object") return attempt.outcome === "failed" ? ["- Review: missing"] : [];
  if (review.status === "invalid") return [`- Review: missing (Review.md invalid: ${shown(review.reason, "no reason recorded")})`];
  if (review.status !== "valid") return ["- Review: missing"];
  const basis = obj(attempt.replay).verdict === "reproduced" ? "observed" : "judgment";
  const out = [`- Review: ${shown(review.steps, "0")} steps: ${shown(review.real_bug, "0")} Real bug (basis ${basis}), ${shown(review.unverified, "0")} Unverified, ${shown(review.model_artifact, "0")} Model artifact`];
  for (const r of list(review.rows).map(obj)) {
    out.push(`  - ${shown(r.step)} ${shown(r.action)} ${shown(r.path)}:${shown(r.line)} ${shown(r.verdict)}${r.note ? `: ${inline(r.note)}` : ""}`);
  }
  out.push(`  - Not modeled: ${shown(review.not_modeled)}`, `  - Bounds: ${shown(review.bounds)}`);
  return out;
}

// the entry's section from its attempts (oldest first); the latest attempt is the current result
export function renderSection(id, attempts, fixSlug) {
  const last = attempts[attempts.length - 1];
  const out = [markerLine(id, "begin"), `## ${id}`, `- Entry: ${id}`, `- Property: ${shown(obj(last.property).sentence, "(none recorded)")}`];
  const rules = list(last.rule_text).map(inline);
  const bounds = list(last.bounds);
  out.push(`- Rule: ${rules.join("; ") || "(none named)"}`, "- Bounds:");
  out.push(...(bounds.length ? bounds.map((b) => `  - \`${inline(b)}\``) : ["  - (none)"]));
  out.push(...list(last.switch_warnings).map((w) => `- Warning: ${inline(w)}`));
  out.push("- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness");
  out.push(`- Current result: ${last.outcome}`);
  if (last.outcome === "blocked" || last.outcome === "stale") out.push(`- Reason: ${shown(last.reason, "(none recorded)")}`);
  out.push(`- Disposition: ${dispositionOf(id, last, fixSlug)}`);
  if (last.outcome === "failed") out.push(`- Scenario: ${shown(obj(last.scenario).state, "not established")}`);
  out.push(...evidenceClassLines(last));
  out.push(`- Date: ${shown(last.date, "unknown")}`);
  out.push(...approvalLines(last));
  out.push("- Binding:");
  const repos = list(last.repos).map(obj);
  for (const r of repos) {
    const at = r.alias ? `${inline(r.alias)} ` : "";
    out.push(`  - ${at}build head ${shown(r.build_head)}`, `  - ${at}HEAD ${shown(r.head)}`);
  }
  if (!repos.length) out.push("  - build head none", "  - HEAD none");
  const c = obj(last.checker);
  out.push(
    `  - model ${shown(last.model_digest)}`,
    `  - Normal.cfg ${shown(obj(last.configs)["Normal.cfg"])}`,
    `  - checker ${shown(c.jar_sha256)} pinned ${c.pinned ? "yes" : "no"} tla2tools ${shown(c.tla2tools, "unknown")}`,
    `  - property ${shown(obj(last.property).sha256)}`,
  );
  out.push("- Negative controls:");
  const controls = list(last.negative_controls).map(obj);
  const noControls = last.outcome === "failed" ? "  - (not run: the rule already fails with the guard on)" : "  - (none)";
  out.push(...(controls.length ? controls.map((n) => `  - ${shown(n.rule)} <- ${shown(n.config)} (constant ${shown(n.constant)})`) : [noControls]));
  out.push(`- Evidence: ${shown(last.slug)}.guards.evidence/${id}/${last.attempt}`);
  out.push(...coverageLines(last.coverage));
  out.push(...reviewLines(last));
  if (last.outcome === "failed") out.push("- Trace:", "", fence(defuse(last.trace ?? "(the checker printed no trace)")));
  const earlier = attempts.slice(0, -1);
  if (!earlier.length) out.push("- History: none");
  else {
    out.push("- History:");
    earlier.forEach((a, i) => {
      out.push(a.unreadable ? `  - ${a.attempt}: blocked (${UNREADABLE})` : `  - ${a.attempt} ${a.outcome}${historyLabel(attempts, i)}${a.baseline_approval ? " new baseline" : ""}${approvedTag(a)}`);
    });
  }
  out.push(markerLine(id, "end"));
  return `${out.join("\n")}\n\n`;
}

const NEW_BASELINE = /^- New baseline: the earlier attempts (.*) are missing$/;

// an approval recorded before --go has a token and no words
function approvalOf(attempt) {
  const { token, words, approved_at: date } = obj(attempt.property_approval);
  if (typeof token !== "string" || !token) return null;
  return { token8: inline(token.slice(0, 8)), words: typeof words === "string" && words ? `: "${inline(words)}"` : "", date };
}

// the end of the History line of an attempt that recorded a property approval: ` property approved <token8>: "<words>"`
const approvedTag = (a) => {
  const approval = approvalOf(a);
  return approval ? ` property approved ${approval.token8}${approval.words}` : "";
};

function approvalLines(attempt) {
  const approval = approvalOf(attempt);
  const out = approval?.words ? [`- Approved: ${approval.token8} on ${shown(approval.date, "unknown")}${approval.words}`] : [];
  if (attempt.baseline_approval) {
    const ids = list(obj(attempt.baseline_approval).missing).map(inline).join(", ");
    out.push(ids ? `- New baseline: the earlier attempts ${ids} are missing` : "- New baseline: every decided attempt is missing");
  }
  return out;
}

// The section's coverage lines from an attempt's recorded coverage (result.json.coverage): null or absent when the guard declares
// none. Pure: it reads only the recorded object.
function coverageLines(coverage) {
  if (coverage === null || coverage === undefined) return ["- Coverage: none declared; drift not detected"];
  const c = obj(coverage);
  const out = ["- Coverage:"];
  if (c.reason) out.push(`  - not evaluated: ${inline(c.reason)}`);
  const short = (v) => (typeof v === "string" && v ? inline(v.slice(0, 8)) : "none");
  for (const [alias, r] of Object.entries(obj(c.repos))) out.push(`  - ${inline(alias)} synced ${short(obj(r).synced)} HEAD ${short(obj(r).head)}`);
  for (const i of list(c.items).map(obj)) {
    const where = `${shown(i.head_path ?? i.path)}${i.head_line ? `:${inline(i.head_line)}` : ""}`;
    const state = i.drift === null || i.drift === undefined ? "current"
      : i.drift === "changed" && i.renamed_from ? `changed (renamed from ${inline(i.renamed_from)})` : inline(i.drift);
    out.push(`  - ${shown(i.repo)} ${where} ${shown(i.symbol)} ${state}`);
  }
  for (const w of list(c.new_writers).map(obj)) out.push(`  - new writer ${shown(w.repo)} ${shown(w.path)}:${shown(w.line)}`);
  return out;
}

const passDateIn = (status) => (status.startsWith("guarded ") ? status.slice("guarded ".length).replace("(model only) ", "").trim() : undefined);
const FAILURE_STATUS = /^guard failed (?:\(model only\) )?(\S+): (.*)$/;

// the Status the entry's attempts leave: a pass or a failure is the latest attempt's own, marked `(model only)` when nothing ties it to
// the code; a stale attempt turns `guarded`, `guard blocked <d> (last pass <p>)` and `guard stale <d> (last pass <p>)` into `guard
// stale <date> (last pass <p>)`; a blocked attempt demotes a `guarded` Status, and turns `guard failed` into `guard blocked <date>
// (last failure <f>: <fix slug>)` when the model disagrees with the code; any other Status stays as it was. A blocked or stale
// attempt of a new baseline keeps the date the Status stood for, as the results it stood for may be the missing ones
export function nextStatus(currentStatus, attempts, fixSlug) {
  const last = attempts[attempts.length - 1];
  if (!last) return currentStatus;
  const date = validDate(last.date) ?? attemptDate(last.attempt) ?? "unknown";
  if (last.outcome === "pass") return `guarded ${agreesWithCode(last) ? "" : "(model only) "}${date}`;
  if (last.outcome === "failed") return `guard failed ${isConfirmed(last) ? "" : "(model only) "}${date}: ${fixSlug}`;
  const guardedOn = passDateIn(currentStatus);
  const lastPassDate = (shownDate) => {
    const pass = last.baseline_approval ? undefined : attempts.filter((a) => a.outcome === "pass" && validDate(a.date)).at(-1);
    return pass ? pass.date : shownDate;
  };
  if (last.outcome === "stale") {
    const was = guardedOn ?? /^guard (?:blocked|stale) \S+ \(last pass ([^)]*)\)$/.exec(currentStatus)?.[1];
    if (was === undefined) return currentStatus;
    return `guard stale ${date} (last pass ${lastPassDate(was)})`;
  }
  const failure = FAILURE_STATUS.exec(currentStatus);
  if (failure && (last.withdrawn || disagreesWithCode(last))) return `guard blocked ${date} (last failure ${failure[1]}: ${failure[2]})`;
  if (guardedOn === undefined) return currentStatus;
  return `guard blocked ${date} (last pass ${lastPassDate(guardedOn)})`;
}

// the file's own line ending: CRLF when it has any, else LF
const eolOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");

// a guards file whose state for this entry cannot be published into; the reason is recorded in the blocked attempt
class GuardsFileProblem extends Error {}

// Find the entry's section by its marker lines alone: the lines `<!-- guard:KI-n:begin -->` and `<!-- guard:KI-n:end -->`, compared
// whole after dropping a trailing "\r". Returns {from, to} (the character range from the start of the begin line to the end of the
// end line, without its line break), or null when the entry has no section. Anything else (more or fewer than one begin and one
// end, an end before the begin, or an unmarked `## KI-n` line left by an older recorder) throws GuardsFileProblem.
function locateSection(text, id) {
  const begin = markerLine(id, "begin");
  const end = markerLine(id, "end");
  const heading = `## ${id}`;
  const begins = [];
  const ends = [];
  let heads = 0;
  let at = 0;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === begin) begins.push(at);
    else if (line === end) ends.push(at + line.length);
    else if (line === heading) heads++;
    at += raw.length + 1;
  }
  if (begins.length === 1 && ends.length === 1 && begins[0] < ends[0]) return { from: begins[0], to: ends[0] };
  if (begins.length || ends.length) throw new GuardsFileProblem(`guards.md has ${begins.length} begin and ${ends.length} end guard markers for ${id}, not one pair; fix or delete them`);
  if (heads) throw new GuardsFileProblem(`guards.md has an unmarked section for ${id}; wrap it in guard markers or delete it`);
  return null;
}

// Prove the whole file's marker structure, not only the target entry's: every `<!-- guard:KI-n:begin -->` has exactly one
// `<!-- guard:KI-n:end -->` for the same id after it with no other begin or end marker in between. Pairs may not overlap, nest or
// interleave, and no marker may be orphaned. Throws GuardsFileProblem naming the first faulty line (1-based).
function validateMarkers(text) {
  const marker = /^<!-- guard:([^\s:]+):(begin|end) -->$/;
  let open = null;   // {id, line}
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const m = marker.exec(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
    if (!m) continue;
    const [, id, edge] = m;
    const broken = (why) => new GuardsFileProblem(`guards.md marker structure is broken at line ${i + 1}: ${why}; fix or delete the markers`);
    if (edge === "begin") {
      if (open) throw broken(`${id} begins inside the ${open.id} section opened at line ${open.line}`);
      open = { id, line: i + 1 };
    } else {
      if (!open) throw broken(`${id} end marker has no begin before it`);
      if (open.id !== id) throw broken(`${id} end marker closes the ${open.id} section opened at line ${open.line}`);
      open = null;
    }
  }
  if (open) throw new GuardsFileProblem(`guards.md marker structure is broken at line ${open.line}: ${open.id} begin marker has no end after it; fix or delete the markers`);
}

// replace this entry's marked section, or add one at the end; every other byte stays as it was. The section takes the file's line
// ending. Throws GuardsFileProblem when the entry cannot be located (see locateSection).
function putSection(existing, slug, id, section) {
  if (existing === null) return header(slug) + section;
  const eol = eolOf(existing);
  const at = locateSection(existing, id);
  const text = section.replace(/\r?\n/g, eol);
  if (!at) return (/(\r?\n){2}$/.test(existing) ? existing : existing.replace(/(\r?\n)*$/, eol + eol)) + text;
  return existing.slice(0, at.from) + text.replace(/(\r?\n)+$/, "") + existing.slice(at.to);
}

// ---- the publication lock: one exclusive lock file next to the two files, created with O_EXCL by the recorder that publishes and
// held across the whole recording (the write-ahead, the checker run and the final publication). The file records its holder:
// `<pid> <start ms> <token>`. A recorder publishes only while it holds the lock it created itself. It never takes a lock over by
// age, never breaks the lock of a running process, and never ignores one, and it never retries after an error: on any error other
// than EEXIST creating the lock, on a failure writing the holder record, on a lock whose holder record cannot be read or parsed,
// and on a lock held by this very process (it cannot release the lock while this call waits), nothing is recorded or published
// and the reason names the lock file. The one exception is a lock whose holder record parses and whose pid is gone (ESRCH): it is
// removed under a second exclusive lock, `<lock>.reclaim` (see reclaimStale), and the acquisition is retried.
// The one wait is for another live recorder that holds the lock: at most LOCK_WAIT_MS on the monotonic clock, polling that
// holder's lock, never past it. The lock spans the checker run, so entries of one slug are recorded one at a time (KI-56): a
// second recording that starts while the first still runs exits `not recorded` once the wait is over.
const LOCK_WAIT_MS = 5000;
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const mono = () => Number(process.hrtime.bigint() / 1000000n);
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; }
};
const gone = (pid) => {   // the pid names no process: kill(pid, 0) fails with ESRCH
  try { process.kill(pid, 0); return false; } catch (err) { return err?.code === "ESRCH"; }
};
class LockBlocked extends Error {}

// The one reader of a lock record, used on every pass that reads the lock (the first read, the re-read under `.reclaim`, every retry).
// A record is `canonical` only when the ENTIRE file is exactly what a recorder writes: one line `<pid> <start ms> <12 hex digits>\n`,
// no sign, no leading zero, no extra field or whitespace, nothing after the newline (a strict full match on the raw bytes, decoded
// as latin1 so no byte can vanish in decoding). Only a canonical record can be the record of a holder known to be gone, so nothing
// else is ever removed. A record that is not canonical but starts `<pid> <start>` still names a pid, so a running process's lock
// keeps its `held by` message; every other record is null: unreadable.
const HOLDER = /^([1-9]\d*) ([1-9]\d*) [0-9a-f]{12}\n$/;
const HOLDER_PREFIX = /^(\d+) (\d+)\b/;
function parseHolder(bytes) {
  const text = Buffer.from(bytes).toString("latin1");
  const m = HOLDER.exec(text);
  if (m) return { pid: Number(m[1]), start: m[2], canonical: true };
  const p = HOLDER_PREFIX.exec(text);
  return p ? { pid: Number(p[1]), start: p[2], canonical: false } : null;
}

// Remove the lock of a holder that is gone. Only while holding `<lock>.reclaim`, an exclusive lock of its own (O_EXCL, holding this
// process's holder record): under it the canonical lock is re-read as raw bytes and unlinked only if those bytes are byte-for-byte
// equal (Buffer compare, never a decoded string) to `held`, the dead holder's record read before. While that stale lock exists no creator can replace it (O_EXCL) and every remover holds the reclaim lock, so the re-read
// and the unlink see the same file. A reclaim lock that already exists is another remover or a crashed one: not recorded, and the
// operator deletes it. No rename is used. The caller retries the acquisition.
function reclaimStale(lockFile, held, pid) {
  const reclaimFile = `${lockFile}.reclaim`;
  const blocked = (why) => new LockBlocked(`publication reclaim lock ${why}: ${reclaimFile}; delete it if no recorder is running`);
  let fd;
  try { fd = fs.openSync(reclaimFile, "wx"); } catch (err) {
    throw blocked(err?.code === "EEXIST" ? "exists" : `unavailable (${err?.code ?? err?.message})`);
  }
  const mine = `${process.pid} ${Date.now()} ${crypto.randomBytes(6).toString("hex")}\n`;
  try {
    try { fs.writeSync(fd, mine); } catch (err) {
      try { fs.closeSync(fd); } catch { /* the write failure is the reason */ }
      try { fs.unlinkSync(reclaimFile); } catch { /* gone already */ }   // the file this call just created, and only it
      throw blocked(`unwritable (${err?.code ?? err?.message})`);
    } finally {
      try { fs.closeSync(fd); } catch { /* the holder record is written */ }
    }
    seamStep("reclaim-held");
    let now;
    try { now = fs.readFileSync(lockFile); } catch (err) {
      if (err?.code === "ENOENT") return;   // gone already
      throw new LockBlocked(`publication lock unreadable: ${lockFile}; delete it if no recorder is running (${err?.code ?? err?.message})`);
    }
    seamStep("reclaim-reread");
    if (!Buffer.isBuffer(now) || !parseHolder(now)?.canonical || !now.equals(held)) return;   // not the dead holder's record any more: read it afresh
    try { fs.unlinkSync(lockFile); } catch (err) {
      if (err?.code === "ENOENT") return;
      throw new LockBlocked(`publication lock unreadable: ${lockFile}; delete it if no recorder is running (${err?.code ?? err?.message})`);
    }
    console.error(`guard-record: removed stale publication lock of pid ${pid} (not running)`);
  } finally {
    releaseLock(reclaimFile, mine);
    seamStep("reclaim-released");
  }
}

// take the lock; returns the holder record, which releaseLock needs, or throws LockBlocked with the reason to record
function acquireLock(lockFile) {
  const unreadable = (why) => new LockBlocked(`publication lock unreadable: ${lockFile}; delete it if no recorder is running${why ? ` (${why})` : ""}`);
  const begin = mono();
  let waiting = false;   // a live recorder other than this one held the lock when it was last read
  for (;;) {
    let fd;
    try { fd = fs.openSync(lockFile, "wx"); } catch (err) {
      if (err?.code !== "EEXIST") throw unreadable(err?.code ?? err?.message);
      let heldBytes;
      try { heldBytes = fs.readFileSync(lockFile); } catch (rerr) {
        if (waiting && rerr?.code === "ENOENT") continue;   // that recorder released it
        throw unreadable();
      }
      const rec = parseHolder(heldBytes);
      if (!rec) throw unreadable();
      const pid = rec.pid;
      if (pid !== process.pid && gone(pid)) {
        if (!rec.canonical) throw unreadable();   // not exactly what a recorder writes: never removed, the operator's to look at
        reclaimStale(lockFile, heldBytes, pid);
        continue;
      }
      if (pid === process.pid || !alive(pid) || mono() - begin > LOCK_WAIT_MS) {
        const since = new Date(Number(rec.start));
        const when = Number.isNaN(since.getTime()) ? rec.start : since.toISOString();
        throw new LockBlocked(`publication lock held by ${pid} since ${when}; delete ${lockFile} if that recorder is gone`);
      }
      waiting = true;
      sleepMs(20);
      continue;
    }
    const holder = `${process.pid} ${Date.now()} ${crypto.randomBytes(6).toString("hex")}\n`;
    try {
      fs.writeSync(fd, holder);
    } catch (err) {
      // the lock file is the one this call just created: remove it, and only it
      try { fs.closeSync(fd); } catch { /* the write failure is the reason */ }
      try { fs.unlinkSync(lockFile); } catch { /* gone already */ }
      throw unreadable(err?.code ?? err?.message);
    }
    try { fs.closeSync(fd); } catch { /* the holder record is written */ }
    return holder;
  }
}

// remove the lock, but only while it is still the one this process created
function releaseLock(lockFile, holder) {
  try { if (fs.readFileSync(lockFile, "utf8") === holder) fs.unlinkSync(lockFile); } catch { /* gone already */ }
}

// ---- the attempt directory ----
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const ATTEMPT_RE = /^(\d{8}T\d{6}Z)-(\d{3,})$/;
const parseAttempt = (name) => { const m = ATTEMPT_RE.exec(name); return m ? { ts: m[1], n: Number(m[2]) } : null; };
const utcStamp = (date) => `${date.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;

// attempt dir names in order: by timestamp, then by the counter's numeric value; names that are not attempt ids are dropped
export function orderAttempts(dirNames) {
  return dirNames
    .map((name) => ({ name, ...parseAttempt(name) }))
    .filter((a) => a.ts)
    .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.n - b.n))
    .map((a) => a.name);
}

// the next attempt id: the clock's timestamp with counter 001, or, when the clock is not later than the newest existing
// attempt, that attempt's timestamp with the next counter, so a new attempt always sorts after every existing one and after
// every id in `gone`, the missing attempts of an approved new baseline
function nextAttemptId(entryDir, now, gone = []) {
  let names = [];
  try { names = fs.readdirSync(entryDir); } catch (err) { if (err.code !== "ENOENT") throw err; }
  const ordered = orderAttempts([...names, ...gone]);
  let ts = utcStamp(now);
  let n = 1;
  if (ordered.length) {
    const last = parseAttempt(ordered[ordered.length - 1]);
    if (ts <= last.ts) { ts = last.ts; n = last.n + 1; }
  }
  return `${ts}-${String(n).padStart(3, "0")}`;
}

// the attempt's clock: the real one, or GUARD_RECORD_NOW when the runner is in custom mode (TLC_CMD non-empty)
function attemptClock() {
  const fake = process.env.GUARD_RECORD_NOW;
  if (fake === undefined || fake === "") return new Date();
  if (!process.env.TLC_CMD) {
    console.error("guard-record: GUARD_RECORD_NOW ignored without TLC_CMD");
    return new Date();
  }
  const d = new Date(fake);
  if (Number.isNaN(d.getTime())) refuse(`GUARD_RECORD_NOW is not a time: ${fake}`);
  return d;
}

function createAttemptDir(entryDir, now, gone) {
  fs.mkdirSync(entryDir, { recursive: true });
  for (let tries = 0; tries < 100; tries++) {
    const attempt = nextAttemptId(entryDir, now, gone);
    const dir = path.join(entryDir, attempt);
    try { fs.mkdirSync(dir); return { attempt, dir }; } catch (err) { if (err.code !== "EEXIST") throw err; }
  }
  throw new Error(`cannot find a free attempt id in ${entryDir}`);
}

// an error's own words (an fs error's message names its code)
const errText = (err) => err?.message ?? err?.code ?? String(err);

// The one rule for an input file of a recording (the tracker, the spec, every file of the model dir, Coverage.json, the entry's
// attempt records): when it is there but cannot be read, the attempt is blocked with `<name> cannot be read: <code>` (the code, not the
// message, so the reason does not depend on the path), the runner is not called and a `guarded` Status is demoted. Only ENOENT keeps
// the meaning "missing" that each input already has.
const unreadable = (name, err) => `${name} cannot be read: ${err?.code ?? errText(err)}`;
class InputUnreadable extends Error {}
const writeNew = (file, data) => fs.writeFileSync(file, data, { flag: "wx" });

// ---- the model: content and digest ----
// Before the attempt dir exists, any stat error reads as "not there". Inside the guarded region no fs error is swallowed: only a path that
// is absent (ENOENT, or ENOTDIR for a component that is not a directory) reads as "not there", every other error propagates to the
// region's one handler. The `strict` forms are the region's.
const absent = (err) => err?.code === "ENOENT" || err?.code === "ENOTDIR";
const statOrNull = (f) => { try { return fs.statSync(f); } catch (err) { if (absent(err)) return null; throw err; } };
const lax = (f, kind) => { try { return fs.statSync(f)[kind](); } catch { return false; } };
const isFile = (f, strict = false) => (strict ? (statOrNull(f)?.isFile() ?? false) : lax(f, "isFile"));
const isDir = (f, strict = false) => (strict ? (statOrNull(f)?.isDirectory() ?? false) : lax(f, "isDirectory"));
// a file's text, or null when it does not exist (ENOENT); any other error propagates
const readIfPresent = (file) => { try { return fs.readFileSync(file, "utf8"); } catch (err) { if (err?.code === "ENOENT") return null; throw err; } };

// [{path, sha256}] of every regular file under the model dir, sorted by path. A symlink to a regular file is hashed by
// its target's bytes and carries its link text ({path, sha256, link}); any other symlink (a dir, a broken link) is listed
// with sha256 null, which checkModel blocks.
// Outside strict mode a read error never throws: the entry (a file, or a dir whose listing failed; "." is the model dir itself) is
// listed with sha256 null and its error code as `unreadable`, which checkModel blocks. Strict mode (the guarded region) throws.
// walkModel also keeps what it read: `bytes` maps each readable entry's path to its bytes (a symlink to a regular file keeps its
// target's bytes), and `special` lists every entry that is neither a regular file, a directory nor a symlink (a fifo, a socket),
// which is never opened, and `dirs` lists every directory (an empty one, or one whose listing failed, too). digestDir is the listing alone.
export function walkModel(dir, strict = false) {
  const entries = [];
  const bytes = new Map();
  const special = [];
  const dirs = [];   // every directory met below the model dir, an empty or unlistable one too: the copy must hold them all
  const fault = (r, err) => {
    if (strict) throw err;
    entries.push({ path: r, sha256: null, unreadable: err?.code ?? errText(err) });
  };
  const walk = (rel) => {
    let list;
    if (rel) dirs.push(rel);
    try { list = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch (err) { fault(rel || ".", err); return; }
    for (const e of list) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(dir, r);
      try {
        if (e.isSymbolicLink()) {
          const link = fs.readlinkSync(full);
          // a link loop (ELOOP) is a link that does not resolve, like a dangling one; any other stat error is unreadable
          let target = false;
          try { target = isFile(full, true); } catch (err) { if (strict || err?.code !== "ELOOP") throw err; }
          let hash = null;
          if (target) { const b = fs.readFileSync(full); bytes.set(r, b); hash = sha256(b); }
          entries.push({ path: r, sha256: hash, link });
        } else if (e.isDirectory()) walk(r);
        else if (e.isFile()) { const b = fs.readFileSync(full); bytes.set(r, b); entries.push({ path: r, sha256: sha256(b) }); }
        else special.push(r);
      } catch (err) { fault(r, err); }
    }
  };
  walk("");
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  special.sort();
  dirs.sort();
  return { entries, bytes, special, dirs };
}
const digestDir = (dir, strict = false) => walkModel(dir, strict).entries;

// The model snapshot (F-010): the one read of the model dir a recording makes, before the lock. Everything the recording says about
// the model (the content check, the token, the words, the digest, the config hashes) and everything it later reads of it (the
// coverage, the checker, the review) comes from these bytes or from the copy written from them, never from the live dir again;
// only the line on the changes of the model (askMutation) is about the live dir.
// `entries` is the digestDir listing, `bytes` the readable entries' contents, `special` the entries that are not regular.
function snapshotModel(dir) {
  // whether the model dir is a directory is decided here, once: "found", "missing", or the read error that is not absence
  let state = "found";
  try { if (!(statOrNull(dir)?.isDirectory() ?? false)) state = "missing"; } catch (err) { state = { error: err }; }
  const snap = state === "found" ? walkModel(dir) : { entries: [], bytes: new Map(), special: [], dirs: [] };
  snap.dirState = state;
  snap.entry = (name) => snap.entries.find((e) => e.path === name) ?? null;
  snap.text = (name) => snap.bytes.get(name).toString("utf8");
  return snap;
}

// the sha256 of Normal.cfg and each Broken*.cfg of the snapshot (null for an entry the snapshot could not read)
function snapshotConfigs(snap) {
  const out = {};
  for (const e of snap.entries) {
    if (e.path.includes("/") || !(e.path === "Normal.cfg" || /^Broken.*\.cfg$/.test(e.path))) continue;
    if (e.sha256 === null && !e.unreadable) continue;   // a link that does not resolve is not a config
    out[e.path] = e.sha256;
  }
  return out;
}

// The recorder's own copy of the snapshot: a fresh directory holding every directory of the snapshot (an empty one too: a directory
// named Coverage.json must read as EISDIR from the copy, as it does live), each readable file's snapshot bytes at its relative path
// and every symlink recreated with its link text (the runner refuses symlinked model inputs, so they must stay links). A fifo or
// socket is never copied (it is never opened). Returns its path.
function writeModelCopy(snap) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-model-"));
  try {
    for (const d of snap.dirs) fs.mkdirSync(path.join(dir, d), { recursive: true });
    for (const e of snap.entries) {
      if (e.path === "." || (e.sha256 === null && e.link === undefined)) continue;   // an unreadable entry is not copied
      const dest = path.join(dir, e.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (e.link !== undefined) fs.symlinkSync(e.link, dest);
      else fs.writeFileSync(dest, snap.bytes.get(e.path));
    }
  } catch (err) {
    removeModelCopy(dir);
    throw err;
  }
  return dir;
}
// one retry: a transient error (EBUSY, EIO) on the first removal must not leave the copy behind (P-2.9)
function removeModelCopy(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { /* retried once below */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) {
    console.error(`guard-record: the model copy ${dir} cannot be removed: ${errText(err)}`);
  }
}

// buf with every occurrence of the text `from` replaced by `to` (bytes; the rest is untouched)
function replaceText(buf, from, to) {
  const a = Buffer.from(from);
  const b = Buffer.from(to);
  const parts = [];
  let at = 0;
  for (let i = buf.indexOf(a, at); i >= 0; i = buf.indexOf(a, at)) {
    parts.push(buf.subarray(at, i), b);
    at = i + a.length;
  }
  parts.push(buf.subarray(at));
  return Buffer.concat(parts);
}

// Property.md: the rule sentence, Bounds, Assumptions, and the names on its Rules: line
function parseProperty(text) {
  const out = { sentence: "", bounds: "", assumptions: "", rules: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const key = /^(Bounds|Assumptions|Rules):\s*(.*)$/.exec(line);
    if (key) {
      if (key[1] === "Rules") out.rules.push(...key[2].split(/[\s,]+/).filter(Boolean));
      else out[key[1].toLowerCase()] = key[2].trim();
    } else if (!out.sentence && !/^[A-Z][A-Za-z_-]*:(\s|$)/.test(line)) out.sentence = line;
  }
  return out;
}

// the content check of the model dir: { reason } when blocked, else { names, property }
function checkModel(modelDir, snap) {
  try { return checkModelContent(modelDir, snap); } catch (err) {
    if (err instanceof InputUnreadable) return { reason: err.message, unreadable: true };
    throw err;
  }
}
// the content check reads the snapshot (the one read of the model dir), never the live dir again
function checkModelContent(modelDir, snap) {
  if (snap.dirState?.error) throw new InputUnreadable(unreadable(`model directory ${modelDir}`, snap.dirState.error));
  if (snap.dirState !== "found") return { reason: `model directory ${modelDir} not found` };
  const digest = snap.entries;
  const bad = digest.find((e) => e.unreadable);
  if (bad) return { reason: `${bad.path === "." ? `model directory ${modelDir}` : bad.path} cannot be read: ${bad.unreadable}`, unreadable: true };
  if (snap.special.length) return { reason: `model entry ${snap.special[0]} is not a regular file` };
  // Coverage.json and Review.md are read from the recorder's copy: a link there would lead the read to live bytes (review F-022)
  for (const f of ["Coverage.json", "Review.md"]) {
    if (snap.entry(f)?.link !== undefined) return { reason: `${f} is a symlink`, linked: f };
  }
  for (const f of ["Rules.tla", "Normal.cfg", "Broken.cfg", "Property.md"]) {
    if (!(snap.entry(f)?.sha256)) return { reason: `${f} not found in the model directory` };
  }
  const unresolved = digest.find((e) => e.sha256 === null);
  if (unresolved) return { reason: `model entry ${unresolved.path} is a symlink that does not resolve to a regular file` };
  const names = invariantNames(cfgDirectives(snap.text("Normal.cfg")));
  const propText = snap.bytes.get("Property.md");
  const prop = parseProperty(propText.toString("utf8"));
  for (const r of prop.rules) if (!names.includes(r)) return { reason: `Property.md names ${r}, which Normal.cfg does not list` };
  for (const r of names) if (!prop.rules.includes(r)) return { reason: `Normal.cfg names ${r}, which Property.md does not list` };
  if (!prop.sentence) return { reason: "Property.md lacks sentence" };
  if (!prop.bounds) return { reason: "Property.md lacks Bounds" };
  if (!prop.assumptions) return { reason: "Property.md lacks Assumptions" };
  const tla = snap.text("Rules.tla").split(/\r?\n/);
  const rulesSha = snap.entry("Rules.tla").sha256;
  const rules = [];
  for (const name of names) {
    const body = ruleDefinition(tla, name);
    if (!body) return { reason: `rule ${name} is not defined in Rules.tla` };
    const definition = body.join("\n");
    rules.push({
      name,
      definition,
      definition_sha256: sha256(definition),
      full_definition_sha256: rulesSha,
      full_definition_covers: "file",
    });
  }
  return { names, property: { sha256: sha256(propText), sentence: prop.sentence, rules } };
}

// ---- the revision: the checkout against the build's final head, per repo ----
const git = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const SPECS_PREFIX = ".claude/specs/";

// an own property of o, never an inherited one (an alias such as __proto__ or constructor is plain data)
const own = (o, k) => (o && typeof o === "object" && Object.hasOwn(o, k) ? o[k] : undefined);

// the run's repos: [{alias, path, build_head}]; a workspace run (repos) lists its members in order
function runRepos(run) {
  if (run.repos && typeof run.repos === "object" && !Array.isArray(run.repos)) {
    return Object.entries(run.repos).map(([alias, r]) => ({ alias, path: r?.path ?? null, build_head: own(run.final_heads, alias) ?? null }));
  }
  return [{ alias: null, path: run.repo ?? null, build_head: run.final_head ?? null }];
}

function inspectRepo(r) {
  const out = { alias: r.alias, path: r.path, build_head: r.build_head, head: null, specs_changes: [], dirty_outside_specs: false, first_dirty: null, descends: null, git_error: null };
  if (!r.path) return out;
  const head = git(r.path, ["rev-parse", "HEAD"]);
  if (head.status !== 0) { out.git_error = `cannot read the git state of ${r.path}`; return out; }
  out.head = head.stdout.trim();
  const st = git(r.path, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  if (st.status !== 0) { out.git_error = `cannot read the git state of ${r.path}`; return out; }
  const entries = st.stdout.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.length < 4) continue;
    const paths = [e.slice(3)];
    if (/[RC]/.test(e.slice(0, 2))) paths.push(entries[++i] ?? "");   // a rename or copy lists its source next
    for (const p of paths) {
      if (p.startsWith(SPECS_PREFIX)) out.specs_changes.push(p);
      else if (p && out.first_dirty === null) out.first_dirty = p;
    }
  }
  out.dirty_outside_specs = out.first_dirty !== null;
  if (r.build_head) out.descends = git(r.path, ["merge-base", "--is-ancestor", r.build_head, "HEAD"]).status === 0;
  return out;
}

function commitHint(member, specsDir) {
  const top = git(path.resolve(specsDir), ["rev-parse", "--show-toplevel"]);
  let form = top.status === 0 && sameRealDir(top.stdout.trim(), member.path) ? member.head : null;
  if (form === null) {
    let aliases = null;
    try { ({ aliases } = workspaceAliases(specsDir)); } catch (err) { if (!(err instanceof Refusal)) throw err; }
    const alias = Object.keys(aliases ?? {}).find((name) => sameRealDir(aliases[name], member.path));
    if (alias !== undefined) form = `${alias}=${member.head}`;
  }
  return form === null ? "" : `; after a squash merge or a rebase record it with --commit ${form}`;
}

// the revision check over every member in order: { repos, reason }. `specsDir` is null for a commit-bound recording.
function checkRevision(run, specsDir) {
  if (run.unreadable) return { repos: [], reason: run.unreadable };   // the build itself is not known
  const members = runRepos(run).map(inspectRepo);
  const solo = members.length === 1 && members[0].alias === null;
  // a workspace run that lists no member binds the attempt to no revision at all
  let reason = members.length === 0 ? "the build recorded no final head (the workspace run lists no repos)" : null;
  for (const m of members) {
    const in_ = solo ? "" : ` in ${m.alias}`;
    if (!m.build_head) reason = `the build recorded no final head${in_}`;
    else if (!m.path) reason = `the build recorded no repository path${in_}`;
    else if (m.git_error) reason = `${m.git_error}${in_}`;
    else if (m.first_dirty !== null) reason = `uncommitted changes outside .claude/specs${in_}: ${m.first_dirty}`;
    else if (!m.descends) {
      const hint = specsDir === null ? "" : commitHint(m, specsDir);
      reason = `HEAD ${m.head} does not descend from the build head ${m.build_head}${in_}${hint}`;
    }
    if (reason) break;
  }
  const repos = members.map(({ alias, path: p, build_head, head, specs_changes, dirty_outside_specs }) => ({ alias, path: p, build_head, head, specs_changes, dirty_outside_specs }));
  return { repos, reason };
}

// ---- the runner's stdout ----
const reEsc = (s) => s.replace(/[^\w]/g, "\\$&");

function parseRun(stdout, pin) {
  const text = Buffer.isBuffer(stdout) ? stdout.toString("utf8") : String(stdout ?? "");
  const lines = text.split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const outcomeRe = new RegExp(`^${reEsc(pin)}: (holds|VIOLATED|NOT CHECKED(?: \\((.*)\\))?)$`);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (outcomeRe.test(lines[i])) { at = i; break; }
  const m = at >= 0 ? outcomeRe.exec(lines[at]) : null;
  const ctrlRe = new RegExp(`^${reEsc(pin)}: negative control: (\\S+) <- (\\S+) \\(constant (\\S+)\\)$`);
  const evRe = new RegExp(`^${reEsc(pin)}: evidence (\\S+)$`);
  const controls = [];
  const evidence = [];
  for (const l of lines) {
    const c = ctrlRe.exec(l);
    if (c) controls.push({ rule: c[1], config: c[2], constant: c[3] });
    const e = evRe.exec(l);
    if (e) evidence.push(e[1]);
  }
  // the identity: the three `tlc-check: checker` lines before the first `<pin>:` line, each exactly once
  const firstPin = lines.findIndex((l) => l.startsWith(`${pin}: `));
  const prefix = firstPin < 0 ? lines : lines.slice(0, firstPin);
  const pick = (re) => prefix.map((l) => re.exec(l)).filter(Boolean);
  const mode = pick(/^tlc-check: checker mode (\S+)$/);
  const jar = pick(/^tlc-check: checker jar sha256 (\S+) pinned (yes|no) tla2tools (\S+)$/);
  const runtime = pick(/^tlc-check: checker runtime (.+)$/);
  const identity = {
    mode: mode[0]?.[1] ?? null,
    jar_sha256: jar[0] && jar[0][1] !== "none" ? jar[0][1] : null,
    pinned: jar[0]?.[2] === "yes",
    tla2tools: jar[0] && jar[0][3] !== "unknown" ? jar[0][3] : null,
    runtime: runtime[0]?.[1] ?? null,
    once: mode.length === 1 && jar.length === 1 && runtime.length === 1,
  };
  let trace = null;
  if (at >= 0) {
    let from = at;
    while (from > 0 && /^(State \d+: |\.\.\. \(\d+ states omitted\))/.test(lines[from - 1])) from--;
    trace = lines.slice(from, at).join("\n");
  }
  let scenario = null;
  if (m?.[1] === "VIOLATED") {
    const scenarioRe = new RegExp(`^${reEsc(pin)}: scenario after the violation: (reached|not reached|not established)(?: \\((.*)\\))?$`);
    const found = lines.map((l) => scenarioRe.exec(l)).find(Boolean);
    scenario = { state: found?.[1] ?? "not established", why: found?.[2] ?? "" };
  }
  return {
    scenario,
    outcome_lines: lines.filter((l) => outcomeRe.test(l)).length,
    outcome: m ? (m[1].startsWith("NOT CHECKED") ? "NOT CHECKED" : m[1]) : null,
    outcome_line: m ? lines[at] : null,
    reason: m?.[2] ?? "",
    controls,
    evidence,
    identity,
    witness: lines.find((l) => l.startsWith(`${pin}: witness reached`)) ?? null,
    trace,
  };
}

// The runner's own record against what it left behind. Returns {ok, reason}.
export function checkRunner({ stdout, status, signal }, pin, evidenceDir, rules, strict = false) {
  const fail = (reason) => ({ ok: false, reason });
  if (signal) return fail(`runner killed by ${signal}`);
  const p = parseRun(stdout, pin);
  if (!p.outcome) return fail("the checker printed no outcome line");
  if (p.outcome_lines > 1) return fail(`the checker printed ${p.outcome_lines} outcome lines`);
  const want = { holds: 0, VIOLATED: 1, "NOT CHECKED": 2 }[p.outcome];
  if (status !== want) return fail(`runner exit ${status} disagrees with outcome ${p.outcome}`);
  // the evidence run of a negative control: Broken.cfg -> broken, Broken.<R>.cfg -> broken.<R> (the runner's naming)
  const controlRun = (c) => (c.config === "Broken.cfg" ? "broken" : `broken.${c.config.replace(/^Broken\./, "").replace(/\.cfg$/, "")}`);
  const required = [];
  if (p.outcome === "holds") {
    required.push("normal", "witness", "broken");
    // the whole set of control lines must map the pin's rules one to one, before any evidence is looked at
    for (const c of p.controls) if (!rules.includes(c.rule)) return fail(`negative control recorded for ${c.rule}, which is not a rule of the pin`);
    for (const rule of rules) {
      const lines = p.controls.filter((x) => x.rule === rule);
      if (lines.length > 1) return fail(`conflicting negative control lines for ${rule}: ${lines.map((x) => `${x.rule} <- ${x.config}`).join("; ")}`);
    }
    for (const c of p.controls) required.push(controlRun(c));
  } else if (p.outcome === "VIOLATED") required.push("normal");
  for (const run of new Set([...required, ...p.evidence])) {
    if (!isFile(path.join(evidenceDir, `${pin}.${run}.out`), strict)) return fail(`raw output missing for ${run}`);
    if (!isFile(path.join(evidenceDir, `${pin}.${run}.rc`), strict)) return fail(`exit code missing for ${run}`);
  }
  if (p.outcome === "holds") {
    // one distinct, complete evidence run per rule: a run (one Broken config) never covers two rules
    const owner = new Map();
    for (const rule of rules) {
      const c = p.controls.find((x) => x.rule === rule);
      if (!c) return fail(`no negative control recorded for ${rule}`);
      if (c.config !== "Broken.cfg" && c.config !== `Broken.${rule}.cfg`) return fail(`negative control for ${rule} comes from ${c.config}, not Broken.cfg or Broken.${rule}.cfg`);
      const run = controlRun(c);
      if (owner.has(run)) return fail(`negative control for ${rule} shares the ${run} run with ${owner.get(run)}`);
      owner.set(run, rule);
    }
  }
  return { ok: true, reason: "" };
}

// ---- the arguments ----
const USAGE = "usage: guard-record.mjs <specs-dir> <slug> <KI-n> <model-dir> (<tracker-file> | --commit <sha> | --commit <alias>=<sha> ...) [<fix-slug>] [--check] [--approve-property <token> --go \"<words>\"] [--run-replay]";
const OPTION_NAMES = ["--check", "--approve-property", "--go", "--commit", "--run-replay"];
const isValue = (arg) => arg !== undefined && !OPTION_NAMES.includes(arg);

// <specs-dir> <slug> <KI-n> <model-dir>, then positionals and options in any order. Without --commit the positionals are
// <tracker-file> [<fix-slug>] (today's form); with --commit there is no tracker file and at most a <fix-slug>.
function parseArgs(argv) {
  if (argv.length < 4) refuse(USAGE);
  const [specsDir, slug, id, modelDir] = argv;
  const rest = [];
  const commits = [];
  const options = { check: false, approveProperty: null, go: null, runReplay: false };
  for (let i = 4; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") options.check = true;
    else if (a === "--run-replay") options.runReplay = true;
    else if (a === "--approve-property") {
      if (!isValue(argv[i + 1]) || options.approveProperty !== null) refuse(USAGE);
      options.approveProperty = argv[++i];
    } else if (a === "--go") {
      if (!isValue(argv[i + 1]) || options.go !== null) refuse(USAGE);
      options.go = argv[++i];
    } else if (a === "--commit") {
      if (i + 1 >= argv.length) refuse(USAGE);
      commits.push(argv[++i]);
    } else rest.push(a);
  }
  if ((options.approveProperty === null) !== (options.go === null) || options.go?.trim() === "") {
    refuse(`--approve-property and --go "<the operator's words>" go together, and the words are not blank\n${USAGE}`);
  }
  if (!commits.length) {
    if (rest.length < 1 || rest.length > 2) refuse(USAGE);
    return { specsDir, slug, id, modelDir, trackerFile: rest[0], fixArg: rest[1], commits, options };
  }
  if (rest.length > 1) refuse(USAGE);   // a tracker file and --commit together
  const parsed = commits.map((v) => {
    // alias syntax is the workspace resolver's (ALIAS_RE); the sha is 7-40 hex
    const eq = v.indexOf("=");
    const alias = eq === -1 ? null : v.slice(0, eq);
    const sha = eq === -1 ? v : v.slice(eq + 1);
    if ((alias !== null && !ALIAS_RE.test(alias)) || !/^[0-9a-fA-F]{7,40}$/.test(sha)) refuse(`not a commit: ${v}`);
    return { alias, sha: sha.toLowerCase(), given: v };
  });
  const aliased = parsed.filter((c) => c.alias !== null).length;
  if (aliased && aliased !== parsed.length) refuse(USAGE);   // bare and aliased forms do not mix
  if (!aliased && parsed.length > 1) refuse(USAGE);   // one bare commit at most
  const seen = new Set();
  for (const c of parsed) {
    if (seen.has(c.alias)) refuse(`repo alias ${c.alias} is given twice`);
    seen.add(c.alias);
  }
  if (rest.length === 1 && isFile(rest[0])) refuse(`${rest[0]} is a file, not a fix slug`);
  return { specsDir, slug, id, modelDir, trackerFile: null, fixArg: rest[0], commits: parsed, options };
}

// The aliases of the nearest workspace at or above dir, as a null-prototype map (alias -> repo root), or null when there is no
// workspace. Every workspace input (the marker's shape, its id and repos map, child repo discovery, overrides) goes through the
// shared resolver (review-tracker/server/workspace.mjs), so the recorder accepts exactly the workspaces and aliases it accepts;
// its WorkspaceError is a refusal, raised before anything is written or locked. A marker that is there but cannot be read (an I/O
// error, not bad content) is an unreadable input: its reason is returned in `unreadable`, and the attempt is blocked with it.
// Returns { aliases, unreadable }: aliases is null without a workspace (or with an unreadable marker), unreadable null or the reason.
function workspaceAliases(dir) {
  try {
    const root = findWorkspace(dir);
    if (root === null) return { aliases: null, unreadable: null };
    const marker = path.join(root, ".spec-workspace.json");
    try { fs.readFileSync(marker); } catch (err) {
      if (err?.code && err.code !== "ENOENT") return { aliases: null, unreadable: unreadable(".spec-workspace.json", err) };
    }
    try {
      return { aliases: Object.assign(Object.create(null), workspaceRepos(root)), unreadable: null };
    } catch (err) {
      // the resolver's own read of the marker failed with an I/O error (its WorkspaceError carries the errno code): an unreadable
      // input, never a refusal. Bad content (no errno code) stays the resolver's refusal.
      const io = err instanceof WorkspaceError && err.message.startsWith(`${marker} is not readable JSON (`)
        ? /\((E[A-Z0-9]+)\)$/.exec(err.message) : null;
      if (io) return { aliases: null, unreadable: unreadable(".spec-workspace.json", { code: io[1] }) };
      throw err;
    }
  } catch (err) {
    if (err instanceof WorkspaceError) refuse(err.message);
    throw err;
  }
}

// the full commit of sha in repo, an ancestor of its HEAD, or a refusal
export function resolveCommit(repo, sha, given, where) {
  const r = git(repo, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
  const full = r.status === 0 ? r.stdout.trim() : "";
  if (!/^[0-9a-f]{40}$/.test(full)) refuse(`not a commit: ${given}`);
  if (git(repo, ["merge-base", "--is-ancestor", full, "HEAD"]).status !== 0) refuse(`${full.slice(0, 8)} is not an ancestor of HEAD in ${where}`);
  return full;
}

// A commit-bound recording: no tracker file. The spec must be approved; the run object has the tracker's shape
// ({ repo, final_head } or { repos: {alias: {path}}, final_heads }), so the revision check and the binding are unchanged.
function commitRun(specsDir, slug, commits) {
  let spec = null;
  let specReason = null;   // a spec that is there but cannot be read: the attempt is blocked with the reason (missing: not approved)
  try { spec = fs.readFileSync(path.join(specsDir, `${slug}.md`), "utf8"); } catch (err) {
    if (err?.code !== "ENOENT") specReason = unreadable(`${slug}.md`, err);
  }
  if (specReason === null && (spec === null || !(spec.split("\n")[1] ?? "").startsWith("> Status: APPROVED by user"))) refuse(`the spec of ${slug} is not approved`);
  const run = commitRunRepos(specsDir, commits);
  if (specReason !== null) run.unreadable = specReason;
  return run;
}
function commitRunRepos(specsDir, commits) {
  if (commits[0].alias === null) {
    const top = git(path.resolve(specsDir), ["rev-parse", "--show-toplevel"]);
    if (top.status !== 0) refuse(`${specsDir} is not in a git repository`);
    const repo = top.stdout.trim();
    return { repo, final_head: resolveCommit(repo, commits[0].sha, commits[0].given, repo) };
  }
  const ws = workspaceAliases(specsDir);
  if (ws.unreadable !== null) return { unreadable: ws.unreadable };   // the repos are not known: the attempt is blocked (checkRevision)
  const { aliases } = ws;
  // null-prototype: an alias such as __proto__ is an own key that round-trips with its commit
  const repos = Object.create(null);
  const final_heads = Object.create(null);
  for (const c of commits) {
    const repo = aliases !== null && Object.hasOwn(aliases, c.alias) ? aliases[c.alias] : null;
    if (!repo) refuse(`unknown repo alias ${c.alias}`);
    repos[c.alias] = { path: repo };
    final_heads[c.alias] = resolveCommit(repo, c.sha, c.given, c.alias);
  }
  return { repos, final_heads };
}

// ---- the counterexample: its replay and its review ----

// The repo a replay (and a review's Code column) belongs to: the replay's `repo` alias, else `repo`, else the run's first repo.
function replayRepo(replay, revision) {
  const repos = list(revision?.repos).map(obj);
  const want = typeof replay?.repo === "string" ? replay.repo : "repo";
  return repos.find((r) => (r.alias ?? "repo") === want) ?? (typeof replay?.repo === "string" ? null : repos[0] ?? null);
}

const tail = (buf) => (Buffer.isBuffer(buf) ? buf.subarray(Math.max(0, buf.length - 4000)).toString("utf8") : "");

// the registered worktrees of a repo: the raw `worktree list --porcelain -z` text, or null when it cannot be read
function worktreeSnapshot(repoPath) {
  try {
    const ls = git(repoPath, ["worktree", "list", "--porcelain", "-z"]);
    return ls.error || ls.status !== 0 ? null : String(ls.stdout ?? "");
  } catch { return null; }
}

// the `worktree ` paths of a snapshot (resolved); null when the snapshot is not readable text
const snapshotPaths = (text) => (typeof text === "string"
  ? text.split("\0").filter((l) => l.startsWith("worktree ")).map((l) => path.resolve(l.slice(9)))
  : null);

const sameRealDir = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; } };

// A directory's creation identity: device, inode and birth time from `lstat` — attributes a replacement directory cannot
// copy. Null when the path is not a real directory (a symlink is never it) or the filesystem reports no usable inode.
const lstatIdentity = (p) => {
  try {
    const st = fs.lstatSync(p);
    if (!st.isDirectory() || st.isSymbolicLink()) return null;
    const { dev, ino, birthtimeMs } = st;
    return Number.isSafeInteger(dev) && Number.isSafeInteger(ino) && Number.isFinite(birthtimeMs) ? { dev, ino, birthtimeMs } : null;
  } catch { return null; }
};
const sameIdentity = (p, id) => {
  if (id === null || id === undefined) return false;
  const now = lstatIdentity(p);
  return now !== null && now.dev === id.dev && now.ino === id.ino && now.birthtimeMs === id.birthtimeMs;
};

// <git common dir>/worktrees: where a linked worktree's admin entry lives; null when it cannot be resolved
const worktreesDirOf = (repoPath) => {
  try {
    const common = git(repoPath, ["rev-parse", "--git-common-dir"]);
    const out = String(common.stdout ?? "").trim();
    if (common.error || common.status !== 0 || out === "") return null;
    return path.resolve(fs.realpathSync(path.resolve(repoPath)), out, "worktrees");
  } catch { return null; }
};
// an admin entry's `gitdir` file: the checkout `.git` it names, or null
const gitdirOf = (d) => {
  try { return fs.readFileSync(path.join(d, "gitdir"), "utf8").replace(/\n$/, ""); }
  catch { return null; }
};
// the admin entries under `wd` whose `gitdir` file names exactly `<tmpPath>/.git`: content, never a basename — an entry
// whose name happens to match the temporary path's is someone else's
const entriesNaming = (wd, tmpPath) => {
  const want = `${path.resolve(tmpPath)}/.git`;
  const hits = [];
  let names;
  try { names = fs.readdirSync(wd); } catch { return []; }
  for (const name of names) {
    const d = path.resolve(wd, name);
    try { if (!fs.statSync(d).isDirectory()) continue; } catch { continue; }
    if (gitdirOf(d) === want) hits.push(d);
  }
  return hits;
};
// recorded right after `git worktree add` returned successfully and before the replay command is spawned: the path and
// creation identity of the one admin entry whose `gitdir` names the temporary path. An entry is captured only when it is
// proven new — its name absent from the pre-add listing of <git common dir>/worktrees, and its `lstat` birth time not
// earlier than the attempt's start — and its `gitdir` names the temporary path; an entry that existed before the attempt is
// never captured. Null when it cannot be proven.
const captureReplayEntry = (repoPath, tmpPath, attemptStart, worktreesBefore) => {
  const hits = entriesNaming(worktreesDirOf(repoPath), tmpPath);
  if (hits.length !== 1) return null;
  if (Array.isArray(worktreesBefore) && worktreesBefore.includes(path.basename(hits[0]))) return null;
  const identity = lstatIdentity(hits[0]);
  if (identity === null || identity.birthtimeMs < attemptStart) return null;
  return { path: hits[0], identity };
};

// The replay of a counterexample (D14): `argv` runs, no shell, with its cwd a throwaway `git worktree add --detach` of the replay
// repo's bound head under os.tmpdir(), and is killed after timeout_sec (default 600). Never throws: every error is recorded as an
// inconclusive verdict with its why. Cleanup owns the worktree from the moment creation begins, not from the moment it succeeds:
// `worktree add` runs inside its own catch, a non-zero status and a thrown error are the same, and one cleanup routine, called
// from the single finally below, recognises what is its own only by identities recorded before the replay command ran — the
// checkout's creation identity from `lstat` right after `mkdtempSync`, the admin entry's path and identity captured right after
// the add returned (whatever it reported), and the pre-add listings of the registered worktrees and of <git common
// dir>/worktrees. So an add that reports an error or throws after creating the checkout is cleaned up exactly like a successful one, a replay that moves or
// damages its own worktree still leaves nothing registered or on disk, and nothing of anyone else's is touched. A removal that
// cannot be completed leaves the verdict inconclusive with a why naming `worktree remove`.
function replayCounterexample(replay, revision) {
  const argv = list(replay.argv).map(String);
  const repo = replayRepo(replay, revision);
  const rec = { argv, repo: repo ? repo.alias ?? "repo" : typeof replay.repo === "string" ? replay.repo : "repo", commit: repo?.build_head ?? null, exit: null, signal: null, verdict: "inconclusive", why: "", stdout_tail: "", stderr_tail: "" };
  const inconclusive = (why) => { rec.verdict = "inconclusive"; rec.why = why; return rec; };
  if (!repo?.path || !rec.commit) return inconclusive(`no bound head for repo ${rec.repo}`);
  let tmp = null;
  let beforeText = null;
  let captured = null;
  const attemptStart = Date.now();   // taken before the temporary directory exists: an entry older than this is not ours
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "guard-replay-"));
    // recorded before the add: cleanup later recognises its own only by these identities, never by a name or path looked
    // up afterwards — an entry or directory a replacement put there cannot carry them
    captured = {
      attemptStart,
      creation: lstatIdentity(tmp),
      entry: null,
      worktreesBefore: (() => { try { return fs.readdirSync(worktreesDirOf(repo.path)); } catch { return null; } })(),
    };
    beforeText = worktreeSnapshot(repo.path);
    let add;
    try {
      add = git(repo.path, ["worktree", "add", "--detach", tmp, rec.commit]);
    } catch (err) {   // a thrown add is a failing add: the finally below cleans up whatever was created either way
      add = { error: err, status: null, stderr: errText(err) };
    }
    // captured whatever the add reported: an add that errors or throws after creating the checkout and its
    // entry leaves them recorded here, with the identity taken before anything else can move them — and only
    // an entry proven new (absent from the pre-add listing, born after the attempt started) is captured
    captured.entry = captureReplayEntry(repo.path, tmp, attemptStart, captured.worktreesBefore);
    if (add.error || add.status !== 0) {
      return inconclusive(`worktree add failed: ${firstLine(add.error?.message ?? add.stderr) || `exit ${add.status}`}`);
    }
    const timeoutSec = typeof replay.timeout_sec === "number" ? replay.timeout_sec : 600;
    const r = spawnSync(argv[0], argv.slice(1), { cwd: tmp, shell: false, timeout: Math.ceil(timeoutSec * 1000), killSignal: "SIGKILL", encoding: "buffer", maxBuffer: 64 * 1024 * 1024, env: process.env });
    rec.exit = r.status;
    rec.signal = r.signal ?? null;
    rec.stdout_tail = tail(r.stdout);
    rec.stderr_tail = tail(r.stderr);
    if (r.error?.code === "ETIMEDOUT") rec.why = "timeout";
    else if (r.error) rec.why = `spawn failed: ${errText(r.error)}`;
    else if (r.signal) rec.why = `killed by ${r.signal}`;
    else {
      const lines = Buffer.isBuffer(r.stdout) ? r.stdout.toString("utf8").split(/\r?\n/) : [];
      const want = Number.isInteger(replay.reproduces_exit) ? replay.reproduces_exit : 1;
      if (r.status === want && lines.includes("replay: reproduced")) rec.verdict = "reproduced";
      else if (r.status === 0 && lines.includes("replay: not reproduced")) rec.verdict = "not reproduced";
      else rec.why = `exit ${r.status} without the matching replay line`;
    }
  } catch (err) {
    rec.verdict = "inconclusive";
    rec.why = `replay failed: ${errText(err)}`;
  } finally {
    if (tmp !== null) {
      let fail = null;
      try { fail = cleanupReplayWorktree(repo.path, tmp, beforeText, captured); }
      catch (err) { fail = errText(err); }
      if (fail !== null) { rec.verdict = "inconclusive"; rec.why = `worktree remove failed: ${fail}`; }
    }
  }
  if (rec.verdict === "reproduced" || rec.verdict === "not reproduced") rec.why = "";
  return rec;
}
const firstLine = (t) => String(t ?? "").split(/\r?\n/).find((l) => l.trim()) ?? "";

// Cleans up a replay worktree. Inputs: the temporary path the replay was given, the repo's `worktree list --porcelain -z`
// snapshot taken before `git worktree add` ran, and what the recorder recorded beforehand (`captured`): the attempt's
// start (a `Date.now()` taken before `mkdtempSync`), the checkout's creation identity from `lstat` right after
// `mkdtempSync`, the admin entry's path and identity captured right after the add returned (whatever it reported, and only
// when the entry is proven new), and the pre-add listing of <git common dir>/worktrees. Ownership is recognised only by
// identities recorded before the replay command ran and by attributes a replacement cannot copy — never by a name, a path,
// a registration or a `status` looked up afterwards. The admin entry under <git common dir>/worktrees/ is this replay's only
// when it was captured and still carries its recorded identity and its newness proofs, or — when nothing was captured,
// after a failed add — when it is found as the difference: its `gitdir` file names the temporary path (content, never a
// basename), the registered path it names is none of the pre-add snapshot's, its name is none of the pre-add listing's,
// and, when the attempt's start is recorded, its `lstat` birth time is not earlier than it. An entry that existed before
// the replay started is never deleted, unlocked or modified. A directory is the replay's checkout under exactly two proofs: its
// `lstat` identity equals the recorded creation identity, or its own `.git` file resolves to this replay's admin entry.
// There is no third proof: a path, a registration, a clean or empty `status`, an index or tree comparison, a basename, an
// emptiness or a scan hit without a proof never authorizes a deletion, and a proven checkout found elsewhere makes the
// registration stale wherever else it points. The creation path, the entry's named path and the siblings of either are only
// places to look; the scanned parents are derived from the paths themselves, so the scan never depends on a path still
// existing. Every deletion and every `git worktree remove` runs from `removeOwned` alone, which performs the proof itself
// and touches nothing when it fails; nothing is ever unlocked by path — the entry's own `locked` file is the only lock
// handled, and only by being deleted. When no proof can be found — the filesystem reports no usable inode, or the checkout
// is gone beyond reach — only the admin entry is deleted, nothing on disk is touched whatever its contents, and the text
// returned makes the replay verdict inconclusive naming `worktree remove`, with the attempt's outcome and reason unchanged;
// when not even the entry can be proven, only a directory at a place the replay started that carries the creation proof may
// go, whatever it holds, and anything else left there is reported, not touched. No repo-wide `git worktree prune`, which
// drops other worktrees' registrations (KI-1). Up to 3 rounds of deletion for transient Git and filesystem errors. Returns
// null when the entry is gone, no proven directory is left, and `git worktree remove` itself did not fail; the text of the
// first failed `git worktree remove` when it did, even if a later round recovered; else the first failure of a step that
// left something behind.
function cleanupReplayWorktree(repoPath, tmpPath, beforeText, captured = null) {
  let removeFailure = null;   // a failed `git worktree remove`: kept even when a later round recovers
  let stepFailure = null;     // any other failed step: kept only when something is left behind
  const noteStep = (why) => { stepFailure ??= why; };
  const started = new Set([path.resolve(tmpPath)]);
  try { started.add(fs.realpathSync(path.resolve(tmpPath))); } catch { /* the directory is already gone */ }
  const attempted = new Set();   // every directory a deletion was aimed at; what remains there is reported
  // a worktree's `.git` file: its text when there, null when absent, undefined when it cannot be read
  const readGitFile = (p) => {
    try { return fs.readFileSync(path.join(p, ".git"), "utf8"); }
    catch (err) { return err?.code === "ENOENT" ? null : undefined; }
  };
  const before = snapshotPaths(beforeText);
  // the admin entry: proven before any use, from the capture taken before the replay ran or — when the add failed and
  // nothing was captured — from content alone, as the difference against the pre-add listings. Both ways the entry is
  // proven new: absent from the pre-add listing of <git common dir>/worktrees, born after the attempt started when that
  // start is recorded, and its `gitdir` names the temporary path
  const entry = (() => {
    const cap = captured?.entry ?? null;
    if (cap !== null) {   // only the captured path, only while it carries its recorded identity
      if (cap.identity === null) return null;   // no captured identity is no proof: the entry is never touched
      return sameIdentity(cap.path, cap.identity) ? path.resolve(cap.path) : null;
    }
    if (before === null) return null;
    const hits = entriesNaming(worktreesDirOf(repoPath), tmpPath).filter((d) => {
      const g = gitdirOf(d);
      if (g === null || !g.endsWith("/.git")) return false;
      if (before.some((b) => sameRealDir(b, path.resolve(path.dirname(g))))) return false;   // pre-existing: never ours
      const wb = captured?.worktreesBefore;
      if (Array.isArray(wb) && wb.includes(path.basename(d))) return false;   // a pre-add name: someone else's entry
      const start = captured?.attemptStart;
      if (typeof start === "number") {   // born before this attempt: someone else's entry
        const id = lstatIdentity(d);
        if (id === null || id.birthtimeMs < start) return false;
      }
      return true;
    });
    return hits.length === 1 ? hits[0] : null;
  })();
  // the admin entry's `gitdir` file names the worktree's current `.git` file; re-read whole and followed at every step,
  // so it follows a `git worktree move`
  const entryCurrent = () => {
    if (entry === null) return null;
    try {
      const g = fs.readFileSync(path.join(entry, "gitdir"), "utf8").replace(/\n$/, "");
      return g.endsWith("/.git") ? path.resolve(path.dirname(g)) : null;
    } catch { return null; }
  };
  const entryNames = (p) => { const c = entryCurrent(); return c !== null && c === path.resolve(p); };
  // the checkout's `.git` file names exactly this admin entry; compared exactly, because a path may hold a newline and one
  // entry's name may be a prefix of another's
  const backlink = (p) => {
    const c = readGitFile(p);
    if (typeof c !== "string" || entry === null) return false;
    const body = c.replace(/\n$/, "");
    const entries = [entry];
    try { entries.push(fs.realpathSync(entry)); } catch { /* the entry is gone; the recorded path stands */ }
    return entries.some((e) => body === `gitdir: ${e}`);
  };
  // proof of what a directory is: the creation identity recorded before the replay ran, or the `.git` backlink to the
  // captured admin entry — never a path, a name, a registration or a status
  const proof = (p) => backlink(p) || sameIdentity(p, captured?.creation);
  // proof that the admin entry is this replay's: its captured identity, and the newness proofs of the capture — name
  // absent from the pre-add listing, born after the attempt's start — re-checked at every use; an entry identified after a
  // failed add, as the difference against the pre-add listings, is proven by that identification
  const entryProven = () => {
    if (entry === null) return false;
    const cap = captured?.entry ?? null;
    if (cap === null) return true;
    if (!sameIdentity(entry, cap.identity)) return false;
    const wb = captured?.worktreesBefore;
    if (Array.isArray(wb) && wb.includes(path.basename(entry))) return false;
    const start = captured?.attemptStart;
    if (typeof start === "number") {
      const id = lstatIdentity(entry);
      if (id === null || id.birthtimeMs < start) return false;
    }
    return true;
  };
  const gitArg = (args) => {
    try { return git(repoPath, args); }
    catch (err) { return { error: err, status: null, stderr: errText(err) }; }
  };
  const listWorktrees = () => {
    try {
      const ls = git(repoPath, ["worktree", "list", "--porcelain", "-z"]);
      if (ls.error || ls.status !== 0) return { failed: `cannot list worktrees: ${firstLine(ls.error?.message ?? ls.stderr) || `exit ${ls.status}`}` };
      return { paths: snapshotPaths(String(ls.stdout ?? "")) ?? [] };
    } catch (err) { return { failed: `cannot list worktrees: ${errText(err)}` }; }
  };
  // the replay path's only deleter, and the only caller of `git worktree remove`: it proves the path is this replay's own
  // before touching it and returns false, touching nothing, when no proof holds. A directory is proven by `proof`; the
  // admin entry by `entryProven`. A proven checkout that the entry still registers is removed through Git, after the
  // entry's own `locked` file is deleted — never an unlock by path, which may belong to another worktree by then
  const removeOwned = (p) => {
    p = path.resolve(p);
    const isEntry = entry !== null && p === entry;
    if (!(isEntry ? entryProven() : proof(p))) return false;
    if (!isEntry && entryNames(p)) {
      try { fs.rmSync(path.join(entry, "locked"), { force: true }); } catch { /* no lock, or none needed */ }
      const rm = gitArg(["worktree", "remove", "--force", "--force", p]);
      if (rm.error || rm.status !== 0) removeFailure ??= firstLine(rm.error?.message ?? rm.stderr) || `exit ${rm.status}`;
    }
    attempted.add(p);
    try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
    catch (err) { noteStep(`cannot delete ${p}: ${errText(err)}`); }
    return true;
  };
  // places to look for the checkout — never, by themselves, a reason to delete anything: a scan hit counts only under one
  // of the two proofs. The parents come from the paths themselves, so the scan does not depend on any path still existing
  const look = () => {
    const found = new Set();
    const probe = (p) => { p = path.resolve(p); if (proof(p)) found.add(p); };
    for (const p of started) probe(p);
    const named = entryCurrent();
    if (named !== null) probe(named);
    const parents = new Set([path.dirname(path.resolve(tmpPath))]);
    if (named !== null) parents.add(path.dirname(named));
    for (const parent of parents) {
      let names;
      try { names = fs.readdirSync(parent); }
      catch { continue; }   // unreadable or gone
      for (const name of names) probe(path.resolve(parent, name));
    }
    return [...found];
  };
  const stillRegistered = () => {
    if (fs.existsSync(entry)) return "the replay worktree is still a registered worktree";
    const re = listWorktrees();
    if (re.failed) { noteStep(re.failed); return "the replay worktree's removal cannot be confirmed"; }
    return re.paths.some((p) => proof(p) || entryNames(p)) ? "the replay worktree is still a registered worktree" : null;
  };
  if (entry === null) {
    // no admin entry could be proven: no registration is ours to remove, and of what sits at the places this replay
    // started, only a directory carrying the creation proof may go, whatever it holds; anything else there is reported,
    // never touched
    for (const p of started) removeOwned(p);
    const left = [...started].find((p) => fs.existsSync(p));
    return stepFailure ?? (left !== undefined ? "the replay worktree could not be identified for removal" : null);
  }
  let leftBehind = null;
  for (let round = 0; round < 3; round++) {
    const proven = look();
    if (proven.length === 0) {
      // no directory anywhere carries a proof: the checkout is not locatable — moved somewhere unknown, destroyed, or its
      // registered path is something else's now. Only the admin entry goes; nothing on disk is touched, whatever its
      // contents, and the text returned makes the replay verdict inconclusive naming `worktree remove`
      removeOwned(entry);
      leftBehind = stillRegistered();
      if (leftBehind === null) return removeFailure ?? "the replay checkout was moved and could not be located";
      continue;   // the entry could not be removed yet: retry
    }
    for (const t of proven) removeOwned(t);
    removeOwned(entry);   // this replay's admin entry alone, under its proof; never a repo-wide prune (KI-1)
    leftBehind = stillRegistered();
    if (leftBehind === null) {
      for (const p of new Set([...attempted, ...started])) {
        if (fs.existsSync(p) && proof(p)) { leftBehind = `${p} is still on disk`; break; }
      }
    }
    if (leftBehind === null) break;
  }
  if (removeFailure !== null) return removeFailure;
  return leftBehind === null ? null : stepFailure ?? leftBehind;
}

// The states of the first counterexample of TLC's raw output: [{n, action}] from State 1 (the initial one) on. A state's action is the
// first word of `State <n>: <Name ...>` (TLC writes `<Name line ..., col .. of module ..>`).
function traceStates(text) {
  const out = [];
  let inTrace = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!inTrace) { if (/^Error: The behavior up to this point is:/.test(raw)) inTrace = true; continue; }
    const m = /^State (\d+): (.*)$/.exec(raw);
    if (!m) continue;
    if (Number(m[1]) !== out.length + 1) break;   // a second behavior starts over at State 1
    out.push({ n: out.length + 1, action: /^<?([A-Za-z_][A-Za-z0-9_]*)/.exec(m[2])?.[1] ?? m[2] });
  }
  return out;
}

// the cells of a Markdown table row, split on unescaped pipes
const cellsOf = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
const lineCount = (text) => { const ls = text.split("\n"); if (ls[ls.length - 1] === "") ls.pop(); return ls.length; };
const VERDICTS = ["Real bug", "Unverified", "Model artifact"];

// The review of a counterexample: Review.md of the recorder's copy of the model snapshot, against the trace of the attempt's raw
// Normal.cfg output (never the runner's 20-state summary) and the files at the bound head of the guard's repo. Returns the value of
// result.json.review: {status: "missing"}, {status: "invalid", reason} or {status: "valid", ...}. A read error (not absence) throws.
function validateReview(copyDir, evDir, pin, revision, replay) {
  let text;
  // a read error other than absence is an error of the guarded region: the attempt is blocked with it (settleBlocked), not invalid
  try { text = fs.readFileSync(path.join(copyDir, "Review.md"), "utf8"); } catch (err) {
    if (err?.code === "ENOENT") return { status: "missing" };
    throw err;
  }
  const invalid = (reason) => ({ status: "invalid", reason });
  const states = traceStates(fs.readFileSync(path.join(evDir, `${pin}.normal.out`), "utf8"));
  {
    const steps = states.slice(1);
    const lines = text.split(/\r?\n/);
    const head = lines.findIndex((l) => l.trim().startsWith("|") && /^step$/i.test(cellsOf(l)[0] ?? "") && /^action$/i.test(cellsOf(l)[1] ?? ""));
    if (head < 0) return invalid("Review.md has no table with the columns Step, Action, Code, Verdict, Note");
    const raw = [];
    for (let i = head + 1; i < lines.length && lines[i].trim().startsWith("|"); i++) {
      if (/^\|?[\s:|-]+\|?$/.test(lines[i].trim()) && /-/.test(lines[i])) continue;   // the |---| separator
      raw.push(cellsOf(lines[i]));
    }
    if (raw.length !== steps.length) return invalid(`Review.md has ${raw.length} rows; the trace has ${steps.length} steps`);
    const repos = list(revision?.repos).map(obj).filter((r) => r.path && r.build_head);
    const preferred = replayRepo(replay, revision);
    const ordered = preferred ? [preferred, ...repos.filter((r) => r !== preferred)] : repos;
    const rows = [];
    for (const [k, cells] of raw.entries()) {
      const i = k + 1;
      if (cells.length < 5) return invalid(`row ${i} has ${cells.length} cells, not 5`);
      const [step, action, code, verdict, ...rest] = cells;
      const note = rest.join("|").trim();
      if (step !== String(i)) return invalid(`row ${i} step ${step} is not ${i}`);
      if (action !== steps[k].action) return invalid(`row ${i} action ${action} is not the trace's ${steps[k].action}`);
      if (!VERDICTS.includes(verdict)) return invalid(`row ${i} verdict ${verdict} is not Real bug, Unverified or Model artifact`);
      if (verdict === "Unverified" && !note) return invalid(`row ${i} Unverified names nothing that would settle it`);
      const m = /^`?(.+):(\d+)`?$/.exec(code);
      const file = m?.[1] ?? "";
      const line = m ? Number(m[2]) : 0;
      if (!m || line < 1 || file.startsWith("/") || file.split("/").some((seg) => seg === ".." || seg === "") || file.includes("\0")) {
        return invalid(`row ${i} code ${code} is not a repo-relative path:line`);
      }
      let found = null;
      for (const r of ordered) {
        const blob = git(r.path, ["cat-file", "blob", `${r.build_head}:${file}`]);
        if (blob.status === 0) { found = { r, length: lineCount(String(blob.stdout)) }; break; }
      }
      if (!found) return invalid(`row ${i} ${file} is not in ${(ordered[0]?.build_head ?? "the bound head").slice(0, 8)}`);
      if (line > found.length) return invalid(`row ${i} ${file}:${line} is past the end of ${file} at ${found.r.build_head.slice(0, 8)}`);
      rows.push({ step: i, action, path: file, line, verdict, note });
    }
    const field = (name) => lines.map((l) => new RegExp(`^\\s*${name}:\\s*(.*?)\\s*$`).exec(l)).find(Boolean)?.[1] ?? "";
    const notModeled = field("Not modeled");
    if (!notModeled) return invalid("Not modeled: missing");
    const bounds = field("Bounds");
    if (!bounds) return invalid("Bounds: missing");
    const count = (v) => rows.filter((r) => r.verdict === v).length;
    return { status: "valid", steps: steps.length, rows, real_bug: count("Real bug"), unverified: count("Unverified"), model_artifact: count("Model artifact"), not_modeled: notModeled, bounds };
  }
}

// ---- main ----
const emptyIdentity = { mode: null, jar_sha256: null, pinned: false, tla2tools: null, runtime: null };

// One recording. The recorder's copy of the model snapshot (written in `record`) is removed here whatever the outcome.
function main(argv) {
  const own = { copyDir: null };
  try { return record(argv, own); } finally {
    if (own.copyDir !== null) removeModelCopy(own.copyDir);
  }
}

function record(argv, own) {
  const { specsDir, slug, id, modelDir, trackerFile, fixArg, commits, options } = parseArgs(argv);
  const km = /^KI-(\d+)$/.exec(id);
  if (!km) refuse(`not a known-issue id: ${id}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) refuse(`not a slug: ${slug}`);
  const fixSlug = fixArg ?? `${slug}-ki-${km[1]}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fixSlug)) refuse(`not a slug: ${fixSlug}`);

  const run = commits.length ? commitRun(specsDir, slug, commits) : checkBuild(trackerFile, slug);
  const boundBy = commits.length ? "commit" : "build";
  const kiFile = path.join(specsDir, `${slug}.known-issues.md`);
  // a known-issues file that is not there is a refusal; one that is there but cannot be read (an I/O error) is an unreadable input:
  // the recording goes on and the attempt is blocked with the read error (the write-ahead reads it again under the lock)
  let kiText = null;
  let kiReason = null;
  let status = "";
  try { kiText = fs.readFileSync(kiFile, "utf8"); } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "EISDIR" || !err?.code) refuse(`cannot read ${kiFile}`);
    kiReason = unreadable(path.basename(kiFile), err);
  }
  if (kiText !== null) {
    const kiLines = kiText.split("\n");
    const row = findRow(kiLines, id);
    status = statusOf(kiLines[row]);   // a row with no Status cell is a refusal, before anything is written
  }

  const now = attemptClock();
  const entryDir = path.join(specsDir, `${slug}.guards.evidence`, id);
  const guardsFile = path.join(specsDir, `${slug}.guards.md`);
  const lockFile = path.join(specsDir, `${slug}.guards.lock`);
  const pin = `P-${km[1]}.1`;
  // 1. model content, 2. revision: read-only, and taken before the recorder writes anything of its own into the specs dir (the lock,
  // the write-ahead), so the revision's specs_changes list what the checkout held before this recording
  // an input that cannot be read (the tracker or the spec here; a model file in model.reason) blocks the attempt with its reason
  const inputReason = run.unreadable ?? kiReason;
  // The model dir is read once, here (F-010): the content check, the token, the words, the digest and the config hashes come from the
  // snapshot, and everything read of the model later (the coverage, the checker) from the recorder's copy of the snapshot.
  const snap = snapshotModel(modelDir);   // never throws: an unreadable entry is listed as such
  seamStep("after-model-snapshot");
  const copyDir = writeModelCopy(snap);
  own.copyDir = copyDir;
  const model = checkModel(modelDir, snap);
  const revision = checkRevision(run, commits.length ? null : specsDir);
  const modelBefore = snap.entries;
  const words = model.reason ? { rules: [], bounds: [], constants: { constants: new Map() } } : modelWords(snap);
  const reads = model.reason ? null : ruleReads(copyDir, model.names, [...(words.constants.constants?.keys() ?? [])]);
  const warnings = model.reason ? [] : switchWarnings(copyDir, snap, model.names, words.constants.constants);
  const unreadConstants = words.constants.unread === undefined ? null
    : `the constants of Normal.cfg cannot be read: ${words.constants.unread}; write each constant once, as one plain Name = value per line`;
  // 1b. the coverage (Coverage.json in the model copy, model content): read-only, before the lock
  const coverage = coverageOf(copyDir, model, revision, inputReason, snap);
  // --approve-property names what it approves: the changed bounds (with the property as it is), or the property when the bounds did
  // not change. On a covered guard (Coverage.json in the model dir, or a readable history with an attempt that recorded coverage), a
  // token other than the needed one is refused before anything is written, whatever the baseline says (also with no baseline). A
  // history that cannot be read counts as uncovered here when Coverage.json is absent (the attempt is then blocked by the history
  // fault). Constants that cannot be read have no token, so any token then leaves the attempt blocked with what cannot be read.
  // On a guard with no coverage anywhere a wrong token is not refused: the attempt is blocked, below.
  const currentToken = model.reason ? null : propertyToken(model.property);
  const current = {
    modelDir,
    property: model.property,
    propertyToken: currentToken,
    rulesSha: snap.entry("Rules.tla")?.sha256 ?? null,
    normalSha: snap.entry("Normal.cfg")?.sha256 ?? null,
    constants: words.constants.constants,
    reads,
    model: snap.entries,
    bytes: snap.bytes,
  };
  const approvable = currentToken !== null && unreadConstants === null;
  // the section before the attempts: a recorder publishes a section after the result it names, so the list holds all it names
  let named = null;
  try {
    const guardsText = readIfPresent(guardsFile);
    named = guardsText === null ? [] : namedInSection(guardsText, id);
  } catch { named = null; }
  let earlier = null;
  const earlierFaults = [];
  try { earlier = readAttempts(entryDir, slug, id, earlierFaults); } catch { earlier = null; }
  let baselineApproval = null;
  const missing = missingHistory({ named, earlier, earlierFaults, status });
  if (missing !== null) {
    const token = approvable ? baselineToken(current, missing) : null;
    if (token === null || options.approveProperty !== token) {
      const otherWay = token === null
        ? `correct the model first, as no token approves a new baseline over this: ${model.reason ?? unreadConstants}`
        : `approve a new baseline with ${approveFlags(token)}`;
      refuse(`the history of ${id} is missing: ${missing.join(", ") || "every decided attempt"}; restore ${slug}.guards.evidence/${id}, or ${otherWay}`);
    }
    baselineApproval = { token, missing, approved_at: today() };
  }
  if (baselineApproval === null && options.approveProperty !== null && approvable) {
    const changes = changesSince(sinceNewBaseline(earlier ?? []), current);
    const problem = changes.error ? null : approvalProblem(changes, current, options.approveProperty);
    if (problem !== null && (!coverage.absent || lastCovered(earlier ?? []) !== null)) {
      refuse(`--approve-property ${options.approveProperty.slice(0, 8)} is not the token needed: ${problem}`);
    }
  }
  // an input already found unreadable (the tracker, the spec, the known-issues file, the workspace marker or a model file) blocks the
  // attempt with its read error; whether Coverage.json is truly absent is then not the question, so it is never a refusal here
  if (options.check && coverage.absent && !coverage.linked && !inputReason && !model.unreadable) {
    // a recheck needs a registry, or an earlier attempt that recorded one (then the attempt is blocked, below). A history that
    // cannot be read in full (the entry dir, or an attempt's result.json that is there but unreadable) may hold that attempt: it is
    // never a refusal, the recording goes on and is blocked with the read error (historyFault, below)
    if (earlier !== null && !earlierFaults.length && !lastCovered(earlier) && !garbledRecord(earlier)) refuse(`--check needs Coverage.json in ${modelDir}`);
  }
  // nothing is recorded when the lock cannot be taken or the write-ahead fails: no attempt dir, and the lock is released
  const notRecorded = (why) => {
    console.error(`guard-record: not recorded: ${why}; no attempt was recorded`);
    return 2;
  };

  // Order of one recording: 1. take the publication lock, 2. write ahead (the Status, then the entry published as if its latest
  // attempt were a blocked one), 3. create the attempt dir and run the checker, do every read the final publication needs, write
  // result.json and publish from the full history, 4. release the lock. So a recording that fails or is interrupted at any point
  // after step 2 leaves the entry showing a non-pass.
  let holder = null;
  try {
    try { holder = acquireLock(lockFile); } catch (err) {
      if (err instanceof LockBlocked) return notRecorded(err.message);
      throw err;
    }
    // under the lock, so it is the id createAttemptDir takes below; an entry dir that cannot be listed still gets its Status demoted
    // by the write-ahead, which then reports why nothing was recorded
    let planned;
    try { planned = nextAttemptId(entryDir, now, baselineApproval?.missing); } catch { planned = `${utcStamp(now)}-001`; }
    const wrote = writeAhead({ specsDir, slug, id, fixSlug, entryDir, planned, guardsFile, baselineApproval });
    if (wrote.problem) return notRecorded(wrote.problem);

    const { attempt, dir: attemptDir } = createAttemptDir(entryDir, now, baselineApproval?.missing);
    for (const warning of warnings) console.error(`guard-record: ${id} warning: ${warning}`);

    // ---- the guarded region: from here, where the attempt dir exists, to the end of the publication. Any error raised inside it,
    // a read or a write, before or after result.json is saved, is caught in the one place below (settleBlocked), which saves this
    // attempt's result.json as blocked with the error's text as its reason and demotes the Status. An attempt is never left as
    // failed or pass without the error that stopped its publication. ----
    const resultFile = path.join(attemptDir, "result.json");
    const history = wrote.history;   // the entry's attempts before this one, read at write-ahead under the lock
    const compared = baselineApproval ? [] : sinceNewBaseline(history);
    // an earlier attempt's result.json that is there but cannot be read is an unreadable input: this attempt is blocked with it
    const historyFault = faultText(wrote.faults);
    const blockedBefore = inputReason ?? historyFault;   // an unreadable input: the checker is not run, the coverage not evaluated
    // coverage once recorded stays required: no Coverage.json on an entry whose history recorded coverage is blocked
    if (coverage.absent && !model.reason && !blockedBefore) {
      const covered = lastCovered(history);
      if (covered) {
        // named: the latest attempt whose coverage is non-null; this attempt records null coverage, so a repeated recording names
        // the same attempt
        coverage.reason = `Coverage.json missing; attempt ${covered.attempt} recorded coverage`;
      } else if (options.check && garbledRecord(history)) {
        // a recheck without a registry over a record that is there but cannot be parsed: whether it recorded coverage is not known
        coverage.reason = `Coverage.json missing; attempt ${garbledRecord(history).attempt} record cannot be read, so whether it recorded coverage is not known`;
      }
    }
    // AC-2: a recheck also compares the covered code at HEAD with the latest credited pass's covered hashes, so a clean registry
    // that disagrees with the last pass (a rollback of Coverage.json and the code) is stale, not rechecked. A repo whose registry
    // was resynced after (a strict descendant of) that pass's HEAD is the operator's new baseline and is not compared (P-10.5).
    if (options.check && !coverage.absent && coverage.state && !coverage.reason && !model.reason && !blockedBefore) {
      const found = passDrift(compared, coverage.state, revision);
      if (found.length) {
        const changed = new Set(found.map((f) => f.item));
        coverage.state = { ...coverage.state, items: coverage.state.items.map((i) => (changed.has(i) ? { ...i, drift: "changed" } : i)) };
        coverage.lines = [...(coverage.lines ?? []), ...found.map((f) => f.line)];
      }
    }
    // null without Coverage.json (also when its absence blocks the attempt)
    const coverageRecord = coverage.absent ? null : {
      ...(coverage.reason ? { reason: coverage.reason } : {}),
      repos: coverage.state?.repos ?? {},
      items: coverage.state?.items ?? [],
      report: coverage.lines ?? [],
      new_writers: coverage.writers ?? [],
    };
    const takeDigests = digestReader({ specsDir, slug, id, snap, copyDir, revision });
    const askReplays = () => askModelAndCode({ specsDir, slug, id, takeDigests });
    let replays = askReplays();
    let mutation = null;
    const property = model.property ?? null;
    const changes = approvable ? changesSince(compared, current) : null;
    const approvalReason = unreadConstants
      ?? (approvable && !baselineApproval ? approvalProblem(changes, current, options.approveProperty) : null);
    const approved = approvable && options.approveProperty !== null && approvalReason === null;
    const boundsApproval = approved && changes.bounds
      ? { token: changes.bounds.token, constants: Object.fromEntries(current.constants), approved_at: today() } : null;
    const readsToken = baselineApproval && reads.problem === null ? baselineApproval.token : changes?.reads?.token;
    const readsApproval = approved && readsToken
      ? { token: readsToken, definitions: reads.definitions, approved_at: today() } : null;
    const approval = approved ? {
      token: currentToken,
      property_sha256: property.sha256,
      rules: property.rules.map((r) => ({ name: r.name, definition_sha256: r.full_definition_sha256 })),
      approved_at: today(),
      words: options.go,
    } : null;
    // any drift finding: the checker is not run, and the attempt is stale unless a missing approval blocks it
    const drifted = !blockedBefore && !model.reason && !coverage.reason && (coverage.lines?.length ?? 0) > 0;
    const date = today();
    let runner = null;
    let parsed = null;
    let consistency = null;
    let replayRecord = null;   // result.json.replay, only with --run-replay on a VIOLATED run whose Coverage.json declares one
    let reviewRecord = null;   // result.json.review, whenever the runner printed VIOLATED
    let configs = null;
    let outcome = "blocked";
    let reason = null;
    let guardsText = null;   // the file's current text, or null when it does not exist
    let guardsFault = false;
    let kiLines = null;   // the known-issues file's current lines; the final publication builds the Status from these
    let inputsRead = false;
    let savedPass = false;   // result.json was saved as a pass: only then can the Status be (or become) `guarded`

    // Every read the final publication needs: the guards file (read once, proved whole, and written back from this very text) and the
    // known-issues file. An error in either is recorded as a blocked attempt with the error as its reason, so the history shows why.
    // It runs once, before result.json is finalized (and so before it is saved).
    const readFault = (why) => {
      reason = reason ? `${why}; ${reason}` : why;
      outcome = "blocked";
    };
    const readInputs = () => {
      inputsRead = true;
      try {
        guardsText = readIfPresent(guardsFile);
        if (guardsText !== null) { locateSection(guardsText, id); validateMarkers(guardsText); }
      } catch (err) {
        guardsFault = true;
        readFault(err instanceof GuardsFileProblem ? err.message : `guards.md cannot be read: ${errText(err)}`);
      }
      try {
        const lines = fs.readFileSync(kiFile, "utf8").split("\n");
        statusOf(lines[findRow(lines, id)]);
        kiLines = lines;
      } catch (err) {
        readFault(err instanceof Refusal ? err.message : `known-issues file cannot be read: ${errText(err)}`);
      }
    };
    const buildResult = () => {
      const { once, ...checker } = parsed ? parsed.identity : emptyIdentity;
      return {
        schema_version: 1,
        entry: id,
        slug,
        attempt,
        date,
        outcome,
        reason: reason ?? (outcome === "failed" ? parsed.outcome_line : ""),
        fix_slug: fixSlug,
        bound_by: boundBy,
        repos: revision.repos,
        model: modelBefore,
        model_digest: sha256(JSON.stringify(modelBefore)),
        configs: configs ?? {},
        coverage: coverageRecord,
        model_and_code: replays.modelAndCode,
        mutation,
        checker,
        property,
        ...(approval ? { property_approval: approval } : {}),
        ...(boundsApproval ? { bounds_approval: boundsApproval } : {}),
        ...(readsApproval ? { reads_approval: readsApproval } : {}),
        ...(baselineApproval ? { baseline_approval: baselineApproval } : {}),
        ...(reads ? { rule_reads: reads } : {}),
        ...(warnings.length ? { switch_warnings: warnings } : {}),
        rule_text: words.rules,
        bounds: words.bounds,
        bounds_without_comments: true,
        negative_controls: parsed?.controls ?? [],
        witness: parsed?.witness ?? null,
        ...(parsed?.scenario ? { scenario: parsed.scenario } : {}),
        ...(replayRecord ? { replay: replayRecord } : {}),
        ...(reviewRecord ? { review: reviewRecord } : {}),
        trace: outcome === "failed" ? parsed.trace || "(the checker printed no trace)" : null,
        runner,
        evidence_runs: parsed?.evidence ?? [],
      };
    };
    const readReplaysAgain = () => {
      const isInReason = replays.problem !== null && (reason ?? "").includes(replays.problem);
      if (!isInReason) replays = askReplays();
      mutation = askMutation({ specsDir, slug, id, modelDir, takeDigests });
    };
    const resultText = () => `${JSON.stringify(buildResult(), null, 2)}\n`;

    // The one place an error of the guarded region lands. result.json is rewritten (temp file and rename; this attempt's own file, no
    // other attempt's) as blocked with the error in its reason, then the display follows from memory alone: the history read at
    // write-ahead plus this attempt. A `guarded` Status is demoted. Where even that fails, the error is printed, and the write-ahead
    // already left a non-pass display. No error is dropped here either: a configs read that fails is added to the reason.
    // Reads the Status the known-issues file holds now. When it is `guarded`, writes the demoted Status. Returns null when the Status is
    // not (or no longer) guarded, else the text of the error that stopped the demotion. A Status that cannot be read counts as possibly
    // guarded only when this attempt's pass was already saved (a `guarded` Status can follow no other write of this recording).
    const demoteGuarded = () => {
      let lines;
      let at;
      let was;
      try {
        lines = fs.readFileSync(kiFile, "utf8").split("\n");
        at = findRow(lines, id);
        was = statusOf(lines[at]);
      } catch (rerr) {
        return savedPass ? `the Status cannot be read: ${errText(rerr)}` : null;
      }
      if (!was.startsWith("guarded ")) return null;
      try {
        lines[at] = withStatus(lines[at], nextStatus(was, [...history, { attempt, date, outcome: "blocked", baseline_approval: baselineApproval }], fixSlug));
        writeAtomic(kiFile, lines.join("\n"));
      } catch (werr) {
        return errText(werr);
      }
      return null;
    };
    const settleBlocked = (err) => {
      if (!inputsRead) readInputs();   // still before result.json is saved
      readReplaysAgain();
      const why = errText(err);
      const was = outcome === "blocked" || outcome === "stale" ? reason : null;
      reason = was ? `${why}; ${was}` : parsed?.outcome_line ? `${why}; the checker's own line was: ${parsed.outcome_line}` : why;
      outcome = "blocked";
      if (configs === null) configs = snapshotConfigs(snap);
      console.error(`guard-record: ${id} blocked: ${reason}`);
      // The invariant: the Status is never `guarded` over a non-pass result. Whatever the error was and wherever it came from, if the
      // known-issues file now reads `guarded`, the demoted Status is written FIRST; result.json is rewritten as blocked only after
      // that. If the demotion cannot be written, result.json stays as it is (a credited pass stays consistent with `guarded`).
      const stuck = demoteGuarded();
      if (stuck) {
        console.error(`guard-record: ${resultFile} not rewritten: the Status cannot be demoted first: ${stuck}; the original error was: ${why}`);
        return 2;
      }
      // The same rule for the section: the pass section is withdrawn (republished as non-pass) BEFORE result.json is rewritten as
      // blocked, so a crash between the two never leaves `Current result: pass` over a blocked latest attempt. If the withdrawal
      // fails after a pass was saved, result.json keeps the credited pass (it stays consistent with the section).
      let withdrawn = true;
      if (kiLines !== null) {
        const attempts = [...history, { ...buildResult(), attempt }];
        try {
          publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts, guardsText, guardsFault, kiLines });
        } catch (perr) {
          withdrawn = false;
          console.error(`guard-record: publication failed: ${errText(perr)}; the Status and section may still show the previous result; rerun to republish`);
          try {
            const lines = [...kiLines];
            const at = findRow(lines, id);
            const was2 = statusOf(lines[at]);
            const next = nextStatus(was2, attempts, fixSlug);
            if (next !== was2) {
              lines[at] = withStatus(lines[at], next);
              writeAtomic(kiFile, lines.join("\n"));
            }
          } catch (derr) {
            console.error(`guard-record: the Status cannot be demoted: ${errText(derr)}`);
          }
        }
      }
      if (!withdrawn && savedPass) {
        console.error(`guard-record: ${resultFile} not rewritten: the pass section cannot be withdrawn first; the original error was: ${why}`);
        return 2;
      }
      try { writeAtomic(resultFile, resultText()); } catch (werr) {
        console.error(`guard-record: ${resultFile} cannot be written: ${errText(werr)}`);
      }
      return 2;   // (with the known-issues file unreadable, the write-ahead's demotion stands)
    };

    let pub;   // what the publication returned; the report below reads it after the guarded region has closed
    try {
      if (!blockedBefore && !model.reason && !coverage.reason && !replays.problem && !drifted && !approvalReason) {
        const evDir = path.resolve(attemptDir, "tlc");
        fs.mkdirSync(evDir);
        // the checker runs on the recorder's copy of the snapshot; its output names the copy, which is replaced by the model-dir
        // argument before the output is saved or parsed, so the saved files read as a run on the live dir (review F-049)
        const r = spawnSync("sh", [RUNNER, pin, copyDir], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, env: { ...process.env, TLC_EVIDENCE_DIR: evDir } });
        if (r.error) throw r.error;
        const stdout = replaceText(r.stdout ?? Buffer.alloc(0), copyDir, modelDir);
        writeNew(path.join(attemptDir, "runner.stdout"), stdout);
        writeNew(path.join(attemptDir, "runner.stderr"), replaceText(r.stderr ?? Buffer.alloc(0), copyDir, modelDir));
        runner = { status: r.status, signal: r.signal };
        writeNew(path.join(attemptDir, "runner.json"), `${JSON.stringify(runner)}\n`);
        parsed = parseRun(stdout, pin);
        // 3. consistency
        const chk = checkRunner({ stdout, status: r.status, signal: r.signal }, pin, evDir, model.names, true);   // strict: inside the guarded region no stat error reads as "missing"
        if (!chk.ok) consistency = chk.reason;
        else if (JSON.stringify(digestDir(modelDir, true)) !== JSON.stringify(modelBefore)) consistency = "the model changed during the check";
        // the counterexample: its review (Review.md of the snapshot) and, when asked, its replay. Neither changes the outcome or reason.
        if (parsed.outcome === "VIOLATED") {
          reviewRecord = validateReview(copyDir, evDir, pin, revision, coverage.replay);
          if (options.runReplay && coverage.replay) replayRecord = replayCounterexample(coverage.replay, revision);
        }
        if (own.copyDir !== null) { fs.rmSync(own.copyDir, { recursive: true, force: true }); own.copyDir = null; }
      }

      // 1b. the coverage's own reason (model content), the replays, the approval of changed rules and bounds, then drift: stale;
      // 4. checker (a holds or VIOLATED result only), 5. the runner's own NOT CHECKED reason
      reason = blockedBefore ?? model.reason ?? coverage.reason ?? unreadConstants ?? replays.problem ?? approvalReason;
      if (!reason && drifted) {
        outcome = "stale";
        reason = `covered code changed: ${coverage.lines.join("; ")}`;
      } else {
        reason = reason ?? revision.reason ?? consistency;
        if (!reason && parsed.outcome !== "NOT CHECKED" && !(parsed.identity.once && parsed.identity.pinned && parsed.identity.mode !== "custom")) reason = "unpinned checker";
        if (!reason && parsed.outcome === "NOT CHECKED") reason = parsed.reason || "NOT CHECKED";
        outcome = reason ? "blocked" : parsed.outcome === "holds" ? "pass" : "failed";
      }

      readInputs();
      configs = snapshotConfigs(snap);   // the snapshot's hashes (null for an entry it could not read), never a later read
      readReplaysAgain();
      if (outcome === "pass" && replays.problem) readFault(replays.problem);
      writeNew(resultFile, resultText());   // a new file in a new attempt dir
      savedPass = outcome === "pass";
      if (outcome === "blocked" || outcome === "stale") console.error(`guard-record: ${id} ${outcome}: ${reason}`);
      if (kiLines === null) return 2;   // the attempt is saved as blocked with the read error; the write-ahead's demotion stands

      // the section, the Status and the fix slug come from every attempt of the entry (the latest one decides), never from this
      // recorder's own attempt, so a recorder that finishes late cannot overwrite a newer attempt's result. Both files are built
      // before either is written. A non-pass Status goes first; a `guarded` Status is the very last write of the recording, after
      // the section, so a crash before it leaves the write-ahead's non-pass Status.
      const faults = [];
      const attempts = readAttempts(entryDir, slug, id, faults);
      // a read error this attempt is not already blocked by is raised; the one it records is published with the unreadable stand-in
      const fault = faultText(faults);
      if (fault !== null && fault !== historyFault) throw new Error(fault);
      const recorded = attempts.at(-1)?.fix_slug;
      const fix = typeof recorded === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(recorded) ? recorded : fixSlug;
      // a faulty guards file publishes nothing (the Status still goes); otherwise the text proved above is the one written into
      pub = publishAttempts({ specsDir, slug, id, fix, attempts, guardsText, guardsFault, kiLines });
    } catch (err) {
      return settleBlocked(err);
    }
    // ---- the guarded region is closed: the publication is done, and a `guarded` Status (if any) was its last write. Nothing below
    // can reach settleBlocked, so a throw from the report (a closed stdout, say) never rewrites the committed result.json, the guards
    // section or the Status. It propagates to runMain, which prints it to stderr and exits nonzero. ----
    seamStep("after-publication");
    console.log(`guard-record: ${id} ${outcome}; Status: ${pub.status}; ${pub.published ? `section in ${guardsFile}` : "no section published"}; attempt ${attemptDir}`);
    seamStep("after-report");
    return outcome === "pass" ? 0 : outcome === "failed" ? 1 : outcome === "stale" ? 4 : 2;
  } finally {
    if (holder !== null) releaseLock(lockFile, holder);
  }
}

function checkConformanceReadable(folder) {
  for (const place of [path.dirname(folder), folder]) {
    if (fs.lstatSync(place, { throwIfNoEntry: false }) === undefined) return;
    fs.readdirSync(place);
  }
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const name = path.relative(folder, file);
    try {
      const text = fs.statSync(file).isFile() ? fs.readFileSync(file, "utf8") : null;
      if (name === "conformance.json") JSON.parse(text);
    } catch (err) {
      const isRenamedResult = err?.code === "ENOENT" && fs.lstatSync(file, { throwIfNoEntry: false }) === undefined;
      if (!isRenamedResult) throw new Error(unreadable(name, err));
    }
  }
}

function askModelAndCode({ specsDir, slug, id, takeDigests }) {
  try {
    const { state, text, openClaim } = modelAndCode({ specsDir, slug, id, digests: takeDigests() });
    if (state === "disagrees") return { modelAndCode: { state, text }, problem: `the model ${text}` };
    if (openClaim !== undefined) return { modelAndCode: { state, text }, problem: text };
    checkConformanceReadable(conformanceFolder(specsDir, slug, id));
    return { modelAndCode: { state, text }, problem: null };
  } catch (err) {
    const problem = `the replays of the model cannot be read: ${errText(err)}`;
    return { modelAndCode: { state: "not compared", text: `${NOT_COMPARED}: ${problem}` }, problem };
  }
}

function askMutation({ specsDir, slug, id, modelDir, takeDigests }) {
  try {
    const digests = { ...takeDigests(), model: digestOfModel(walkModel(modelDir)) };
    const { state, text } = mutationState({ specsDir, slug, id, modelDir, digests });
    return { state, text };
  } catch (err) {
    return { state: "not run", text: `not run: what the result was made from cannot be read: ${errText(err)}` };
  }
}

const digestOfModel = ({ entries, special }) => (special.length ? null : modelDigest(entries));

function digestReader({ specsDir, slug, id, snap, copyDir, revision }) {
  const aliases = Object.keys(readCoverage(copyDir).coverage?.repos ?? {});
  const { path: repo, head: commit } = revision.repos.find((r) => (r.alias ?? "repo") === aliases[0]) ?? {};
  const model = digestOfModel(snap);
  let code = null;
  return () => {
    const digests = digestsOf({ model, modelDir: copyDir, folder: conformanceFolder(specsDir, slug, id), repo, commit });
    code ??= digests.code;
    return { ...digests, code };
  };
}

// the reason for attempt records that are there but cannot be read (readAttempts' faults), or null when there are none; it carries
// each error's own words, as the guarded region's handler always has, and both places that build it read the same paths
const faultText = (faults) => (faults?.length ? `attempt record cannot be read: ${faults.map((f) => `${f.attempt}: ${errText(f.err)}`).join("; ")}` : null);

// the latest attempt whose result.json is there but holds no readable record (not JSON, no outcome), or null
const garbledRecord = (attempts) => attempts.filter((a) => a.unreadable && !a.missing).at(-1) ?? null;

// the token that approves a property: Property.md and each rule by the sha256 of Rules.tla
const propertyToken = (property) => approvalToken(property.sha256, property.rules.map((r) => [r.name, r.full_definition_sha256]));

// a decided attempt: a pass or a failure from a pinned checker that is not in custom mode; a credited pass is one that passed
export const decided = (a) => ["pass", "failed"].includes(a.outcome) && !a.unreadable && obj(a.checker).pinned === true && obj(a.checker).mode !== "custom";
const credited = (a) => a.outcome === "pass" && decided(a);
export const recordedRules = (a) => list(obj(a.property).rules).map(obj);

// the baseline of the rules, the description and the bounds: the latest decided attempt of a history that recorded them, or null
const latestDecided = (history, recorded) => history.filter((a) => decided(a) && recorded(a)).at(-1) ?? null;

const isNewBaseline = (a) => decided(a) && Boolean(a.baseline_approval);
const dateOf = (a) => validDate(a.date) ?? attemptDate(a.attempt);

// the part of a history that counts: from the latest decided attempt that an approved new baseline made, else all of it
function sinceNewBaseline(attempts) {
  const at = attempts.findLastIndex(isNewBaseline);
  return at < 0 ? attempts : attempts.slice(at);
}

// the attempt ids that the entry's section names as a decided result, or, while its result is not decided, as missing
function namedInSection(text, id) {
  const at = locateSection(text, id);
  if (!at) return [];
  const lines = text.slice(at.from, at.to).split(/\r?\n/);
  const first = (prefix) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length);
  const historyAt = lines.lastIndexOf("- History:");
  const history = historyAt < 0 ? [] : lines.slice(historyAt + 1).flatMap((l) => /^  - (\S+) (?:pass|failed)\b/.exec(l)?.[1] ?? []);
  if (["pass", "failed"].includes(first("- Current result: "))) return [...history, first("- Evidence: ")?.split("/").at(-1)];
  const stillMissing = lines.flatMap((l) => NEW_BASELINE.exec(l)?.[1].split(", ") ?? []);
  return [...history, ...stillMissing];
}

// the decided result that a Status stands for: { outcome, date }, each null when the Status does not say, or null when it shows none
function resultShownBy(status) {
  if (!["guarded", "guard failed", "guard blocked", "guard stale"].some((start) => status.startsWith(start))) return null;
  const pass = passDateIn(status) ?? /\(last pass ([^)]*)\)$/.exec(status)?.[1];
  if (pass !== undefined) return { outcome: "pass", date: validDate(pass) };
  const failure = FAILURE_STATUS.exec(status)?.[1] ?? /\(last failure ([^\s:]+): [^)]*\)$/.exec(status)?.[1];
  if (failure !== undefined) return { outcome: "failed", date: validDate(failure) };
  return { outcome: null, date: null };
}

// What is shown of an entry's history and is not there: null when nothing is missing, else the missing attempt ids, none when
// only the Status tells. An attempt record that cannot be read may be what the Status stands for.
function missingHistory({ named, earlier: attempts, earlierFaults: faults, status }) {
  if (named === null || attempts === null) return null;   // the write-ahead reads both again and reports what cannot be read
  const since = sinceNewBaseline(attempts);
  const baseline = since.length && isNewBaseline(since[0]) ? since[0] : null;
  const carried = since.filter((a) => !decided(a)).flatMap((a) => list(obj(a.baseline_approval).missing));
  const accepted = new Set([...list(obj(baseline?.baseline_approval).missing), ...attempts.filter((a) => !a.missing).map((a) => a.attempt)]);
  const isBeforeBaseline = (name) => baseline !== null && orderAttempts([name, baseline.attempt])[0] === name;
  const ids = orderAttempts([...new Set([...named, ...carried])]).filter((name) => !accepted.has(name) && !isBeforeBaseline(name));
  const asked = resultShownBy(status);
  const isAsked = asked !== null && !faults.length && !(baseline && asked.date !== null && asked.date < dateOf(baseline));
  const standsFor = (a) => decided(a) && (asked.outcome === null || a.outcome === asked.outcome) && (asked.date === null || dateOf(a) >= asked.date);
  return ids.length || (isAsked && !since.some(standsFor)) ? ids : null;
}

// the token that approves a new baseline: all that becomes the baseline, each pair named by its kind
function baselineToken({ propertyToken, reads, constants, model }, missing) {
  const isReadByDefinition = reads.problem === null;
  const files = [...modulesOf(model)].filter(([name]) => name !== "Rules.tla" && (!isReadByDefinition || name.includes("/")));
  return approvalToken(propertyToken, [
    ...missing.map((name) => [`missing ${name}`, ""]),
    ...Object.entries(isReadByDefinition ? reads.definitions : {}).map(([name, d]) => [`definition ${name}`, d.sha256]),
    ...files.map(([name, sha]) => [`file ${name}`, sha]),
    ...[...constants].map(([name, value]) => [`constant ${name}`, value]),
  ]);
}

const approveFlags = (token) => `--approve-property ${token} --go "<the operator's words>"`;

// What differs between the current property and the history's latest decided attempt, as words for the reason: the description, then
// the name of each rule that came, went or has another definition_sha256, or the text of Rules.tla when no rule is named; null when
// nothing differs or nothing was decided.
function propertyChange(history, { property, rulesSha }) {
  const base = latestDecided(history, (a) => recordedRules(a).length > 0);
  if (!base) return null;
  const was = new Map(recordedRules(base).map((r) => [r.name, r.definition_sha256]));
  const now = new Map(property.rules.map((r) => [r.name, r.definition_sha256]));
  const sameRulesFile = list(base.model).map(obj).find((e) => e.path === "Rules.tla")?.sha256 === rulesSha;
  const changed = [...new Set([...was.keys(), ...now.keys()])]
    .filter((name) => !was.has(name) || !now.has(name) || (!sameRulesFile && was.get(name) !== now.get(name)));
  const words = [
    ...(obj(base.property).sha256 === property.sha256 ? [] : ["the description"]),
    ...changed.map(inline),
    ...(sameRulesFile || changed.length ? [] : ["the text of Rules.tla"]),
  ];
  return words.length ? words.join(", ") : null;
}

const OLDER_VERSIONS = 500;

// What an attempt's rules read, worked out from its own `.tla` files; null when one of them is not found.
function readsOfAttempt(attempt, current) {
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-reads-"));
    try {
      const now = modulesOf(current.model);
      for (const [name, sha] of modulesOf(attempt.model)) {
        const bytes = now.get(name) === sha ? current.bytes.get(name) : fileInGit(current.modelDir, name, sha, OLDER_VERSIONS);
        if (!bytes) return null;
        if (name.includes("/")) fs.mkdirSync(path.join(dir, path.dirname(name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), bytes);
      }
      return ruleReads(dir, recordedRules(attempt).map((r) => r.name));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (err) {
    return { error: `the model files of attempt ${attempt.attempt} cannot be read: ${errText(err)}` };
  }
}

// What the current model changes in the definitions that its rules read, against the history's latest decided attempt:
// { names, pairs }, the words for the reason and [name or file, sha256] of each change for the token (a definition that moved adds
// its new file); null without a change; { error } when the older attempt's files cannot be worked with.
function readsChange(history, current) {
  const base = latestDecided(history, (a) => recordedRules(a).length > 0);
  if (!base) return null;
  const files = changedModules(base.model, current.model);
  if (!files.length) return null;
  const now = modulesOf(current.model);
  const pairs = files.map((name) => [name, now.get(name)]);
  const byFile = { names: files.map((name) => `the model file ${inline(name)}`), pairs };
  const recorded = obj(base.rule_reads);
  if (current.reads.problem !== null || typeof recorded.problem === "string") return byFile;
  const older = recorded.definitions ? { definitions: obj(recorded.definitions), problem: null } : readsOfAttempt(base, current);
  if (older === null) {
    return { names: [`the model files of attempt ${base.attempt} were not found; changed since: ${files.map(inline).join(", ")}`], pairs };
  }
  if (older.error) return { error: older.error };
  if (older.problem !== null) return byFile;
  const changed = changedDefinitions(older.definitions, current.reads.definitions);
  const below = files.filter((name) => name.includes("/"));
  if (!changed.length && !below.length) return null;
  return {
    names: [...changed.map((d) => `${d.name} in ${inline(d.file)}`), ...below.map((name) => `the model file ${inline(name)}`)],
    pairs: [
      ...changed.flatMap((d) => {
        const moved = Object.hasOwn(older.definitions, d.name) && older.definitions[d.name]?.file !== d.file;
        return [[d.name, d.sha256], ...(moved ? [[d.file, now.get(d.file)]] : [])];
      }),
      ...below.map((name) => [name, now.get(name)]),
    ],
  };
}

// what the current model changes against the history's baseline: { property, reads, bounds }, each null when it did not change, or
// { error } when that cannot be told
function changesSince(history, current) {
  const reads = readsChange(history, current);
  if (reads?.error) return { error: reads.error };
  const token = reads ? approvalToken(current.propertyToken, reads.pairs) : current.propertyToken;
  return {
    property: propertyChange(history, current),
    reads: reads && { ...reads, token },
    bounds: boundsChange(history, { ...current, propertyToken: token }),
  };
}

// Why the given token (null: none) does not let the checker run, or null when it may: a change needs its token, and a token that is
// given has to be the needed one, also when nothing changed.
function approvalProblem({ error, property, reads, bounds }, current, given) {
  if (error) return error;
  const needed = bounds?.token ?? reads?.token ?? current.propertyToken;
  if (given === needed) return null;
  if (!property && !reads && !bounds) {
    return given === null ? null : `nothing changed; the token of the current property is ${needed} (approve with ${approveFlags(needed)})`;
  }
  const changed = [property, ...(reads?.names ?? [])].filter(Boolean).join(", ");
  const reasons = [
    ...(changed ? [`property changed; not approved: ${changed}`] : []),
    ...(bounds ? [`bounds changed; not approved: ${bounds.summary}`] : []),
  ];
  return `${reasons.join("; ")} (approve with ${approveFlags(needed)})`;
}

// The bytes of a model file that have this sha256, among the versions git has of it: the index and the commits that touch it,
// at most the `newest` of them. null when none has it or git fails.
function fileInGit(modelDir, name, sha, newest) {
  const run = (args, input) => {
    const r = spawnSync("git", args, { cwd: modelDir, input, maxBuffer: 256 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  };
  const limit = newest ? [`--max-count=${newest}`] : [];
  const commits = run(["rev-list", "--all", "--full-history", ...limit, "--", name]);
  if (commits === null) return null;
  const versions = ["", ...commits.toString("utf8").split("\n").filter(Boolean)].map((commit) => `${commit}:./${name}\n`);
  const out = run(["cat-file", "--batch"], versions.join(""));
  if (out === null) return null;
  // each version is `<object> <type> <size>`, a newline, its bytes and a newline; one that is not there is a single `... missing` line
  for (let at = 0; at < out.length;) {
    const headEnd = out.indexOf("\n", at);
    if (headEnd < 0) return null;
    const head = out.toString("utf8", at, headEnd);
    at = headEnd + 1;
    if (head.endsWith(" missing")) continue;
    const size = /^[0-9a-f]+ [a-z]+ (\d+)$/.exec(head)?.[1];
    if (size === undefined) return null;
    const bytes = out.subarray(at, at + Number(size));
    if (sha256(bytes) === sha) return bytes;
    at += Number(size) + 1;
  }
  return null;
}

// The constants an attempt was made with, as readConstants gives them, or null when its Normal.cfg is not found. The bounds of an
// attempt without bounds_without_comments were written by a reader that got some comments wrong, so its Normal.cfg is read instead.
function constantsOfAttempt(attempt, current) {
  if (attempt.bounds_without_comments === true) return readConstants(directivesOf(attempt.bounds.map(String)));
  const sha = obj(attempt.configs)["Normal.cfg"];
  if (typeof sha !== "string") return null;
  if (sha === current.normalSha) return { constants: current.constants };
  const bytes = fileInGit(current.modelDir, "Normal.cfg", sha);
  return bytes === null ? null : readConstants(cfgDirectives(bytes.toString("utf8")));
}

// How the current constants differ from those of the history's latest decided attempt: { token, summary }, the token that approves
// them with the current property and each difference as `<Name> <old> -> <new>`; null when they are the same or nothing was
// decided. When that attempt's constants are not known, the summary says so and gives the current ones.
function boundsChange(history, current) {
  const base = latestDecided(history, (a) => Array.isArray(a.bounds));
  if (!base) return null;
  const { constants } = current;
  const token = approvalToken(current.propertyToken, [...constants]);
  const read = constantsOfAttempt(base, current);
  const was = read?.constants;
  if (!was) {
    const now = [...constants].map(([name, value]) => `${name} = ${value}`).sort().join(", ") || "(none)";
    const why = read ? `the constants of attempt ${base.attempt} cannot be read` : `the Normal.cfg of attempt ${base.attempt} was not found`;
    return { token, summary: `${why}; the constants are now ${now}` };
  }
  const names = [...new Set([...was.keys(), ...constants.keys()])].filter((n) => was.get(n) !== constants.get(n)).sort();
  if (!names.length) return null;
  const shownIn = (map, name) => map.get(name) ?? "(absent)";
  return {
    token,
    summary: names.map((n) => `${n} ${shownIn(was, n)} -> ${shownIn(constants, n)}`).join(", "),
  };
}

// The covered items whose content at HEAD differs from the latest credited pass's recorded head_sha256 (AC-2, F-005):
// [{ item, line }] in item order, [] without a credited pass that recorded coverage. Each range is matched with the same range of
// the pass by what both record (pairRanges), never by position or sibling count; a range that cannot be told apart from a changed
// one is reported; one the pass did not record, or did not hash, is not compared, and one already drifting is reported by
// the drift report. A repo
// whose Coverage.json synced revision is a strict descendant of the pass's recorded HEAD was resynced since that pass, so the
// registry is the newer baseline and its items are not compared; a pass HEAD that cannot be resolved is compared (never exempt).
function passDrift(history, state, revision) {
  const pass = history.filter(credited).at(-1);
  const recorded = pass ? obj(pass.coverage) : null;
  if (!recorded || !Array.isArray(recorded.items)) return [];
  const paths = new Map(list(revision?.repos).map((r) => [r.alias ?? "repo", r.path]));
  const exempt = new Map();
  const resynced = (alias) => {
    if (!exempt.has(alias)) {
      const passHead = obj(obj(recorded.repos)[alias]).head;
      const synced = obj(obj(state.repos)[alias]).synced;
      const cwd = paths.get(alias);
      // a strict descendant only: a registry synced at the pass's own HEAD was not resynced since that pass (a rollback at the
      // same commit is compared)
      const syncedSha = typeof synced === "string" && cwd ? git(cwd, ["rev-parse", "--verify", "--quiet", `${synced}^{commit}`]) : null;
      const resolved = syncedSha && syncedSha.status === 0 ? String(syncedSha.stdout).trim() : null;
      exempt.set(alias, typeof passHead === "string" && /^[0-9a-f]{40}$/i.test(passHead) && !!resolved
        && resolved.toLowerCase() !== passHead.toLowerCase()
        && git(cwd, ["merge-base", "--is-ancestor", passHead, resolved]).status === 0);
    }
    return exempt.get(alias);
  };
  const out = [];
  const clean = list(state.items).filter((i) => (i.drift === null || i.drift === undefined) && typeof i.head_sha256 === "string");
  for (const [item, was] of pairRanges(clean, list(recorded.items).map(obj))) {
    if (was && was.head_sha256 === item.head_sha256) continue;
    if (resynced(item.repo)) continue;
    const where = `${item.head_path ?? item.path}${item.head_line ? `:${item.head_line}` : ""}`;
    out.push({ item, line: `changed ${item.symbol} ${where} (differs from the last credited pass ${pass.attempt})` });
  }
  return out;
}

// the latest attempt of a history that recorded coverage (a non-null result.json.coverage), or null
const lastCovered = (attempts) => attempts.filter((a) => a.coverage !== null && a.coverage !== undefined).at(-1) ?? null;

// The coverage of a recording, read-only and before the lock: { absent: true } without Coverage.json; { reason } when Coverage.json,
// its state or its drift report cannot be had (the attempt is blocked with it); else { state, lines, writers } from driftReport.
// The aliases map to the run's repos (the alias-null repo is `repo`) at the HEAD the revision check read. A model that is blocked
// on its own content is not evaluated, but a Coverage.json in it is still recorded as declared.
// It reads the recorder's copy of the model (`copyDir`), never the live dir. A Coverage.json (or Review.md) that is a symlink in the
// snapshot is not read at all: { absent: true, linked: true }, the model's own reason blocks the attempt. A Coverage.json the
// snapshot could not read is the read error, as the read itself would give.
function coverageOf(copyDir, model, revision, inputReason = null, snap = null) {
  if (model.linked) return { absent: true, linked: true };
  // a Coverage.json the snapshot could not read; a directory of that name is in the copy and reads as EISDIR, as it does live
  const unread = snap?.entry("Coverage.json")?.unreadable;
  if (unread && !snap?.dirs?.includes("Coverage.json")) return { reason: `Coverage.json cannot be read: ${unread}` };
  // a fifo or socket named Coverage.json is not copied (the live read would block on it or fail): the attempt is blocked, not refused
  if (snap?.special?.includes("Coverage.json")) return { reason: "Coverage.json cannot be read: not a regular file" };
  const read = readCoverage(copyDir);
  if (read.absent) return { absent: true };
  if (read.reason) return { reason: read.reason };
  if (inputReason) return { reason: inputReason };   // the build is not known: the coverage is not evaluated
  if (model.reason) return { reason: "the model is blocked" };
  const repoPaths = Object.create(null);
  const head = Object.create(null);
  for (const r of revision.repos) {
    const alias = r.alias ?? "repo";
    if (r.path) repoPaths[alias] = r.path;
    if (r.head) head[alias] = r.head;
  }
  let report;
  try { report = driftReport(read.coverage, repoPaths, { head }); } catch (err) { return { reason: `Coverage.json cannot be evaluated: ${errText(err)}` }; }
  if (report.reason) return { reason: report.reason };
  return { state: report.state, lines: report.lines, writers: report.writers, replay: read.coverage.replay ?? null };
}

// The write-ahead (step 2 of one recording), under the lock, before any attempt dir exists. The Status first: it is derived from the
// entry's history plus a pending blocked attempt, so a `guarded` Status is demoted before anything else can fail (and a stale
// `guarded` left by an older recorder is repaired). Then the guards file is read and proved whole, and the entry is published as if
// its latest attempt were a blocked attempt naming the planned attempt id. Returns {problem}: the reason nothing was recorded, or
// null. The Status write may already have happened; a demoted Status over an earlier pass is allowed.
function writeAhead({ specsDir, slug, id, fixSlug, entryDir, planned, guardsFile, baselineApproval }) {
  const kiFile = path.join(specsDir, `${slug}.known-issues.md`);
  let history;
  let pending;
  let historyReason = null;
  const faults = [];   // attempt records that are there but cannot be read: the attempt is blocked with them (main)
  let layoutError = null;
  try {
    // an entry dir that cannot be listed: the Status is still demoted (from the pending attempt alone), then nothing is recorded.
    // A path component that is a file (ENOTDIR: the evidence layout is broken, not an input) is an internal error, raised after
    // the demotion.
    try { history = readAttempts(entryDir, slug, id, faults); } catch (err) {
      history = [];
      if (err?.code === "ENOTDIR") layoutError = err;
      else historyReason = unreadable(path.relative(specsDir, entryDir), err);
    }
    pending = {
      entry: id,
      slug,
      attempt: planned,
      date: today(),
      outcome: "blocked",
      reason: `recheck ${planned} in progress since ${new Date().toISOString()}; if this stays, the recorder was interrupted`,
      fix_slug: fixSlug,
      ...(baselineApproval ? { baseline_approval: baselineApproval } : {}),
    };
    const lines = fs.readFileSync(kiFile, "utf8").split("\n");
    const at = findRow(lines, id);
    const was = statusOf(lines[at]);
    const next = nextStatus(was, [...history, pending], fixSlug);
    if (next !== was) {
      lines[at] = withStatus(lines[at], next);
      writeAtomic(kiFile, lines.join("\n"));
    }
  } catch (err) {
    return { problem: `${path.basename(kiFile)} cannot be updated: ${errText(err)}` };
  }
  if (layoutError) throw layoutError;
  if (historyReason) return { problem: historyReason };
  let guardsText = null;
  try {
    guardsText = readIfPresent(guardsFile);   // only ENOENT reads as absent; any other error is a reason nothing is recorded
    if (guardsText !== null) { locateSection(guardsText, id); validateMarkers(guardsText); }
  } catch (err) {
    return { problem: err instanceof GuardsFileProblem ? err.message : `guards.md cannot be read: ${errText(err)}` };
  }
  let kiLines;
  try {
    kiLines = fs.readFileSync(kiFile, "utf8").split("\n");   // fresh, after the Status write above
  } catch (err) {
    return { problem: `${path.basename(kiFile)} cannot be updated: ${errText(err)}` };
  }
  try {
    publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts: [...history, pending], guardsText, guardsFault: false, kiLines });
  } catch (err) {
    return { problem: errText(err) };
  }
  return { problem: null, history, faults };
}

// Builds the section and the Status from the entry's attempts (oldest first), then writes them. Both are built before either is
// written. A non-pass Status goes first; a `guarded` Status goes last (after the section), so it is the final write of a credited pass. It reads no file
// itself: kiLines is the known-issues file's lines and guardsText the guards file's text (null when it does not exist), both as the
// caller read and proved them before anything was finalized. A caller whose known-issues read failed has no lines to pass: that
// attempt was already saved as blocked with the error, and the write-ahead's demotion stands. It updates kiLines in place after the Status write, so
// the caller's settleBlocked demotes from what the file holds now.
// Returns {status, published}; published is false when guardsFault forbids writing the guards file.
function publishAttempts({ specsDir, slug, id, fix, attempts, guardsText, guardsFault, kiLines }) {
  const kiFile = path.join(specsDir, `${slug}.known-issues.md`);
  const guardsFile = path.join(specsDir, `${slug}.guards.md`);
  if (kiLines == null) throw new Error(`${path.basename(kiFile)} was not read before publishing`);
  const nowLines = [...kiLines];
  const nowRow = findRow(nowLines, id);
  const was = statusOf(nowLines[nowRow]);
  const next = nextStatus(was, attempts, fix);
  const section = renderSection(id, attempts, fix);
  const published = guardsFault ? null : putSection(guardsText, slug, id, section);
  // A `guarded` Status is the very last write of a recording: the section (this attempt's pass) goes first, so a crash or an error at any
  // earlier point leaves the write-ahead's non-pass Status. Any other Status goes first, as it is a demotion or a non-pass the
  // section may not yet show, and a failure between the two writes leaves a non-pass either way.
  const guardedLast = next.startsWith("guarded ");
  const writeStatus = () => {
    if (next === was) return;
    nowLines[nowRow] = withStatus(nowLines[nowRow], next);
    writeAtomic(kiFile, nowLines.join("\n"));
    // the caller holds what the file holds now; a `guarded` Status is the last statement that may fail, so it syncs nothing after it
    if (!guardedLast) kiLines.splice(0, kiLines.length, ...nowLines);
  };
  if (!guardedLast) writeStatus();
  if (published !== null) writeAtomic(guardsFile, published);
  if (guardedLast) {
    writeStatus();
    seamStep("after-guarded-write");   // nothing that can throw runs after this point, except process exit
  }
  return { status: next, published: published !== null };
}

/**
 * Takes a guard's pass back, for a replay that disagreed: publishes the entry, under the publication lock and in the write-ahead's
 * order, as if its latest attempt had been blocked with `reason` today. No attempt is recorded. An entry with no attempt and a
 * Status that says neither `guarded` nor `guard failed` is left alone. Returns `{problem}`: null, or why the entry may still show its old result. Without the lock
 * nothing is written.
 */
export function withdrawPass({ specsDir, slug, id, reason }) {
  const lockFile = path.join(specsDir, `${slug}.guards.lock`);
  let holder = null;
  try {
    holder = acquireLock(lockFile);
    return { problem: publishWithdrawal({ specsDir, slug, id, reason }) };
  } catch (err) {
    return { problem: errText(err) };
  } finally {
    if (holder !== null) releaseLock(lockFile, holder);
  }
}

function publishWithdrawal({ specsDir, slug, id, reason }) {
  const entryDir = path.join(specsDir, `${slug}.guards.evidence`, id);
  const now = new Date();
  let problem = null;
  let history = [];
  let attempt = `${utcStamp(now)}-001`;
  let guardsText = null;
  try {
    history = readAttempts(entryDir, slug, id);
    attempt = nextAttemptId(entryDir, now);
  } catch (err) {
    problem = unreadable(path.relative(specsDir, entryDir), err);
  }
  try {
    guardsText = readIfPresent(path.join(specsDir, `${slug}.guards.md`));
    if (guardsText !== null) { locateSection(guardsText, id); validateMarkers(guardsText); }
  } catch (err) {
    problem ??= err instanceof GuardsFileProblem ? err.message : `guards.md cannot be read: ${errText(err)}`;
  }
  const kiLines = fs.readFileSync(path.join(specsDir, `${slug}.known-issues.md`), "utf8").split("\n");
  const status = statusOf(kiLines[findRow(kiLines, id)]);
  if (passDateIn(status) === undefined && !FAILURE_STATUS.test(status) && !history.length) return problem;

  const latest = history.at(-1);
  const recorded = latest?.fix_slug;
  const fix = typeof recorded === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(recorded) ? recorded : `${slug}-${id.toLowerCase()}`;
  const replays = askModelAndCode({ specsDir, slug, id, takeDigests: () => null });
  const withdrawn = {
    ...(latest === undefined || latest.unreadable ? { attempt } : latest),
    entry: id,
    slug,
    date: today(),
    outcome: "blocked",
    withdrawn: true,
    reason,
    fix_slug: fix,
    model_and_code: replays.problem ? replays.modelAndCode : null,
    mutation: null,
  };
  publishAttempts({ specsDir, slug, id, fix, attempts: [...history, withdrawn], guardsText, guardsFault: problem !== null, kiLines });
  return problem;
}

// The publication seam: writes the entry's section and Status from an already-decided pass or failed result, as a one-attempt
// history. It decides nothing and credits nothing; it takes no lock and reads no history (main does both before it publishes).
export function publishResult({ specsDir, slug, id, fixSlug, result, words }) {
  if (result.outcome !== "pass" && result.outcome !== "failed") refuse(`nothing to publish for outcome ${result.outcome}`);
  try {
    const guardsFile = path.join(specsDir, `${slug}.guards.md`);
    const guardsText = readIfPresent(guardsFile);   // only ENOENT reads as absent; any other error is a reason nothing is recorded
    const attempt = { ...result, entry: id, slug, attempt: result.attempt ?? "seam", rule_text: result.rule_text ?? words.rules, bounds: result.bounds ?? words.bounds };
    const kiLines = fs.readFileSync(path.join(specsDir, `${slug}.known-issues.md`), "utf8").split("\n");
    return publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts: [attempt], guardsText, guardsFault: false, kiLines }).status;
  } catch (err) {
    if (err instanceof Refusal) throw err;
    err.message += "; the Status and section may still show the previous result; rerun to republish";
    throw err;
  }
}

function runMain() {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (err instanceof Refusal) {
      console.error(`guard-record: refused: ${err.message}`);
      process.exitCode = 3;
    } else {
      console.error(`guard-record: internal error: ${err?.message ?? err}`);
      process.exitCode = 2;
    }
  }
}

const direct = (() => {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  if (path.resolve(process.argv[1]) === self) return true;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(self); } catch { return false; }
})();
if (direct) runMain();
