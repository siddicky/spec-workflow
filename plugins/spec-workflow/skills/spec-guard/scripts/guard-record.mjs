#!/usr/bin/env node
// guard-record.mjs: the guard stage's recording step. It checks that the build closed `complete`, runs the checker runner
// (tlc-check.sh, beside this script) on one entry's model directory, and records the result in two places:
//   <specs>/<slug>.guards.md            the entry's section: entry id, the rule, the bounds, result, date (+ the trace)
//   <specs>/<slug>.known-issues.md      the entry's Status cell, and nothing else in the file
//
// Usage:
//   node guard-record.mjs <specs-dir> <slug> <KI-n> <model-dir> <tracker-file> [<fix-slug>]
//     <fix-slug> defaults to <slug>-ki-<n>. The checker runs with pin id P-<n>.1 on <model-dir> as given.
//
// Result of the runner's one outcome line:
//   holds        section result `pass`; Status `guarded <date>`                                   exit 0
//   VIOLATED     section result `failed` with the counterexample trace; Status
//                `guard failed <date>: <fix-slug>`                                                 exit 1
//   NOT CHECKED  nothing is written; the runner's reason goes to stderr                            exit 2
// Refused with nothing written (exit 3): a usage error, a tracker file that does not show the slug's build closed with outcome
// `complete`, a missing known-issues file or entry, a missing model directory.
// Only the chosen entry's row and section change. Re-running replaces that entry's section and leaves the others as they were.
// Environment (the runner's): TLC_CMD, TLA2TOOLS_JAR, TLC_FORCE_CONTAINER, TLC_IMAGE, TMPDIR.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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
  fs.renameSync(tmp, file);
}

// The build: the last run in the tracker file for this slug must be closed with outcome `complete`.
function checkBuild(trackerFile, slug) {
  let raw;
  try { raw = fs.readFileSync(trackerFile, "utf8"); } catch { refuse(`cannot read the tracker file ${trackerFile}`); }
  let doc;
  try { doc = JSON.parse(raw); } catch { refuse(`the tracker file ${trackerFile} is not JSON`); }
  const runs = Array.isArray(doc) ? doc : Array.isArray(doc?.runs) ? doc.runs : [doc];
  const mine = runs.filter((r) => r && typeof r === "object" && r.slug === slug);
  if (!mine.length) refuse(`the tracker file ${trackerFile} has no build of ${slug}`);
  const run = mine[mine.length - 1];
  if (run.status !== "closed" || run.outcome !== "complete") {
    refuse(`the build of ${slug} is ${run.status === "closed" ? `closed with outcome ${run.outcome}` : run.status ?? "not closed"}, not closed complete`);
  }
}

// the known-issues row of the entry: the line index, or a refusal
function findRow(lines, id) {
  const idx = lines.findIndex((l) => {
    const cells = l.split("|");
    return cells.length >= 3 && cells[0].trim() === "" && cells[1].trim() === id;
  });
  if (idx < 0) refuse(`${id} is not in the known-issues file`);
  return idx;
}

// the line with its last cell (before the closing pipe) replaced
function withStatus(line, status) {
  const m = /^(.*\|)([^|]*)\|(\s*)$/.exec(line);
  if (!m) refuse(`the ${line.split("|")[1]?.trim()} row has no Status cell`);
  return `${m[1]} ${status} |${m[3]}`;
}

// ---- the model's own words: the rule and the bounds ----
const KEYWORDS = new Set("INIT NEXT SPECIFICATION INVARIANT INVARIANTS PROPERTY PROPERTIES CONSTANT CONSTANTS CONSTRAINT CONSTRAINTS ACTION_CONSTRAINT ACTION_CONSTRAINTS SYMMETRY VIEW ALIAS POSTCONDITION CHECK_DEADLOCK TERMINAL".split(" "));

// the line without its comments, read the way the checker runner (tlc-check.sh cfg_tool) reads it:
// a block comment opens at "(*" and runs, across lines, to the first "*)" (no nesting: the first "*)" closes it);
// "\*" outside a block comment drops the rest of the line. state.inCom carries an open block comment to the next line.
function stripComments(line, state) {
  let out = "";
  while (line.length > 0) {
    if (state.inCom) {
      const p = line.indexOf("*)");
      if (p < 0) return out;
      line = line.slice(p + 2);
      state.inCom = false;
      continue;
    }
    const p1 = line.indexOf("(*");
    const p2 = line.indexOf("\\*");
    if (p2 >= 0 && (p1 < 0 || p2 < p1)) return out + line.slice(0, p2);
    if (p1 >= 0) {
      out += `${line.slice(0, p1)} `;
      line = line.slice(p1 + 2);
      state.inCom = true;
      continue;
    }
    return out + line;
  }
  return out;
}

// Normal.cfg split into directives: [{ kw, lines: [raw lines], names: [tokens after the keyword] }]
function cfgDirectives(text) {
  const out = [];
  const state = { inCom: false };
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const toks = stripComments(raw, state).split(/[ \t\r]+/).filter(Boolean);
    if (!toks.length) continue;
    if (KEYWORDS.has(toks[0])) { cur = { kw: toks[0], lines: [], names: toks.slice(1) }; out.push(cur); }
    else if (cur) cur.names.push(...toks);
    if (cur) cur.lines.push(raw.trim());
  }
  return out;
}

function modelWords(modelDir) {
  const cfg = fs.readFileSync(path.join(modelDir, "Normal.cfg"), "utf8");
  const dirs = cfgDirectives(cfg);
  const names = dirs.filter((d) => d.kw === "INVARIANT" || d.kw === "INVARIANTS").flatMap((d) => d.names);
  // the bounds: every directive of Normal.cfg that is not a rule and not the spec wiring
  const bounds = dirs.filter((d) => /^CONSTANTS?$|^CONSTRAINTS?$|^ACTION_CONSTRAINTS?$/.test(d.kw)).flatMap((d) => d.lines);
  const tla = fs.readFileSync(path.join(modelDir, "Rules.tla"), "utf8").split(/\r?\n/);
  const rules = names.map((name) => {
    const at = tla.findIndex((l) => new RegExp(`^${name.replace(/[^\w]/g, "\\$&")}\\s*==`).test(l));
    if (at < 0) return name;
    const body = [tla[at]];
    for (let i = at + 1; i < tla.length && /^\s+\S/.test(tla[i]); i++) body.push(tla[i]);
    return `${name}: ${body.map((l) => l.trim()).join(" ")}`;
  });
  return { rules, bounds };
}

// ---- the guards file ----
const header = (slug) =>
  `# Guards: ${slug}\nRules checked after the build closed complete, one section per known issue. Written by the guard stage; each re-run replaces its own section.\n\n`;

function fence(text) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((s) => s.length));
  const f = "`".repeat(longest + 1);
  return `${f}\n${text}\n${f}`;
}

function sectionText(id, { rules, bounds, result, date, trace }) {
  const out = [`## ${id}`, `- Entry: ${id}`, `- Rule: ${rules.join("; ") || "(none named)"}`, "- Bounds:"];
  out.push(...(bounds.length ? bounds.map((b) => `  - \`${b}\``) : ["  - (none)"]));
  out.push(`- Result: ${result}`, `- Date: ${date}`);
  if (trace !== undefined) out.push("- Trace:", "", fence(trace));
  return `${out.join("\n")}\n\n`;
}

// replace this entry's section, or add it at the end; every other byte stays as it was
function putSection(existing, slug, id, section) {
  if (existing === null) return header(slug) + section;
  const starts = [...existing.matchAll(/^## .*$/gm)].map((m) => ({ at: m.index, title: m[0] }));
  const mine = starts.findIndex((s) => s.title === `## ${id}`);
  if (mine < 0) return (existing.endsWith("\n\n") ? existing : existing.replace(/\n*$/, "\n\n")) + section;
  const from = starts[mine].at;
  const to = mine + 1 < starts.length ? starts[mine + 1].at : existing.length;
  return existing.slice(0, from) + section + existing.slice(to);
}

// ---- the runner ----
function runChecker(pin, modelDir) {
  const r = spawnSync("sh", [RUNNER, pin, modelDir], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const lines = (r.stdout ?? "").split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const outcomeRe = new RegExp(`^${pin.replace(/\./g, "\\.")}: (holds|VIOLATED|NOT CHECKED(?: \\((.*)\\))?)$`);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (outcomeRe.test(lines[i])) { at = i; break; }
  if (at < 0) return { outcome: "NOT CHECKED", reason: `the checker printed no outcome line for ${pin}${r.stderr ? `: ${r.stderr.trim().split("\n")[0]}` : ""}` };
  const m = outcomeRe.exec(lines[at]);
  const outcome = m[1].startsWith("NOT CHECKED") ? "NOT CHECKED" : m[1];
  // the counterexample trace: the State lines printed right before the outcome
  let from = at;
  while (from > 0 && /^(State \d+: |\.\.\. \(\d+ states omitted\))/.test(lines[from - 1])) from--;
  return { outcome, reason: m[2] ?? "", trace: lines.slice(from, at).join("\n") };
}

function main(argv) {
  if (argv.length < 5 || argv.length > 6) refuse("usage: guard-record.mjs <specs-dir> <slug> <KI-n> <model-dir> <tracker-file> [<fix-slug>]");
  const [specsDir, slug, id, modelDir, trackerFile, fixArg] = argv;
  const km = /^KI-(\d+)$/.exec(id);
  if (!km) refuse(`not a known-issue id: ${id}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) refuse(`not a slug: ${slug}`);
  const fixSlug = fixArg ?? `${slug}-ki-${km[1]}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fixSlug)) refuse(`not a slug: ${fixSlug}`);

  checkBuild(trackerFile, slug);
  const kiFile = path.join(specsDir, `${slug}.known-issues.md`);
  let kiText;
  try { kiText = fs.readFileSync(kiFile, "utf8"); } catch { refuse(`cannot read ${kiFile}`); }
  const kiLines = kiText.split("\n");
  const row = findRow(kiLines, id);
  for (const f of ["Rules.tla", "Normal.cfg", "Broken.cfg"]) {
    if (!fs.existsSync(path.join(modelDir, f))) refuse(`${f} not found in the model directory ${modelDir}`);
  }

  const pin = `P-${km[1]}.1`;
  const res = runChecker(pin, modelDir);
  if (res.outcome === "NOT CHECKED") {
    console.error(`guard-record: ${id} NOT CHECKED: ${res.reason}`);
    return 2;
  }

  const date = today();
  const words = modelWords(modelDir);
  const guardsFile = path.join(specsDir, `${slug}.guards.md`);
  const existing = fs.existsSync(guardsFile) ? fs.readFileSync(guardsFile, "utf8") : null;
  const pass = res.outcome === "holds";
  const section = sectionText(id, { ...words, result: pass ? "pass" : "failed", date, trace: pass ? undefined : res.trace || "(the checker printed no trace)" });
  const status = pass ? `guarded ${date}` : `guard failed ${date}: ${fixSlug}`;
  kiLines[row] = withStatus(kiLines[row], status);
  writeAtomic(guardsFile, putSection(existing, slug, id, section));
  writeAtomic(kiFile, kiLines.join("\n"));
  console.log(`guard-record: ${id} ${pass ? "pass" : "failed"}; Status: ${status}; section in ${guardsFile}`);
  return pass ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof Refusal)) throw err;
  console.error(`guard-record: refused: ${err.message}`);
  process.exitCode = 3;
}
