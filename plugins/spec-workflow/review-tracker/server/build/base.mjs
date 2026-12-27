// What the build tools share that needs no run: reading and linting a plan, task and repository facts, limits, texts.
import * as Orb from "../orbstack.mjs";
import MarkdownIt from "markdown-it";
import fs from "node:fs";
import * as RE from "../repro-container.mjs";
import { buildEffortMap, loadModelsCatalog, resolveStageRoleDefaults } from "../model-config.mjs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { globToRe, isTestPath } from "../test-paths.mjs";
import * as GM from "../gate-model.mjs";
import { HOLD_POLICIES, holdPolicyOf, holdTimeoutOf } from "../hold-policy.mjs";
import { obligationIds, pinCitations } from "../contract.mjs";
import { parseReferenceOracleSection, validateReferenceOracles } from "../reference-oracle.mjs";
import { loadRecipe } from "../environment.mjs";
import { create, registerMachine } from "../../machine/machine.mjs";
import * as TABLE from "../../machine/table.mjs";
import { registerGuards } from "../../machine/guards.mjs";
import { IMPL_GUARDS } from "../../machine/impl-guards.mjs";

// Durable writes; the test runner turns fsync off (it dominates run time under parallel load). Production keeps it.
const FSYNC = process.env.REVIEW_TRACKER_NO_FSYNC !== "1";
// The baseline matcher lives with wave-merge; a copy of the server without bin/ (the test harness) keeps the stored
// signatures instead.
let failureSignatures = null, failureEvidence = null, signatureDelta = null, environmentReceipt = null, firstSimpleCommand = null, commandRunsFile = null, judgeDelta = null, COMPARATOR_VERSION = null, failureSignatureList = null, logObservation = null, gateVerdict = null, classifyObservation = null, observationOf = null, nodeFailedEntries = null, infrastructureFailure = null;
try {
  ({ failureSignatures } = await import("../../bin/wave-merge.mjs"));
  ({ failureEvidence, signatureDelta, environmentReceipt, firstSimpleCommand, commandRunsFile, judgeDelta, COMPARATOR_VERSION, failureSignatureList, logObservation, gateVerdict, classifyObservation, observationOf, nodeFailedEntries, infrastructureFailure } = await import("../../bin/check-delta.mjs"));
} catch {
  // Contract suites and legacy installs may copy server/ independently from bin/.
  try {
    const root = process.env.SPEC_RALPH_SERVER_ROOT;
    if (root) ({ failureSignatures, failureEvidence, signatureDelta, environmentReceipt, firstSimpleCommand, commandRunsFile, judgeDelta, COMPARATOR_VERSION, failureSignatureList, logObservation, gateVerdict, classifyObservation, observationOf, nodeFailedEntries, infrastructureFailure } = await import(path.join(root, "bin/check-delta.mjs")));
  } catch {}
}

// The plan lint for a [new] check that names test files nothing creates uses lane-iter's matcher (the one the runner
// applies at base); a copy of server/ without bin/ skips that lint.
let missingNamedTests = null;
try {
  ({ missingNamedTests } = await import("../../bin/lane-iter.mjs"));
} catch {
  try {
    const root = process.env.SPEC_RALPH_SERVER_ROOT;
    if (root) ({ missingNamedTests } = await import(path.join(root, "bin/lane-iter.mjs")));
  } catch {}
}

// Each plan step body is cut at this many characters before a lane or attester sees it.
export const STEP_CLIP = 12000;

const HERE = path.dirname(fileURLToPath(new URL("../impl.mjs", import.meta.url)));
// <server>/ holds bin/ (runners) and hooks/ (push guard); override for isolated test copies.
const LEGACY_NOTE = "legacy rules (test harness)";
const SERVER_ROOT = process.env.SPEC_RALPH_SERVER_ROOT ? path.resolve(process.env.SPEC_RALPH_SERVER_ROOT) : path.join(HERE, "..");

const DEFAULTS = { wave_cap: 8, lane_iter_cap: 5, max_lanes: 3, executor: "claude", attester: "codex" };
const EXECUTORS = ["claude", "codex", "agy"]; // companions that support --full-access
const ATTESTERS = ["claude", "codex", "grok", "muse", "agy"];
const OUTCOMES = ["complete", "wave_cap", "aborted"];
const LANE_ACTIVE = new Set(["running", "checking", "attesting", "interrupted"]);
const LANE_TERMINAL = new Set(["done", "returned", "superseded"]);
const OPEN_TASK = new Set(["pending", "returned", "active"]);

// Merge checks to run now, and those deferred because their AC has not landed. An AC has landed when no task that
// delivers it (deliversAcs) is still open, and none of those tasks' branches is held back from this merge (a
// merge-conflict task for it is still open): its code is then not on the merged head, and the failing check would
// become a "Fix failing check" task an executor could satisfy out of order. A closed (skipped) task delivers
// nothing: what it delivered was handed over when it was closed (closeTask), so the task it was closed in favour
// of is the one waited on. An AC no task delivers is always checked. waiting_on names the tasks to finish.
export function splitMergeChecks(s, held = new Set()) {
  const run = [];
  const deferred = [];
  for (const c of s.merge_checks) {
    if (c.regression_for) {
      run.push(c);
      continue;
    }
    const open = s.tasks.filter((t) => deliversAcs(t).includes(c.ac) && (OPEN_TASK.has(t.status) || heldBack(s, t, held))).map((t) => t.id);
    if (open.length) deferred.push({ ac: c.ac, cmd: c.cmd, waiting_on: open });
    else run.push(c);
  }
  return { run, deferred };
}
// The gate findings a task fixes: a bundle carries finding_ids, a single gate-finding task (and every task made
// before bundles existed) only finding_id. A closed task lists none (closeTask hands them over).
export const taskFindings = (t) => (Array.isArray(t?.finding_ids) && t.finding_ids.length ? t.finding_ids : t?.finding_id ? [t.finding_id] : []);
// The ACs whose merge check waits on a task: a plan or proposed task's own ac_refs, plus those handed to it when a
// task that delivered them was closed in its favour (delivers_acs; any kind of task can take them over).
const acsOf = (t) => [...new Set([...(t.source === "plan" || t.source === "proposed" ? (t.ac_refs ?? []) : []), ...(t.delivers_acs ?? [])])];
export const deliversAcs = (t) => (t.status === "skipped" ? [] : acsOf(t));
// ACs that no longer need a receipt: every check of the AC was waived with its task (waived_checks) and no task that
// is still open or done delivers it. Merge and close checks skip them, as they already skip the waived commands.
export const waivedAcIds = (s) => {
  const held = new Set(s.tasks.flatMap((t) => deliversAcs(t)));
  return new Set((s.waived_checks ?? []).map((c) => c.ac).filter((ac) => ac && !held.has(ac)));
};
const liveAcs = (s) => { const w = waivedAcIds(s); return s.acs.filter((a) => !w.has(a.ac)); };
// Who answers for a gate finding now: the one task that lists it (giveFinding keeps it to one; a closed task lists
// none). null when the finding is unowned: no task ever covered it, or its owner was resolved on_base or waived.
export function findingOwner(s, id) {
  return s.tasks.filter((t) => t.status !== "skipped" && taskFindings(t).includes(id)).pop() ?? null;
}
// a done task whose last done lane has not merged and whose branch the wave merge holds back
const lastDoneLane = (s, t) => s.lanes.filter((l) => l.task_id === t.id && l.status === "done").pop();
function heldBack(s, t, held) {
  if (t.status !== "done") return false;
  const lane = lastDoneLane(s, t);
  return Boolean(lane && lane.merged !== true && held.has(lane.branch));
}

// Has a prerequisite's work landed? Every lane starts from the integration head, so a dependent gets a
// prerequisite's code only once it has merged there; the status alone says too little (record_lane_attest
// marks a task done before the wave merge, and a branch that conflicted stays out while its merge-conflict
// task is open). An open task is a blocker. A closed (skipped) task is never a prerequisite: closeTask re-points
// or releases its dependents when it closes, so one met here (a task skipped by a 1.9.0 server) reads as landed.
// A done task has landed (null) when: it has no lane (closed by hand); its last done lane merged; that lane was
// superseded (a conflict lane carried it in, or its repair was closed and the task with it); a merge-conflict
// task for that lane's branch has itself landed; or the gate closed it without a lane (gate_closed: its findings
// were attested FIXED on a merged head, whatever became of an earlier lane of its own). Otherwise a blocker. For a
// done task whose branch is out, repair_task names what to wait on: an open repair first (also one deeper in the
// chain), else a done repair still waiting to merge; null when the branch failed to merge without conflicting
// (wave-merge errors[]), which every later wave merge retries.
function unlanded(s, t, seen = new Set()) {
  if (OPEN_TASK.has(t.status)) return { task_id: t.id, status: t.status };
  if (t.status !== "done" || seen.has(t.id) || t.gate_closed) return null;
  const lane = s.lanes.filter((l) => l.task_id === t.id && (l.status === "done" || l.status === "superseded")).pop();
  if (!lane || lane.merged === true || lane.status === "superseded") return null;
  seen.add(t.id);
  const repairs = s.tasks.filter((x) => x.source === "merge-conflict" && x.conflict_branch === lane.branch && !seen.has(x.id));
  const waiting = [];
  for (const r of repairs) {
    if (OPEN_TASK.has(r.status)) continue;
    const b = unlanded(s, r, seen);
    if (!b) return null;
    waiting.push(b);
  }
  const open = repairs.filter((r) => OPEN_TASK.has(r.status)).pop();
  const deeper = waiting.find((b) => (b.repair_task && b.repair_status !== "done") || !b.unmerged);
  const via = open
    ? [open.id, open.status]
    : deeper
      ? deeper.unmerged
        ? [deeper.repair_task, deeper.repair_status]
        : [deeper.task_id, deeper.status]
      : waiting.length
        ? [waiting[waiting.length - 1].task_id, "done"]
        : null;
  return { task_id: t.id, status: "done", unmerged: true, repair_task: via ? via[0] : null, ...(via ? { repair_status: via[1] } : {}) };
}
// Gate scaled to the diff: small or test/doc-only waves get the verify lane alone (toy run: 13 gate
// findings over 4 waves, none must-fix, 62% invalid).
const LIGHT_GATE_MAX_LINES = 150;
const DOC_PATH_RE = /(^|\/)(docs?)\/|\.(md|mdx|rst|txt|adoc)$/i;
// File paths a plan step declares (backticked, e.g. on its "Files:" line): route_wave keeps two lanes off the same file.
const PATH_EXT_RE = /\.(py|pyi|js|mjs|cjs|jsx|ts|tsx|go|rs|java|kt|rb|php|cs|swift|c|h|cc|cpp|hpp|md|mdx|rst|txt|json|ya?ml|toml|ini|cfg|sql|sh|zsh|css|scss|html|vue|svelte|lock)$/i;
// A "Builds on:" line (and the bullet lines of backticked spans that continue it) names files a step reads, not files it
// declares: declaredPaths leaves them out, so they never keep two steps out of one wave.
// The one reader of Markdown list items, used for every list the tracker takes from a plan (Verification bullets, "Files:" and
// "Builds on:" continuations, labelled step lines, Pins, Stakes, AC lists): a line whose first non-space character is a
// CommonMark list marker (-, * or +, or an ordered N. or N)) followed by whitespace. listItemText returns the item's text, or
// null for a line that is not a list item; stripListMarker returns the line without its marker (unchanged when it has none).
const BULLET_RE = /^\s*(?:[-*+]|\d{1,9}[.)])\s+([^\n]*)$/;
function listItemText(line) {
  const m = BULLET_RE.exec(String(line ?? ""));
  return m ? m[1] : null;
}
function stripListMarker(line) {
  return listItemText(line) ?? String(line ?? "");
}
// ---------- Markdown, read by markdown-it (vendored under server/node_modules) ----------
// One rule for every reader of a plan or spec: nothing inside a fenced code block, an indented code block, an HTML block or
// inline HTML is a heading, list item or command, and everything outside them is (plan Stakes: no undeclared command runs on
// the host; review F-015); only the oracle section's reader also gets indented code, to refuse a declaration in it.
// Which regions those are is decided by markdown-it's CommonMark tokens, never by hand.
// html: true makes comments and other raw HTML tokens of their own (with html: false they are paragraph text).
const MD = new MarkdownIt({ html: true });
// Keep text_special separate from text so escaped brackets (\[...\]) never read as plan tags.
const MD_INLINE_UNESCAPED = new MarkdownIt({ html: true });
MD_INLINE_UNESCAPED.core.ruler.disable("text_join");
const HIDDEN_BLOCKS = new Set(["fence", "code_block", "html_block"]);
// A lone CR is content here (LINE_END_RE) but a line break to markdown-it: it is swapped for a private-use placeholder in the
// copy markdown-it reads, so token line maps index the same lines the readers get.
const LONE_CR = "";
// lines (already split on LINE_END_RE) -> {tokens, visible}: the markdown-it block tokens of the text, and the lines with every
// hidden region removed (a hidden block's lines become "", an inline HTML token's text is cut out of its line). Line count and
// order are kept, so a line index means the same line in both.
const REF_DEFS = Symbol("references");
const RAW_LINES = Symbol("rawLines");
const LINES_WITH_INDENTED_CODE = Symbol("linesWithIndentedCode");
function markdownOf(lines) {
  const src = (lines ?? []).map((l) => String(l ?? ""));
  const env = {};
  const tokens = MD.parse(src.map((l) => l.replaceAll("\r", LONE_CR)).join("\n"), env);
  const visible = [...src];
  const raw = [...src];
  const indentedCode = new Set();
  const shift = new Array(src.length).fill(0);
  // the first (line, column) at or after `from` where `str` starts within lines [from.l, end), or null
  const find = (str, from, end) => {
    for (let l = from.l; l < end && l < visible.length; l++) {
      const i = visible[l].indexOf(str, l === from.l ? from.c : 0);
      if (i >= 0) return { l, c: i };
    }
    return null;
  };
  let row = null; // a table cell's inline token has no map of its own: it lies on its row's line
  for (const t of tokens) {
    if (t.type === "tr_open") row = t.map;
    if (HIDDEN_BLOCKS.has(t.type) && t.map) {
      for (let i = t.map[0]; i < t.map[1] && i < visible.length; i++) {
        visible[i] = "";
        raw[i] = "";
        if (t.type === "code_block") indentedCode.add(i);
      }
      continue;
    }
    if (t.type !== "inline" || !t.children?.some((c) => c.type === "html_inline")) continue;
    const [start, end] = t.map ?? row ?? [];
    if (start === undefined) continue;
    const before = visible.slice(start, end);
    // cut each inline HTML token's source text out of the lines it sits on, left to right, one source line per content line
    // (a container's prefix, list indentation or "> ", is not in the token's text); a code span is stepped over so an
    // HTML-looking string inside it is never cut
    let at = { l: start, c: 0 };
    for (const c of t.children) {
      if (c.type === "code_inline") {
        const open = find(c.markup, at, end);
        if (!open) continue;
        const close = find(c.markup, { l: open.l, c: open.c + c.markup.length }, end);
        at = close ? { l: close.l, c: close.c + c.markup.length } : { l: open.l, c: open.c + c.markup.length };
        continue;
      }
      if (c.type !== "html_inline") continue;
      const frags = c.content.replaceAll(LONE_CR, "\r").split("\n");
      const first = find(frags[0], at, end);
      if (!first) continue;
      if (frags.length === 1) {
        const rawC = first.c + shift[first.l];
        if (frags[0].includes("|") && raw[first.l].slice(rawC, rawC + frags[0].length) === frags[0]) {
          raw[first.l] = raw[first.l].slice(0, rawC) + "<!-- -->" + raw[first.l].slice(rawC + frags[0].length);
          shift[first.l] += 8 - frags[0].length;
        } else {
          shift[first.l] += frags[0].length;
        }
        visible[first.l] = visible[first.l].slice(0, first.c) + visible[first.l].slice(first.c + frags[0].length);
        at = first;
        continue;
      }
      const lastL = first.l + frags.length - 1;
      if (lastL >= end) continue;
      const last = frags[frags.length - 1];
      const j = visible[lastL].indexOf(last);
      if (j < 0) continue;
      const rawC = first.c + shift[first.l];
      if (raw[first.l].slice(rawC, rawC + frags[0].length) === frags[0]) {
        raw[first.l] = raw[first.l].slice(0, rawC) + "<!-- -->";
      }
      visible[first.l] = visible[first.l].slice(0, first.c);
      for (let l = first.l + 1; l < lastL; l++) {
        visible[l] = "";
        raw[l] = "";
      }
      const prefix = visible[lastL].match(/^[\s>]*/)[0];
      const rawJ = j + shift[lastL];
      if (raw[lastL].slice(rawJ, rawJ + last.length) === last) {
        const rawPrefix = raw[lastL].match(/^[\s>]*/)[0];
        raw[lastL] = rawPrefix + "<!-- -->" + raw[lastL].slice(rawJ + last.length);
        shift[lastL] = rawPrefix.length + 8 - prefix.length;
      }
      visible[lastL] = prefix + visible[lastL].slice(j + last.length);
      at = { l: lastL, c: prefix.length };
    }
    // a line the cut left blank (it held only HTML) is empty, as a hidden block's line is
    for (let l = start; l < end; l++) {
      if (visible[l] !== before[l - start] && !visible[l].replace(/[\s>]/g, "")) {
        visible[l] = "";
        raw[l] = "";
      }
    }
  }
  const withIndentedCode = visible.map((line, i) => (indentedCode.has(i) ? src[i] : line));
  return { tokens, visible, raw, withIndentedCode, references: env.references ?? {} };
}
// The lines of a Markdown document with every hidden region removed (markdownOf); for readers of a document parsePlan does
// not split into sections (the spec's AC texts).
export function visibleLines(lines) {
  return markdownOf(lines).visible;
}
// A list item as the Verification and Repos readers take it: the text of the item's own first paragraph (never a nested
// item's) and the contents of its code spans, both from markdown-it's inline tokens. Inline HTML is dropped, a line break is
// a space, a code span is written back with its own backtick run so `[alias]` tags, "after step N" and the manual marker
// read as written.
// `after`: the step numbers an "after step N[, step M]" right after one of its code spans names (read from the text tokens that
// follow that span), null when it has none.
function itemOf(inline) {
  let text = "";
  const spans = [];
  const suffixes = []; // the prose after each code span, up to the next one
  for (const c of inline.children ?? []) {
    if (c.type === "code_inline") {
      spans.push(c.content.replaceAll(LONE_CR, "\r"));
      suffixes.push("");
      const pad = /^[` ]|[` ]$/.test(c.content) && /[^ ]/.test(c.content) ? " " : "";
      text += c.markup + pad + c.content + pad + c.markup;
      continue;
    }
    let piece = "";
    if (c.type === "softbreak" || c.type === "hardbreak") piece = " ";
    else if (c.type === "text") piece = c.content;
    else if (c.type !== "html_inline" && /^[*_~]+$/.test(c.markup ?? "")) piece = c.markup; // emphasis markers stay as written
    text += piece;
    if (suffixes.length) suffixes[suffixes.length - 1] += piece;
  }
  let after = null;
  for (const rest of suffixes) {
    const m = AFTER_STEPS_RE.exec(rest);
    if (m) { after = parseStepRefs(m[1].replace(/steps?/gi, " ")); break; }
  }
  return { text: text.replaceAll(LONE_CR, "\r").trim(), spans: spans.map((sp) => sp.trim()).filter(Boolean), after };
}
const AFTER_STEPS_RE = /^\s*,?\s*after\s+((?:steps?\s*)?\d+(?:\s*(?:,|and)\s*(?:steps?\s*)?\d+)*)/i;
// Plan syntax is not Markdown: a leading `[alias]` repo tag or `[manual:<id>]` marker is read from the item's own source
// lines, never from markdown-it's inline rendering, which turns `[api]` into a link (and drops its brackets) when the
// document also has an `[api]: ...` reference definition (review R-7). `source` is the item's first paragraph as written
// (hidden regions already cut, see markdownOf): the list marker and any "> " container prefix removed, lines joined by a space.
function itemSource(inline, visible) {
  const [start, end] = inline.map ?? [];
  if (start === undefined || !visible) return null;
  return visible.slice(start, end)
    .map((l, k) => (k === 0 ? l.replace(/^[\s>]*(?:[-+*]|\d{1,9}[.)])(?=\s|$)/, "") : l).replace(/^[\s>]*/, "").trim())
    .filter(Boolean).join(" ").replaceAll(LONE_CR, "\r").trim();
}
// Every list item (bullet or ordered, nested too) among tokens[from, to), in document order. `visible`: the lines the
// tokens were parsed from, hidden regions cut (markdownOf), for each item's `source`.
function listItems(tokens, from = 0, to = tokens.length, visible = null) {
  const out = [];
  for (let i = from; i < to; i++) {
    if (tokens[i].type !== "list_item_open") continue;
    if (tokens[i + 1]?.type === "paragraph_open" && tokens[i + 2]?.type === "inline") {
      const item = itemOf(tokens[i + 2]);
      out.push({ ...item, source: itemSource(tokens[i + 2], visible) ?? item.text });
    }
  }
  return out;
}
const itemsOf = (lines) => { const md = markdownOf(lines ?? []); return listItems(md.tokens, 0, md.tokens.length, md.visible); };
const BUILDS_RE = /^builds\s+on\s*:\s*([^\n]*)$/i;
// the only value of "Builds on:" that is not a backticked path
const NOTHING_NEW_RE = /^nothing \(new\)\.?$/i;
// a "Files:" value that says the step declares no files (an empty value is the same)
const NO_FILES_RE = /^(?:|none|n\/a|nothing \(new\))\.?$/i;
// a line terminator is CRLF or LF only (a lone CR is content, reported where it sits): plan text is split into lines once, here.
// Line regexes below run on already-split lines and use [^\n], never ".", which would stop at a lone CR.
const LINE_END_RE = /\r?\n/;
function withoutBuildsOn(text) {
  const kept = [];
  let inBuilds = false;
  for (const line of String(text ?? "").split(LINE_END_RE)) {
    if (BUILDS_RE.test(bareLine(line))) inBuilds = true;
    else if (!(inBuilds && spansOnly(line))) {
      inBuilds = false;
      kept.push(line);
    }
  }
  return kept.join("\n");
}
export function declaredPaths(text) {
  const out = new Set();
  for (const { text: span } of codeSpans(withoutBuildsOn(text))) {
    if (!span || /\s/.test(span)) continue;
    const p = span.replace(/^\.\//, "").replace(/[:#].*$/, "");
    if (p.includes("://")) continue;
    if (PATH_EXT_RE.test(p) && (p.includes("/") || /^[\w.-]+$/.test(p))) out.add(p);
  }
  return [...out];
}
const MAX_CANDIDATES = 16;
const buildEffortFor = (vendor) => buildEffortMap()[vendor] ?? null;
// Old imported runs without a saved roster retain their original gate contract (loaded from server/models.json).
const defaultGateLanes = (lightCfg = null) => {
  if (lightCfg) {
    const roles = resolveStageRoleDefaults();
    const discoverLane = lightCfg.provider === "claude" ? "codex" : "claude-blind";
    const discoverProv = discoverLane.split("-")[0];
    const discoverEff = buildEffortFor(discoverProv);
    const discoverModel = roles.ralph.providers?.[discoverProv];
    return [
      { lane: lightCfg.provider, role: "verify", lens: "plan ACs vs merged diff", model: lightCfg.model, effort: lightCfg.effort, light_effort: lightCfg.effort },
      { lane: discoverLane, role: "discover", ...(discoverModel ? { model: discoverModel } : {}), ...(discoverEff ? { effort: discoverEff } : {}) },
    ];
  }
  return resolveStageRoleDefaults().ralph.gate_lanes.map((g) => {
    const eff = g.effort ?? buildEffortFor(String(g.lane).split("-")[0]);
    return { ...g, ...(eff ? { effort: eff } : {}) };
  });
};
const legacyGateLanes = () => structuredClone(loadModelsCatalog().stages?.build?.legacy_gate_lanes ?? []);
const gateRoster = (s) => s.gate_lanes ?? legacyGateLanes();
const gateMode = (lanes) => lanes.some((g) => g.role === "attack") ? "combo" : "adversary";
const GATE_LANE_RE = /^(claude|codex|muse|grok|agy)(-[a-z0-9]{1,24})?$/;
const GATE_ROLES = ["verify", "discover", "attack"];
const ATTEST_RE = /^ATTEST\s+(T-\d+):\s*(FIXED|PARTIAL|NOT-FIXED)\b\s*(?:[—–-]+\s*(.*))?$/i;
// The attester's answer to one test-integrity flag; a list marker or backticks in front are tolerated.
// The prompt shows the format in backticks, so a line wrapped in them (`FLAG J-1: OK`) counts too.
const FLAG_RE = /^[-*>`\s]*FLAG\s+(J-\d+)`?:\s*(OK|PROBLEM)\b`?\s*(?:[—–:-]+\s*(.*?))?`?\s*$/i;
const PLAN_RE = /^PLAN:\s*(FOLLOWS|DEVIATES)\b\s*(?:[—–:-]+\s*)?(.*)$/i;
// The rated DEVIATES line a hold_policy auto_policy run asks for, read only on such a run: exactly one token, then a dash or
// colon (or the end of the line). Anything else (no token, two tokens, a token run into the text) is unrated.
// (a hyphen separator needs a space before it, so `FAILS-CLOSED-ish` is not a rating)
const PLAN_RATED_RE = /^PLAN:\s*DEVIATES\s+(FAILS-(?:CLOSED|OPEN))(?:\s*[—–:]\s*(.*)|\s+-+\s*(.*)|\s*)$/i;
const matchRated = (line) => {
  const m = line.match(PLAN_RATED_RE);
  return m ? [m[0], m[1], m[2] ?? m[3]] : null;
};
export { HOLD_POLICIES, holdPolicyOf };
// What the tracker measured that a FAILS-CLOSED rating cannot outweigh (hold_policy auto_policy reads it as rule 3).
// hold_policy auto_policy: ONE fail-safe rule for the attester's spelling instead of a case per spelling. `text` is the whole
// attester output (REPRO blocks included); `planHit` is the stock parser's PLAN match (last bare PLAN line), or null.
// Returns {planHit, planRated, unclear}:
// - the hold: the stock verdict, except that a DEVIATES line wrapped in list or quote marks (`- PLAN: DEVIATES ...`) also
//   holds the lane. Nothing else creates a hold: an unclear FOLLOWS attestation is not turned into one.
// - rule 2 needs a clean output, counted over the whole text in any case so no spelling hides a second answer: the word
//   plan once, on the one bare rated PLAN line, which comes before the one bare ATTEST line; DEVIATES and the rating once;
//   FOLLOWS and "problem" nowhere; no fence; every FLAG mention a bare `FLAG J-n: OK` line, one per id. Anything else is
//   unclear: rule 3 on the last iteration, never rule 2.
export function autoPlanReading(text, planHit) {
  const lines = String(text).split(/\r\n|\r|\n/).map((l) => l.trimEnd());
  const count = (re) => (String(text).match(re) ?? []).length;
  for (const l of lines) {
    const m = l.trim().replace(/^(?:[-*+>`\s]|\d+[.)])+/, "").replace(/`+$/, "").match(PLAN_RE);
    if (m && m[1].toUpperCase() === "DEVIATES" && planHit?.[1]?.toUpperCase() !== "DEVIATES") planHit = m;
  }
  const planLines = lines.filter((l) => /^\W*plan\b|\bplan\b\W*(?:deviates|follows)\b|\bplan\W*:/i.test(l));
  const flagLines = lines.filter((l) => /\bflag\b/i.test(l));
  const flagIds = flagLines.map((l) => l.match(/^FLAG (J-\d+): OK(?:\s+[—–:-]+\s+[^`]*)?$/)?.[1] ?? null);
  const rated = planLines.length === 1 ? matchRated(planLines[0]) : null;
  const attestAt = lines.findIndex((l) => /^ATTEST T-\d+: (?:FIXED|PARTIAL|NOT-FIXED)(?:\s+[—–-]+\s+.*)?$/.test(l));
  const clean = Boolean(rated) && count(/\bplan\b/gi) === 1 && count(/\bdeviates\b/gi) === 1 &&
    count(/fails?[\W_]*(?:closed|open)/gi) === 1 && count(/\battest\b/gi) === 1 && attestAt > lines.indexOf(planLines[0]) &&
    count(/\bfollows\b/gi) === 0 && count(/\bproblem\b/gi) === 0 && count(/```|~~~/g) === 0 &&
    !flagIds.includes(null) && new Set(flagIds).size === flagIds.length && count(/\bflag\b/gi) === flagIds.length;
  return clean ? { planHit, planRated: rated, unclear: null } : { planHit, planRated: null, unclear: "the attestation's PLAN, FLAG or ATTEST lines cannot be read cleanly" };
}

export function unsafeHold({ plan, problems = [], unanswered = [], contradiction = null, unclear = null }) {
  return [
    ...(unclear ? [unclear] : []),
    ...(plan?.verdict === "MISSING" ? ["no PLAN line"] : []),
    ...(plan?.verdict === "DEVIATES" && !plan.severity ? ["no FAILS-CLOSED rating"] : []),
    ...problems.map((f) => `FLAG ${f.id} answered PROBLEM`),
    ...unanswered.map((id) => `FLAG ${id} unanswered`),
    ...(contradiction ? [`verdict contradicted: ${String(contradiction).slice(0, 200)}`] : []),
  ];
}
const holdTimeoutHint = (s) => (holdTimeoutOf(s) === null ? "" : `, or timed_out: true after ${holdTimeoutOf(s)} s with no answer`);
const heldRefusal = (lane) => `lane ${lane.id} is held for an operator decision: answer_plan_hold`;

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const uniqArr = (a) => [...new Set(a)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (text, lines = 60, chars = 4000) => {
  const t = String(text).split("\n").slice(-lines).join("\n");
  return t.length > chars ? t.slice(-chars) : t;
};

// ---------- plan parsing (pure) ----------

// The plan's "## " sections: {name (lower case): its visible lines}. A section starts at a top-level ATX h2 heading token and runs
// to the next one; a heading inside a hidden region or a list is no heading, and a setext underline does not start a section.
// Each section's array also carries `items`, its list items as markdown-it reads them (listItems).
function sections(text) {
  const lines = String(text ?? "").split(LINE_END_RE);
  const { tokens, visible, raw, withIndentedCode, references } = markdownOf(lines);
  const heads = [];
  tokens.forEach((t, i) => { if (t.type === "heading_open" && t.tag === "h2" && t.level === 0 && t.markup === "##") heads.push(i); });
  const out = {};
  heads.forEach((i, k) => {
    const next = heads[k + 1];
    const from = tokens[i].map[1];
    const to = next === undefined ? lines.length : tokens[next].map[0];
    const sec = visible.slice(from, to);
    Object.defineProperty(sec, "items", { value: listItems(tokens, i + 3, next ?? tokens.length, visible) });
    Object.defineProperty(sec, RAW_LINES, { value: raw.slice(from, to) });
    Object.defineProperty(sec, LINES_WITH_INDENTED_CODE, { value: withIndentedCode.slice(from, to) });
    out[tokens[i + 1].content.replaceAll(LONE_CR, "\r").trim().toLowerCase()] = sec;
  });
  Object.defineProperty(out, REF_DEFS, { value: references });
  return out;
}

const sectionByPrefix = (secs, pred) => {
  const key = Object.keys(secs).find(pred);
  return key ? secs[key] : null;
};

function splitRow(line) {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cur = "";
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\\" && t[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (t[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += t[i];
  }
  cells.push(cur.trim());
  return cells;
}

// Two layouts occur in /spec-ralplan output: a numbered list ("1. **Title.** ...") and headings
// ("### Step 1: Title"). Headings win when present so numbered lists inside a step stay content.
const STEP_HEADING = /^#{3,4}\s+(?:Step\s+)?(\d+)\s*[.:)—–-]?\s*([^\n]*)$/i;

function parseSteps(lines) {
  const steps = [];
  let cur = null;
  const headings = lines.some((l) => STEP_HEADING.test(l));
  for (const line of lines) {
    const m = headings ? line.match(STEP_HEADING) : line.match(/^(\d+)\.\s+([^\n]*)$/);
    if (m) {
      cur = { n: Number(m[1]), first: m[2], body: [m[2]] };
      steps.push(cur);
    } else if (cur) cur.body.push(line);
  }
  return steps.map((s) => {
    const bold = s.first.match(/\*\*(.+?)\*\*/);
    const full = s.body.join("\n").trim();
    const meta = stepMeta(s.body);
    const acceptance = Object.fromEntries(s.body.flatMap((line) => {
      const field = bareLine(line).match(/^(Acceptance condition|Falsifying example|Failure invariant|Failure sweep):/i);
      return field ? [[field[1].toLowerCase().replace(/ /g, "_"), labelValue(line)]] : [];
    }));
    let text = full.slice(0, STEP_CLIP);
    // a clip that lands inside a line leaves a fragment of it (a "Builds on:" bullet cut to "- `lib/in"): drop the fragment so the
    // text only ever holds whole lines; a routing line it held comes back whole through the re-append below
    if (full.length > STEP_CLIP && full[STEP_CLIP] !== "\n" && text.includes("\n")) text = text.slice(0, text.lastIndexOf("\n"));
    // the routing lines are read from the full body; one past the clip is appended so lanes, attesters and
    // declaredPaths still see the files the step declares
    const lost = meta.lines.filter((l) => !text.includes(l.trim()));
    if (lost.length) text += "\n" + lost.map((l) => l.trim()).join("\n");
    return {
      n: s.n,
      title: (bold ? bold[1] : s.first).replace(/[.:\s]+$/, "").slice(0, 160),
      text,
      acceptance,
      // what the step names files with, decided here from the FULL body (before the clip and the lost-lines re-append, which can
      // split a "Builds on:" value): the body minus every "Builds on:" line and its bullet continuation lines
      names_text: withoutBuildsOn(full),
      depends: meta.depends,
      depends_unparsed: meta.unparsed,
      repo: meta.repo,
      builds_on: meta.buildsOn,
      builds_unparsed: meta.buildsUnparsed,
      declares_files: declaredPaths(full).length > 0,
      files: declaredPaths(full),
      // the paths of the "Files:" lines alone: what this step declares for another step's "Builds on:"
      files_line: filesLinePaths(meta.filesLines),
      // the text of "Files:" lines that have no backticked token and are not a "no files" marker
      files_unparsed: meta.filesUnparsed,
    };
  });
}

// A step's routing lines: "Depends on: step 3, step 5" (also "3, 5", "steps 3-5", "none"; any case, optional
// bold/italic markers and a leading list dash) and "Files: `a.py`, `b/c.ts`" (paths may continue on the
// following bullet lines that hold only backticked spans). Labels are matched with the markers stripped;
// paths are taken from the original line, since underscores live in file names.
const DEPENDS_RE = /^depends\s+on\s*:\s*([^\n]*)$/i;
const FILES_RE = /^files(?:\s+[a-z]+)?\s*:/i;
// "Repo: api" — the repo (an alias from the plan's "## Repos") a step of a multi-repo plan changes
const REPO_LINE_RE = /^repo\s*:\s*([^\n]*)$/i;
const bareLine = (l) => stripListMarker(l.replace(/[*_]+/g, "").trim()).trim();
// the backticked tokens of a "Builds on:" value or a "Files:" line, each one path exactly as written: only surrounding
// whitespace and one leading "./" are removed (the same on both sides, so a cited and a declared path compare as strings).
// Nothing is split, truncated at "#", ":" or a space, filtered by extension or shape, or dropped; a token that cannot be a
// repo-relative path is reported by buildsOnFindings, never skipped.
function buildsPaths(text) {
  const out = [];
  for (const { text: span } of codeSpans(text)) {
    const p = span.replace(/^ +| +$/g, "").replace(/^\.\//, "");
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
// The value of a "Files:" or "Builds on:" line, as written: the text after the label's colon, minus the closing bold/italic
// marker of a label that opened with one (`**Files:** x`) and plain spaces at both ends. Nothing inside the value changes, so
// `__none` stays `__none`.
function labelValue(line) {
  const i = line.indexOf(":");
  const v = line.slice(i + 1);
  const closer = /[*_]/.test(line.slice(0, i)) ? v.replace(/^(?:\*{1,3}|_{1,3})(?=[ \t]|$)/, "") : v;
  return closer.replace(/^ +| +$/g, "");
}
// The one validity rule for a normalised token of a "Files:" or "Builds on:" line: a token that is not an exact repo-relative
// path (empty, absolute, a leading "./" left after the one removed, an empty, "." or ".." segment, a trailing "/") is a plan
// problem, never cleaned up further: every comparison and the commit-tree lookup use the token byte for byte.
// (a control character, a code point below 0x20, 0x7f to 0x9f, or whitespace other than U+0020, makes it invalid too: it never
// reaches Git; only plain spaces at the ends were removed, so a tab at either end is caught here)
const CTRL_OR_SPACE_RE = /[\x00-\x1f\x7f-\x9f]|[^\S ]/;
const badRepoPath = (p) => p === "" || CTRL_OR_SPACE_RE.test(p) || p.startsWith("/") || p.endsWith("/") || p.startsWith("./") || p.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
// the backticked paths of a step's "Files:" lines
const filesLinePaths = (filesLines) => [...new Set(filesLines.flatMap((l) => buildsPaths(l)))];
function stepMeta(body) {
  const depends = new Set();
  const unparsed = [];
  const lines = [];
  const filesLines = [];
  const filesUnparsed = [];
  let inFiles = false;
  let sawDepends = false;
  let repo = null;
  // "Builds on:": null without the line, else the repo-relative paths it cites ([] for "nothing (new)")
  let buildsOn = null;
  const buildsUnparsed = [];
  let sawNothing = false;
  let inBuilds = false;
  for (const line of body) {
    const bare = bareLine(line);
    const bm = bare.match(BUILDS_RE);
    if (bm) {
      inBuilds = true;
      inFiles = false;
      lines.push(line);
      buildsOn ??= [];
      const cited = buildsPaths(line.replace(/^[^:]*:/, ""));
      buildsOn.push(...cited.filter((p) => !buildsOn.includes(p)));
      const bv = labelValue(line);
      if (!cited.length && NOTHING_NEW_RE.test(bv)) sawNothing = true;
      else if (!cited.length && bv) buildsUnparsed.push(bv);
      continue;
    }
    if (inBuilds && spansOnly(line)) {
      lines.push(line);
      const cited = buildsPaths(line);
      buildsOn.push(...cited.filter((p) => !buildsOn.includes(p)));
      continue;
    }
    inBuilds = false;
    const rm = bare.match(REPO_LINE_RE);
    if (rm && repo === null) {
      inFiles = false;
      lines.push(line);
      repo = line.replace(/^[^:]*:/, "").replace(/[`*]/g, "").trim().split(/[\s,;]+/)[0] ?? "";
      continue;
    }
    const dm = bare.match(DEPENDS_RE);
    if (dm) {
      sawDepends = true;
      inFiles = false;
      lines.push(line);
      const v = dm[1].replace(/\([^)]*\)/g, " ").trim();
      if (/^(none|nothing|n\/a|-|—|–)?\.?$/i.test(v)) continue;
      const refs = /\d/.test(v) ? parseStepRefs(v.replace(/\bsteps?\b/gi, " ")) : [];
      if (refs.length) refs.forEach((n) => depends.add(n));
      else unparsed.push(dm[1].trim());
      continue;
    }
    if (FILES_RE.test(bare)) {
      inFiles = true;
      lines.push(line);
      filesLines.push(line);
      const fv = labelValue(line);
      if (!buildsPaths(fv).length && !NO_FILES_RE.test(fv)) filesUnparsed.push(fv);
      continue;
    }
    if (inFiles && spansOnly(line)) {
      lines.push(line);
      filesLines.push(line);
    } else inFiles = false;
  }
  if (buildsOn !== null && !buildsOn.length && !sawNothing && !buildsUnparsed.length) buildsUnparsed.push("");
  return { depends: sawDepends ? [...depends].sort((a, b) => a - b) : null, unparsed, lines, filesLines, filesUnparsed, repo, buildsOn, buildsUnparsed };
}

// Dependency cycles among plan steps, each named as "step a -> step b -> step a".
function dependencyCycles(steps) {
  const deps = new Map(steps.map((s) => [s.n, s.depends ?? []]));
  const state = new Map();
  const stack = [];
  const cycles = [];
  const seen = new Set();
  const visit = (n) => {
    state.set(n, "open");
    stack.push(n);
    for (const d of deps.get(n) ?? []) {
      if (!deps.has(d)) continue; // unknown steps are reported separately
      if (state.get(d) === "open") {
        const cyc = [...stack.slice(stack.indexOf(d)), d];
        const key = [...new Set(cyc)].sort((a, b) => a - b).join(",");
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cyc.map((x) => `step ${x}`).join(" -> "));
        }
      } else if (!state.has(d)) visit(d);
    }
    stack.pop();
    state.set(n, "closed");
  };
  for (const s of steps) if (!state.has(s.n)) visit(s.n);
  return cycles;
}

// "5.1 (refusals), 8", "5.3–5.6, 7", "9.3–9.8" -> top-level step numbers
function parseStepRefs(cell) {
  const s = cell.replace(/\([^)]*\)/g, " ");
  const set = new Set();
  const re = /(\d+)(?:\.\d+)*(?:\s*[–—-]\s*(\d+)(?:\.\d+)*)?/g;
  for (let m; (m = re.exec(s)); ) {
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    for (let k = Math.min(a, b); k <= Math.max(a, b); k++) set.add(k);
  }
  return [...set].sort((x, y) => x - y);
}

function rawTableRow(rawLine, visibleLine) {
  const firstPipe = rawLine.indexOf("|");
  if (firstPipe < 0) return rawLine;
  const end = visibleLine.trimEnd().endsWith("|") ? rawLine.lastIndexOf("|") + 1 : rawLine.length;
  return rawLine.slice(firstPipe, Math.max(firstPipe, end));
}

function parseAcTable(lines) {
  const rawLines = lines?.[RAW_LINES];
  const rows = [];
  for (let i = 0; i < (lines?.length ?? 0); i++) {
    const line = lines[i];
    if (!/^\s*\|/.test(line)) continue;
    const cells = splitRow(line);
    if (cells.length < 3 || /^:?-{2,}:?$/.test(cells[0]) || /^ac$/i.test(cells[0])) continue;
    const id = cells[0].replace(/[`*]/g, "").trim().match(/^AC-?\d+/i)?.[0];
    if (!id) continue;
    const rawLine = rawLines?.[i];
    const verifiedRaw = rawLine !== undefined && rawLine !== line ? (splitRow(rawTableRow(rawLine, line))[2] ?? cells[2]) : cells[2];
    rows.push({ ac: id.toUpperCase(), delivering: cells[1], verified: cells[2], verifiedRaw });
  }
  return rows;
}

const POLARITY_TAG_RE = /\[(required-behavior|forbidden-behavior|state-preservation)\]/g;

function unescapedTextRuns(cell, references) {
  const src = String(cell ?? "").replaceAll("\r", LONE_CR);
  const inline = MD_INLINE_UNESCAPED.parseInline(src, { references: { ...(references ?? {}) } })[0];
  const runs = [];
  let cur = "";
  let linkDepth = 0;
  const flush = () => {
    if (cur) {
      runs.push(cur);
      cur = "";
    }
  };
  for (const tok of inline?.children ?? []) {
    if (tok.type === "link_open") {
      flush();
      linkDepth++;
      continue;
    }
    if (tok.type === "link_close") {
      flush();
      if (linkDepth > 0) linkDepth--;
      continue;
    }
    if (linkDepth > 0) continue;
    if (tok.type === "text") {
      cur += tok.content;
    } else {
      flush();
    }
  }
  flush();
  return runs;
}

function parseWitnessPolarities(cell, { aliases = null, references = null } = {}) {
  const repoAliases = aliases?.length ? new Set(aliases) : null;
  const found = [];
  for (const run of unescapedTextRuns(cell, references)) {
    for (const m of run.matchAll(POLARITY_TAG_RE)) {
      const tag = m[1];
      if (repoAliases?.has(tag)) continue;
      const prev = m.index > 0 ? run[m.index - 1] : "";
      const next = m.index + m[0].length < run.length ? run[m.index + m[0].length] : "";
      const prevOk = prev === "" || /\s/u.test(prev) || prev === "]";
      const nextOk = next === "" || /\s/u.test(next) || next === "[" || /^[,;:.]$/.test(next);
      if (!prevOk || !nextOk) continue;
      if (!found.includes(tag)) found.push(tag);
    }
  }
  return found;
}

// spansOf(cell): the Markdown code spans of a line (CommonMark), defined with codeSpans below (Verification obligations)

function programOf(span) {
  for (const tok of span.replace(/^!\s*/, "").split(/\s+/)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) continue; // leading VAR=value
    return tok.replace(/^["']|["']$/g, "");
  }
  return null;
}

// The program a shell one-liner runs first, read the way /bin/sh reads it: quotes, `$(...)` and backticks stay inside
// one word, so `r=$(mktemp -d) && cp ...` is not split at `-d)`. Leading VAR=value words (whatever their value holds),
// `!`, `(`, `{` and the compound keywords are skipped; a command of assignments only hands over to the next command.
// -> the program word with its quotes removed, or null when the line runs none.
function shellFirstProgram(cmd) {
  const tokens = [];
  let word = "", quote = null, depth = 0, tick = false;
  const end = () => { if (word) tokens.push({ word }); word = ""; };
  const text = String(cmd ?? "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { word += c; if (c === "\\" && quote === '"') word += text[++i] ?? ""; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') { quote = c; word += c; continue; }
    if (c === "\\") { word += c + (text[++i] ?? ""); continue; }
    if (c === "$" && text[i + 1] === "(") { depth++; word += "$("; i++; continue; }
    if (c === "`") { tick = !tick; word += c; continue; }
    if (depth > 0) { if (c === "(") depth++; else if (c === ")") depth--; word += c; continue; }
    if (tick) { word += c; continue; }
    if (c === " " || c === "\t") { end(); continue; }
    if ("\n;|&()".includes(c)) { end(); tokens.push({ op: c }); continue; }
    word += c;
  }
  end();
  const skip = new Set(["!", "{", "}", "if", "then", "elif", "else", "while", "until", "do", "time"]);
  let start = true;
  for (const t of tokens) {
    if (t.op) { start = true; continue; }
    if (!start || skip.has(t.word) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t.word)) continue;
    return t.word.replace(/^(["'])(.*)\1$/, "$2");
  }
  return null;
}

// P7: a span is a check when its program resolves under the user's login PATH.
function resolves(span, pathEnv, repo, commandCache) {
  let prog = programOf(span);
  if (!prog || prog.startsWith("-")) return false;
  if (prog.startsWith("~/")) prog = path.join(os.homedir(), prog.slice(2));
  if (prog.includes("/")) {
    const abs = path.isAbsolute(prog) ? prog : path.join(repo, prog);
    try {
      fs.accessSync(abs, fs.constants.X_OK);
      return fs.statSync(abs).isFile();
    } catch {
      return false;
    }
  }
  if (commandCache?.has(prog)) return commandCache.get(prog);
  const r = spawnSync("/bin/sh", ["-c", 'command -v "$1" >/dev/null 2>&1', "sh", prog], { env: { PATH: pathEnv, HOME: os.homedir() } });
  const found = r.status === 0;
  if (!r.error && r.status !== null) commandCache?.set(prog, found);
  return found;
}

// A program that cannot fail (or says nothing) is never taken as an AC's check.
const TRIVIAL_PROGRAMS = new Set(["true", ":", "echo", "printf", "exit"]);
const isTrivial = (span) => TRIVIAL_PROGRAMS.has(path.basename(programOf(span) ?? ""));

// The first backticked span whose program resolves on the login PATH, skipping trivial programs.
// `alsoResolving` lists the other resolving spans so the plan lint can say which one was picked.
function pickCheck(cell, pathEnv, repo, commandCache, bound = null) {
  // a program that is a bound property file resolves: the harness places it before the check runs and compares its digest
  const isBound = (sp) => Boolean(bound?.has(String(programOf(sp) ?? "").replace(/^\.\//, "")));
  // cell: a table cell's text, or the code spans markdown-it read from a list item
  const resolving = (Array.isArray(cell) ? cell : spansOf(cell)).filter((sp) => !isTrivial(sp) && (isBound(sp) || resolves(sp, pathEnv, repo, commandCache)));
  return { check: resolving[0] ?? null, alsoResolving: resolving.slice(1) };
}

// ---------- plan lint (warnings, never refusals) ----------
// A check that cannot fail, or cannot tell this AC's behaviour from the rest of the suite, proves
// nothing about the AC. These are surfaced to the user at create time and in the spec-flow preview.
const SUITE_RUNNERS = [
  /^(?:uv run |poetry run |python -m |npx |pnpm exec |yarn |bunx )?(?:pytest|py\.test|jest|vitest|mocha|tox|nox)$/,
  /^(?:npm|pnpm|yarn|bun)(?: run)? test$/,
  /^go test(?: \.\/\.\.\.)?$/,
  /^cargo test$/,
  /^(?:mvn|\.\/mvnw)(?: -q)? test$/,
  /^(?:gradle|\.\/gradlew) test$/,
  /^make (?:test|check)$/,
  /^(?:rspec|bundle exec rspec|phpunit|vendor\/bin\/phpunit|dotnet test|swift test|mix test)$/,
];
const stripFlags = (span) =>
  span.replace(/^!\s*/, "").split(/\s+/).filter((t) => t && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) && !/^-(?:q|v|x|s|-quiet|-verbose|-silent)$/.test(t)).join(" ");

export function lintCheck(label, span, pathEnv, repo, commandCache) {
  const out = [];
  const bare = stripFlags(span);
  if (SUITE_RUNNERS.some((re) => re.test(bare)))
    out.push(`${label}: \`${span}\` runs a whole test suite with no file, test id or -k/-t/--grep selector, so it cannot show that this AC's behaviour exists (any passing suite passes it)`);
  if (/^(?:test|\[)\s+-[efdsx]\s/.test(bare) || /^ls(?:\s|$)/.test(bare))
    out.push(`${label}: \`${span}\` only checks that a file exists, not what it does`);
  const inverted = /^\s*!/.test(span);
  const prog = path.basename(programOf(span) ?? "");
  if (!inverted && (prog === "grep" || prog === "rg" || prog === "egrep")) {
    const r = spawnSync("/bin/sh", ["-c", span], { cwd: repo, env: { PATH: pathEnv, HOME: os.homedir() }, timeout: 10000, stdio: "ignore" });
    // This lint executes the check, which can change what the shell would find on PATH.
    commandCache?.clear();
    if (r.status === 0) out.push(`${label}: \`${span}\` already passes on the current code, so it cannot show the change happened`);
  }
  return out;
}

// A test check's executed count is read from the lane's log: a runner's JSON report on stdout is counted there (Jest/Vitest,
// Playwright, go test -json, pytest), and so is its human summary. A report written to a file, or stdout redirected away,
// leaves the log with no count, and the check is rejected as "unknown" after the lanes have run. -> where the report goes
// (a string) when the command's only report leaves the log, else null. A `tee` or `cat` keeps it in the log; so does a
// reporter that prints (default, spec, tap, dot, ...) beside a file one. Flags are read from the command as written.
const FILE_ONLY_REPORTERS = new Set(["json", "junit", "html", "blob", "jest-junit"]);
export function reportLeavesLog(span) {
  const raw = String(span ?? "");
  if (/(?:^|[\s|;&(])(?:tee|cat)(?:\s|$)/.test(raw)) return null;
  const unquote = (v) => v.replace(/^(['"])(.*)\1$/, "$2");
  const flagValues = (re) => [...raw.matchAll(re)].map((m) => unquote(m[1]));
  const reporters = flagValues(/(?:^|\s)--(?:reporters?|test-reporter)(?:=|\s+)(\S+)/g);
  const printing = reporters.filter((r) => !FILE_ONLY_REPORTERS.has(r));
  // node --test: each --test-reporter has a --test-reporter-destination; stdout and stderr stay in the log
  const destinations = flagValues(/(?:^|\s)--test-reporter-destination(?:=|\s+)(\S+)/g);
  const fileDestinations = destinations.filter((d) => !/^(?:stdout|stderr)$/.test(d));
  if (fileDestinations.length && reporters.length <= fileDestinations.length) return `--test-reporter-destination ${fileDestinations[0]}`;
  const outputFile = flagValues(/(?:^|\s)--(?:outputFile|output-file|json-report-file)(?:=|\s+)(\S+)/g)[0];
  if (outputFile && !printing.length) return `an output-file flag (${outputFile})`;
  // a redirect of stdout (`> f`, `>> f`, `1> f`, `&> f`); quoted text is not a redirect, and 2>&1 or >&2 is not one
  const bare = raw.replace(/'[^']*'|"[^"]*"/g, " ");
  const redirect = bare.match(/(?:^|[\s;|(])(?:1?>>?|&>>?)\s*(?!&)([^\s&|;<>()]+)/);
  if (redirect && !printing.length) return `a redirect (> ${redirect[1]})`;
  return null;
}

// ---------- pins (the behaviours the plan says a test must pin; the wave gate checks them) ----------
// "## Pins" lists, per AC, the observable behaviours a test must pin, one per bullet, with ids P-<ac number>.<n>:
//   - P-3.1 dead-letters a row after exactly 10 failed publishes
// or says why the AC gets no test:
//   - AC-7: no test: refactor — pure rename, behaviour unchanged        (kind: refactor | absence | docs)
// The pin id carries its AC, so no heading is needed (### lines are ignored). An indented line continues the pin
// above it. The plan's "Fails today because" prose was never parsed; this is the part of it code can hold a lane to.
const NO_TEST_KINDS = ["refactor", "absence", "docs"];
// Property pins ("P-3.1 [property: model] <rule>"): a checker decides the rule within bounds the plan approved. The
// files that define success are bound by digest under "## Property files"; the model body is listed `unbound`.
export const PROPERTY_KINDS = ["model"];
const acNum = (ac) => Number(String(ac).replace(/\D/g, ""));
function parsePins(lines) {
  const pins = [];
  const noTest = [];
  const warnings = [];
  const marked = []; // ids of pins with the property marker directly after the id, of any kind (an unsupported kind too)
  let last = null;
  for (const line of lines) {
    const pm = stripListMarker(line).match(/^\s*[*_`]*\s*(P-[\w.]+)[*_`]*\s*[:—–-]?\s*([^\n]*)$/i);
    if (pm) {
      last = null;
      const id = pm[1].toUpperCase().replace(/\.+$/, "");
      const im = id.match(/^P-(\d+)\.(\d+)$/);
      let text = pm[2].replace(/^[*_`\s]+/, "").trim();
      // a property pin: "P-3.1 [property: model] <the rule>" (PROPERTY_KINDS; another kind is an ordinary pin)
      let property = null;
      const km = text.match(/^\[\s*property\s*:\s*([\w-]*)\s*\]\s*([^\n]*)$/i);
      if (km && im) {
        marked.push(id);
        text = km[2].trim();
        const kind = km[1].toLowerCase();
        if (PROPERTY_KINDS.includes(kind)) property = { kind, covers: [] };
        else warnings.push(`pins: ${id}: property kind "${km[1]}" is not supported (only ${PROPERTY_KINDS.join(", ")}); it is checked as an ordinary pin`);
      }
      if (!im) warnings.push(`pins: "${line.trim().slice(0, 80)}" is not a pin (ids look like P-<AC number>.<n>, e.g. P-3.1); ignored`);
      else if (!text) warnings.push(`pins: ${id} states no behaviour; ignored`);
      else if (pins.some((p) => p.id === id)) warnings.push(`pins: duplicate pin id ${id} (the first one is kept)`);
      else pins.push((last = { id, n: Number(im[1]), text, ...(property ? { property } : {}) }));
      continue;
    }
    // "Covers: `src/a.ts`, `src/b.ts`" under a pin: the production files a property pin's rule is about
    const cm = last && line.match(/^\s+[*_]*covers[*_]*\s*:\s*([^\n]*)$/i);
    if (cm) {
      const files = spansOf(cm[1]).map((f) => f.replace(/^\.\//, ""));
      if (!last.property) warnings.push(`pins: ${last.id}: "Covers:" belongs to a property pin; ignored`);
      else if (!files.length) warnings.push(`pins: ${last.id}: "Covers:" names no backticked path`);
      else last.property.covers.push(...files);
      continue;
    }
    const nm = stripListMarker(line).match(/^\s*[*_`]*\s*(AC-?\d+)[*_`]*\s*:\s*[*_`]*no\s+tests?[*_`]*\s*:?\s*([^\n]*)$/i);
    if (nm) {
      last = null;
      const km = nm[2].match(/^[*_`]*([a-z]+)[*_`]*\s*(?:[—–:-]+\s*(.*))?$/i);
      const kind = km?.[1].toLowerCase() ?? null;
      const ac = `AC-${acNum(nm[1])}`;
      if (!kind || !NO_TEST_KINDS.includes(kind)) warnings.push(`pins: ${ac}: "no test:" needs a kind of ${NO_TEST_KINDS.join(" | ")} and a reason (got "${nm[2].trim().slice(0, 60)}"); the AC counts as unpinned`);
      else if (noTest.some((x) => x.n === acNum(nm[1]))) warnings.push(`pins: ${ac} has two "no test:" lines (the first one is kept)`);
      else noTest.push({ n: acNum(nm[1]), kind, reason: (km[2] ?? "").trim() });
      continue;
    }
    if (last && line.trim() && /^\s+\S/.test(line) && listItemText(line) === null) last.text += ` ${line.trim()}`;
    else last = null;
  }
  return { pins, noTest, warnings, marked };
}

// "## Property files": one bullet per file, the pin id, a backticked repo-relative path, then sha256:<hex> (bound: it
// defines success and is compared before the check runs) or `unbound` (the model body: placed, watched for change, not
// compared). Returns {byPin: Map(id -> [{path, sha256|null}]), problems}.
const PLAIN_REL = (p) => Boolean(p) && !p.startsWith("/") && !p.includes("\0") && !p.split("/").some((x) => !x || x === "." || x === "..");
export function parsePropertyFiles(lines) {
  const byPin = new Map();
  const problems = [];
  for (const { text: b } of lines?.items ?? itemsOf(lines)) {
    const m = b.match(/^[*_`\s]*(P-\d+\.\d+)[*_`]*\s+`([^`]+)`\s+(?:sha256:([0-9a-fA-F]{64})|(unbound))\s*$/i);
    if (!m) {
      problems.push(`"## Property files": "${b.slice(0, 100)}" is not \`P-<ac>.<n> \`path\` sha256:<64 hex>\` or \`... unbound\``);
      continue;
    }
    const id = m[1].toUpperCase();
    const file = m[2].trim().replace(/^\.\//, "");
    if (!PLAIN_REL(file)) {
      problems.push(`"## Property files": ${id}: \`${file}\` is not a plain path relative to the repo root`);
      continue;
    }
    const list = byPin.get(id) ?? [];
    if (list.some((f) => f.path === file)) problems.push(`"## Property files": ${id}: \`${file}\` is listed twice`);
    else list.push({ path: file, sha256: m[3] ? m[3].toLowerCase() : null });
    byPin.set(id, list);
  }
  return { byPin, problems };
}

// The property pins of an AC, and what a runner needs to check them: the pins whose outcome lines it reads and the bound
// files it compares first (every pin's, once per path).
export const propertyPins = (s, ac) => ((s.acs ?? []).find((a) => a.ac === ac)?.pins ?? []).filter((p) => p.property);
export function checkProperty(s, ac) {
  const pins = propertyPins(s, ac);
  if (!pins.length) return null;
  const files = [];
  for (const p of pins) for (const f of p.property.files ?? []) if (f.sha256 && !files.some((x) => x.path === f.path)) files.push({ path: f.path, sha256: f.sha256 });
  return { pins: pins.map((p) => p.id), files };
}
// Where a plan's model files are drafted: .claude/specs/<slug>.model/ beside <slug>.plan.md, mirroring repo paths (a
// workspace plan may put a repo's files under <alias>/ there). From the file name itself, not slugOf (which lowercases
// and cuts).
export const propertyModelDir = (planPath) => path.join(path.dirname(planPath), `${path.basename(planPath).replace(/\.plan\.md$|\.md$/i, "")}.model`);
export function propertySource(planPath, alias, rel) {
  const dir = propertyModelDir(planPath);
  const tagged = alias ? path.join(dir, alias, rel) : null;
  return tagged && fs.existsSync(tagged) ? tagged : path.join(dir, rel);
}

// Does a check command run tests? It names a test runner, or a file the test-path matcher takes for a test.
const TEST_PROGRAM_RE = /(?:^|[\s/])(?:pytest|py\.test|jest|vitest|mocha|ava|jasmine|tox|nox|rspec|phpunit|pest|ctest|behave|playwright|cypress)(?:\s|$)/;
const TEST_SUBCOMMAND_RE =
  /(?:^|\s)(?:(?:go|cargo|dotnet|swift|mix|deno|bun|flutter|dart|zig)\s+test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test[\w:.-]*|(?:make|just)\s+(?:test|check)[\w:.-]*|(?:gradle|\.\/gradlew|mvn|\.\/mvnw)\s.*\btest\b|node\s+(?:\S+\s+)*--test|python[\d.]*\s+-m\s+(?:pytest|unittest))(?:\s|$)/;
export function runsTests(cmd, testGlobs = []) {
  const bare = String(cmd ?? "").replace(/^!\s*/, "");
  if (TEST_PROGRAM_RE.test(bare) || TEST_SUBCOMMAND_RE.test(bare)) return true;
  return bare.split(/\s+/).some((tok) => {
    const p = tok.replace(/^["']|["']$/g, "").split("::")[0].replace(/^\.\//, "");
    return Boolean(p) && !p.startsWith("-") && isTestPath(p, testGlobs);
  });
}

// ---------- multi-repo plans ----------
// A plan that changes several repos of a workspace lists their aliases under "## Repos" (one bullet each, the alias
// first: "- `api` — the backend"); the paths come from the workspace marker (server/workspace.mjs), never from the
// plan. Each step names its repo ("Repo: api"); a check or a path glob names one with an [alias] tag on its line
// or table cell ("[web] `npm run e2e`"; a glob may also be written "api:src/golden/**"). A plan without the section
// changes one repo, as plans always did.
export const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function planRuntimePins(text) {
  const secs = sections(text);
  const ids = new Set(parseAcTable(sectionByPrefix(secs, (key) => key.includes("ac trace")) ?? []).map((row) => acNum(row.ac)));
  return parsePins(sectionByPrefix(secs, (key) => /^pins\b/.test(key)) ?? []).pins.filter((pin) => ids.has(pin.n));
}

export function planRepos(text) {
  const lines = sectionByPrefix(sections(String(text ?? "")), (k) => /^repos\b/.test(k));
  if (!lines) return null;
  const aliases = [];
  const problems = [];
  for (const { text: b } of lines.items ?? itemsOf(lines)) {
    const a = b.replace(/\*/g, "").trim().replace(/^`([^`]+)`.*$/, "$1").split(/[\s:—–,]+/)[0];
    if (!ALIAS_RE.test(a)) problems.push(`"## Repos": "${b.slice(0, 60)}" does not start with a repo alias (letters, digits, . _ -)`);
    else if (aliases.includes(a)) problems.push(`"## Repos": ${a} is listed twice`);
    else aliases.push(a);
  }
  if (!aliases.length) problems.push('"## Repos" lists no repo alias');
  return { aliases, problems };
}
// the [alias] tag of a line or cell, if it names one of the plan's repos
const repoTagOf = (text, aliases) => {
  for (const m of String(text ?? "").matchAll(/\[([A-Za-z0-9][A-Za-z0-9._-]*)\]/g)) if (aliases.includes(m[1])) return m[1];
  return null;
};
// A check of a multi-repo plan carries its repo as a leading assignment, `SR_REPO=api npm test`: one stored command
// string names the check everywhere (dedupe, baselines, hand-overs compare commands), the runners run it in that repo,
// and programOf / the lint / lane-iter's check inputs skip the leading assignment like any other.
export const SR_REPO_RE = /^SR_REPO=([A-Za-z0-9][A-Za-z0-9._-]*)\s+/;
export const checkRepo = (cmd) => String(cmd ?? "").match(SR_REPO_RE)?.[1] ?? null;
const withRepo = (alias, cmd) => (alias ? `SR_REPO=${alias} ${cmd}` : cmd);

// "Builds on:" (PD-12): a path a step cites must be in the tree of the base commit of its repo, or declared by a step it
// depends on (directly or through others) in the same repo; the working directory and the files of steps it does not
// depend on do not count. A step with no "Builds on:" line is a warning. `where(alias)` -> [repo directory, base commit].
function buildsOnFindings(steps, where, multi, problems, warnings) {
  const byNumber = new Map(steps.map((s) => [s.n, s]));
  // exact lookup: Git is asked for literally this path (no pathspec magic) and the entry it returns must have this very path
  const inTree = (dir, commit, p) => {
    const r = spawnSync("git", ["-C", dir, "ls-tree", "-z", "--full-tree", commit, "--", p], { encoding: "utf8", env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" } });
    return r.status === 0 && r.stdout.split("\0").some((e) => e.slice(e.indexOf("\t") + 1) === p && e.includes("\t"));
  };
  // control characters printed escaped, so a plan problem is always plain text
  const esc = (t) => String(t).replace(/[\x00-\x1f\x7f-\x9f]|[^\S ]/g, (c) => (c.charCodeAt(0) < 256 ? `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
  const invalid = (n, label, p) => `step ${n}: "${label}" cites \`${esc(p)}\`, which is not a repo-relative path (empty, absolute, or with a "..", "." or empty segment, a leading "./" or a trailing "/")`;
  for (const s of steps) {
    // warnings, not problems: plans written before this rule name files without backticks or with a directory and must still
    // build; such a token declares nothing and satisfies no citation
    for (const p of s.files_line) if (badRepoPath(p)) warnings.push(invalid(s.n, "Files", p));
    for (const u of s.files_unparsed) warnings.push(`step ${s.n}: "Files: ${esc(u.slice(0, 80))}" names no backticked path and is not "none" or "nothing (new)", so the step declares no file`);
    if (s.builds_on === null) {
      warnings.push(`step ${s.n}: no "Builds on:" line (backticked repo-relative paths, or "nothing (new)"), so what the step needs from the base is not checked`);
      continue;
    }
    for (const u of s.builds_unparsed) problems.push(`step ${s.n}: "Builds on: ${esc(u.slice(0, 80))}" names no backticked path and is not "nothing (new)"`);
    const valid = [];
    for (const p of s.builds_on) {
      if (badRepoPath(p)) problems.push(invalid(s.n, "Builds on", p));
      else valid.push(p);
    }
    const [dir, commit] = where(multi ? s.repo : null);
    if (!dir || !commit || !valid.length) continue;
    const declaredBefore = new Set();
    const seen = new Set([s.n]);
    const queue = [...(s.depends ?? [])];
    while (queue.length) {
      const n = queue.shift();
      if (seen.has(n)) continue;
      seen.add(n);
      const dep = byNumber.get(n);
      if (!dep) continue;
      if (!multi || dep.repo === s.repo) for (const f of dep.files_line) declaredBefore.add(f);
      queue.push(...(dep.depends ?? []));
    }
    for (const p of valid)
      if (!declaredBefore.has(p) && !inTree(dir, commit, p))
        problems.push(`step ${s.n}: "Builds on" cites ${p}, which is not in ${multi ? `repo ${s.repo}'s ` : "the "}base commit ${commit} and is not declared in the Files of a step it depends on`);
  }
}

// PD-12, the plan preview's base commit of a repo: the tip of the recipe's base_branch when the repo has a readable recipe,
// else the checked-out commit. -> {commit, source}; commit is null when it cannot be found (source says why).
export function previewBase(repo) {
  const rev = (ref) => {
    const r = spawnSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  let branch = null;
  try {
    const loaded = loadRecipe(repo);
    if (loaded.exists && loaded.recipe && typeof loaded.recipe.base_branch === "string" && loaded.recipe.base_branch.trim()) branch = loaded.recipe.base_branch;
  } catch { /* no readable recipe */ }
  if (branch === null) return { commit: rev("HEAD^{commit}"), source: "checked-out commit (the repo has no readable environment recipe)" };
  const tip = rev(`refs/heads/${branch}^{commit}`);
  return tip ? { commit: tip, source: `tip of the recipe's base_branch ${branch}` } : { commit: null, source: `the recipe's base_branch ${branch} is not a branch of the repo` };
}

// P7/P13: tasks are top-level steps; an AC delivered by exactly one step is that task's local check,
// every other AC check is a merge check. `ws` ({repos: {alias: absolute path}}) parses a multi-repo plan ("## Repos"):
// each step is bound to its repo, each check resolved, linted and run in its repo; `repo` is then unused.
// `base` is the commit "Builds on:" paths are checked in (PD-12): a commit for a single-repo plan, {alias: commit} for a
// multi-repo plan. Without it the rule is not applied (a caller with no repo to look in).
export function findingCheckReplacementMatches(original, baseline, fixed, source) {
  if (!original || !baseline || !fixed || !source || baseline.outcome !== "verified" ||
      !["verified", "contradicted"].includes(fixed.outcome)) return false;
  return original.claim === baseline.claim && baseline.claim === fixed.claim &&
    baseline.service === fixed.service && isDeepStrictEqual(baseline.argv, fixed.argv) &&
    baseline.expected !== fixed.expected && original.environment_sha256 === baseline.environment_sha256 &&
    baseline.environment_sha256 === fixed.environment_sha256 && isDeepStrictEqual(original.source, baseline.source) &&
    isDeepStrictEqual(fixed.source, source) && !isDeepStrictEqual(baseline.source, fixed.source);
}

export function reproSuccessorProblem(original, successor) {
  if (!successor || original.id === successor.id || successor.status !== "verified") {
    return "successor must be a distinct verified reproduction";
  }
  if (successor.repo !== original.repo || !original.reviewed_sha ||
      successor.verified_on?.sha !== original.reviewed_sha) {
    return "successor must be verified on the original reviewed source and repo";
  }
  return null;
}

export function knownIssuePresent(text, id) {
  return String(text ?? "").split("\n").some((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return cells[0] === "" && cells[1] === id && cells.length >= 4 && cells.at(-1) === "";
  });
}

export function parsePlan(text, pathEnv, repo, ws = null, base = null) {
  // The login PATH is fixed for this parse. Explicit paths still resolve against each check's repo.
  const commandCache = new Map();
  const secs = sections(text);
  const steps = parseSteps(sectionByPrefix(secs, (k) => k.startsWith("steps")) ?? []);
  const rows = parseAcTable(sectionByPrefix(secs, (k) => k.includes("ac trace")) ?? []);
  const problems = [];
  if (!steps.length) problems.push("plan has no numbered top-level steps under '## Steps'");
  if (!rows.length) problems.push("plan has no AC trace table (| AC | Delivering step | Verified by |)");
  const stepNums = new Set(steps.map((s) => s.n));
  const acs = [];
  const warnings = [];
  const declaredAcceptance = steps.some((step) => Object.keys(step.acceptance).length > 0);
  for (const step of steps) {
    const { acceptance_condition, falsifying_example, failure_invariant, failure_sweep } = step.acceptance;
    if (declaredAcceptance && (!acceptance_condition || !falsifying_example)) {
      warnings.push(`step ${step.n}: give one Acceptance condition and its Falsifying example`);
    }
    if (Object.hasOwn(step.acceptance, "failure_invariant") || Object.hasOwn(step.acceptance, "failure_sweep")) {
      if (!failure_invariant || !failure_sweep || !spansOf(failure_sweep).length) {
        warnings.push(`step ${step.n}: give the Failure invariant and a backticked Failure sweep command`);
      }
    }
  }
  // a multi-repo plan: the aliases it declares, and where each one is (ws.repos)
  const declared = planRepos(text);
  let aliases = null;
  if (declared && !ws) problems.push('the plan declares "## Repos" (several repos): run it with a workspace (create_impl_run workspace=...), not a single repo');
  else if (ws && !declared) problems.push('the plan has no "## Repos" section: a workspace run needs the aliases of the repos it changes (or run it with repo=...)');
  else if (declared) {
    problems.push(...declared.problems);
    aliases = declared.aliases.filter((a) => Object.hasOwn(ws.repos ?? {}, a));
    for (const a of declared.aliases.filter((x) => !aliases.includes(x))) problems.push(`"## Repos": ${a} is not a repo of the workspace (known: ${Object.keys(ws.repos ?? {}).sort().join(", ") || "none"})`);
    for (const s of steps) {
      if (!s.repo) problems.push(`step ${s.n}: no "Repo: <alias>" line (a multi-repo plan binds every step to one repo: ${declared.aliases.join(", ")})`);
      else if (!declared.aliases.includes(s.repo)) problems.push(`step ${s.n}: "Repo: ${s.repo}" is not listed under "## Repos" (${declared.aliases.join(", ")})`);
    }
  }
  const pathOf = (alias) => (aliases ? ws.repos[alias] : repo);
  // the repo a check runs in: its [alias] tag, else the one repo its delivering steps share, else the plan's only repo
  const homeOf = (label, cell, refs) => {
    if (!aliases) return null;
    const tag = repoTagOf(cell, declared.aliases);
    if (tag) return tag;
    const via = uniqArr(refs.map((n) => steps.find((s) => s.n === n)?.repo).filter(Boolean));
    if (via.length === 1) return via[0];
    if (declared.aliases.length === 1) return declared.aliases[0];
    problems.push(`${label}: its check needs an [alias] tag naming the repo it runs in (${via.length ? `its steps change ${via.join(", ")}` : `the plan has ${declared.aliases.join(", ")}`})`);
    return null;
  };
  const usable = (alias) => !aliases || (alias && aliases.includes(alias));
  // property pins: the files each one binds (or lists unbound), parsed before the checks so a bound runner resolves
  const propFiles = parsePropertyFiles(sectionByPrefix(secs, (k) => /^property files\b/.test(k)));
  problems.push(...propFiles.problems);
  const propertyIds = new Set(parsePins(sectionByPrefix(secs, (k) => /^pins\b/.test(k)) ?? []).pins.filter((p) => p.property).map((p) => p.id));
  const boundPaths = new Set([...propFiles.byPin].filter(([id]) => propertyIds.has(id)).flatMap(([, fs]) => fs).filter((f) => f.sha256).map((f) => f.path));
  for (const file of boundPaths) {
    const digests = uniqArr([...propFiles.byPin.values()].flat().filter((f) => f.path === file).map((f) => f.sha256 ?? "unbound"));
    if (digests.length > 1) problems.push(`"## Property files": \`${file}\` is listed with different digests (${digests.map((d) => d.slice(0, 12)).join(", ")})`);
  }
  const acPolarities = new Map();
  const oracleAcRows = [];
  for (const r of rows) {
    const refs = parseStepRefs(r.delivering);
    const home = homeOf(r.ac, r.verified, refs);
    const where = usable(home) ? pathOf(home) : null;
    const { check, alsoResolving } = where ? pickCheck(r.verified, pathEnv, where, commandCache, boundPaths) : { check: null, alsoResolving: [] };
    if (alsoResolving.length) warnings.push(`${r.ac}: several runnable commands in "verified by"; using \`${check}\`, ignoring ${alsoResolving.map((x) => `\`${x}\``).join(", ")}`);
    if (spansOf(r.verified).some(isTrivial)) warnings.push(`${r.ac}: a trivial command (true/echo/exit) in "verified by" was skipped`);
    if (check) warnings.push(...lintCheck(r.ac, check, pathEnv, where, commandCache));
    const leaves = check && /\[(?:behavioral_test|regression_check)\]/.test(r.verified) ? reportLeavesLog(check) : null;
    if (leaves) warnings.push(`${r.ac}: \`${check}\` sends its test report away from the log (${leaves}); the harness counts executed tests from the log, so the check will be rejected as having no count. Print the report to stdout (a JSON report on stdout is counted), keep a printing reporter beside the file, or tag the check [static_assertion] if it runs no tests`);
    if (check && aliases && /(^|[\s=])\.\.\//.test(check)) warnings.push(`${r.ac}: \`${check}\` reaches outside its repo (../): that works only at the merge, where the repos sit side by side; a lane runs it in its own worktree. Use $SPEC_RALPH_WS (the merged workspace) for a path in another repo`);
    if (!check && where) problems.push(`${r.ac}: no runnable check in "verified by" (first backticked span whose program resolves on the login PATH): ${r.verified.slice(0, 140)}`);
    const missing = refs.filter((n) => !stepNums.has(n));
    if (missing.length) problems.push(`${r.ac}: delivering step(s) ${missing.join(", ")} not found in Steps`);
    // a check of a multi-repo plan is local only when it runs in the repo of the one step that delivers it: a lane has
    // its own repo's worktree and nothing else
    const stepRepo = refs.length === 1 ? steps.find((s) => s.n === refs[0])?.repo : null;
    const local = refs.length === 1 && check !== null && (!aliases || home === stepRepo);
    const polarities = parseWitnessPolarities(r.verifiedRaw ?? r.verified, { aliases: declared?.aliases, references: secs[REF_DEFS] });
    if (polarities.length) {
      const acKey = acNum(r.ac);
      let entry = acPolarities.get(acKey);
      if (!entry) acPolarities.set(acKey, (entry = { ac: r.ac, tags: new Set() }));
      for (const tag of polarities) entry.tags.add(tag);
    }
    const witnessPolarity = polarities.length === 1 ? polarities[0] : polarities.length > 1 ? polarities : undefined;
    oracleAcRows.push({ ac: r.ac, steps: refs, cmd: check ? withRepo(aliases && home, check) : null, spans: spansOf(r.verified) });
    acs.push({
      ac: r.ac,
      steps: refs,
      check: check
        ? {
            cmd: withRepo(aliases && home, check),
            check_kind: /\[behavioral_test\]/.test(r.verified) ? "behavioral_test" : /\[regression_check\]/.test(r.verified) ? "regression_check" : /\[static_assertion\]/.test(r.verified) ? "static_assertion" : undefined,
            behavior: /\[existing\]/.test(r.verified) ? "existing" : /\[new\]/.test(r.verified) ? "new" : undefined,
            ...(witnessPolarity !== undefined ? { witness_polarity: witnessPolarity } : {}),
          }
        : null,
      local,
      ...(aliases && home ? { repo: home } : {}),
    });
  }
  for (const { ac, tags } of acPolarities.values()) {
    if (tags.has("forbidden-behavior") && !tags.has("required-behavior")) {
      warnings.push(`${ac}: carries [forbidden-behavior] without a paired [required-behavior] tag, risking an over-restrictive implementation`);
    }
  }
  // step-order dependencies: route_wave starts a task only once every task it depends on has landed (done and
  // merged into the integration branch, or skipped)
  for (const s of steps) {
    const unknown = (s.depends ?? []).filter((n) => !stepNums.has(n));
    if (unknown.length) problems.push(`step ${s.n}: "Depends on" names step(s) ${unknown.join(", ")}, not found in Steps`);
    for (const u of s.depends_unparsed) warnings.push(`step ${s.n}: "Depends on: ${u.slice(0, 80)}" names no step number; ignored`);
  }
  for (const c of dependencyCycles(steps)) problems.push(`dependency cycle: ${c}`);
  if (base) buildsOnFindings(steps, aliases ? (a) => [ws.repos[a], base?.[a]] : () => [repo, base], aliases !== null, problems, warnings);
  if (steps.length && !steps.some((s) => s.depends !== null))
    warnings.push('the plan has no "Depends on" line at all: routing will use plan order and file overlap only');
  for (const s of steps)
    if (!s.declares_files) warnings.push(`step ${s.n}: declares no file path (backticked, e.g. a "Files:" line), so routing cannot keep it off another lane's files`);
  // Test paths: extra globs for a repo whose tests the conventions miss (server/test-paths.mjs). Backticked globs
  // under "## Test paths"; lane-iter counts a changed file matching one as a test file.
  const testPaths = [];
  // a multi-repo plan's glob belongs to the repo its line's [alias] tag names ("api:<glob>"), else to every repo
  const tagGlob = (line, g) => {
    const bare = g.replace(/^\.\//, "");
    if (!aliases) return bare;
    const m = bare.match(/^([A-Za-z0-9][A-Za-z0-9._-]*):(.+)$/);
    if (m && declared.aliases.includes(m[1])) return bare;
    const tag = repoTagOf(line, declared.aliases);
    return tag ? `${tag}:${bare}` : bare;
  };
  for (const line of sectionByPrefix(secs, (k) => k.startsWith("test paths")) ?? []) for (const g of spansOf(line)) testPaths.push(tagGlob(line, g));
  // Pins: each goes to its AC (acs[].pins). No lane writes a pin's tests first: the wave gate is shown every AC's pins
  // as required coverage and its verify lane looks for a test on the merged head for each.
  // A plan without the section builds as it always did.
  const pinLines = sectionByPrefix(secs, (k) => /^pins\b/.test(k));
  const parsedPins = parsePins(pinLines ?? []);
  warnings.push(...parsedPins.warnings);
  const pins = [];
  for (const p of parsedPins.pins) {
    const a = acs.find((x) => acNum(x.ac) === p.n);
    if (!a) {
      warnings.push(`pins: ${p.id} names AC-${p.n}, which is not in the AC trace table; ignored`);
      continue;
    }
    const files = propFiles.byPin.get(p.id) ?? [];
    let property;
    if (p.property) {
      if (!files.some((f) => f.sha256)) problems.push(`pins: ${p.id} is a property pin with no bound file under "## Property files" (the rule, the bounds, the broken configuration and the runner need sha256 digests; only the model body may be unbound)`);
      if (!p.property.covers.length) warnings.push(`pins: ${p.id}: a property pin with no "Covers:" line: the gate cannot tell when a wave changed the code its model describes`);
      property = { kind: p.property.kind, covers: p.property.covers, files };
    } else if (files.length) warnings.push(`"## Property files": ${p.id} is not a property pin (no [property: model] marker); its files are ignored`);
    (a.pins ??= []).push({ id: p.id, text: p.text, ...(property ? { property } : {}) });
    pins.push({ id: p.id, ac: a.ac, text: p.text, ...(property ? { property } : {}) });
  }
  for (const id of propFiles.byPin.keys())
    if (!parsedPins.pins.some((p) => p.id === id)) warnings.push(`"## Property files": ${id} is not a pin under "## Pins"; its files are ignored`);
  // An AC with property pins: its check is the runner, a static assertion (tagged or not), and it must run in the repo
  // the files are bound in. Its pins are credited one by one from the runner's outcome lines (bin/check-delta.mjs).
  for (const a of acs) {
    if (!a.pins?.some((p) => p.property) || !a.check) continue;
    if (!a.check.check_kind) a.check.check_kind = "static_assertion";
    else if (a.check.check_kind !== "static_assertion") warnings.push(`${a.ac}: its check is tagged [${a.check.check_kind}], but a property pin's runner is a [static_assertion]`);
  }
  for (const n of parsedPins.noTest) {
    const a = acs.find((x) => acNum(x.ac) === n.n);
    if (!a) warnings.push(`pins: "AC-${n.n}: no test:" names an AC that is not in the AC trace table; ignored`);
    else if (a.pins?.length) warnings.push(`pins: ${a.ac} has pins and a "no test:" line; the pins count`);
    else a.no_test = { kind: n.kind, reason: n.reason };
  }
  if (pins.length)
    for (const a of acs) {
      if (!a.check) continue;
      const tests = runsTests(a.check.cmd, testPaths);
      if (tests && !a.pins?.length && !a.no_test) warnings.push(`${a.ac}: its check \`${a.check.cmd}\` runs tests, but the AC has no pin and no "no test:" line under "## Pins"`);
      if (!tests && a.pins?.length && !a.pins.every((p) => p.property)) warnings.push(`${a.ac}: it has pins, but its check \`${a.check.cmd}\` runs no test, so the tests written for the pins are not what the check runs`);
    }
  // A step that carries too many pins is one acceptance decision for too many behaviours (orchestration.mjs)
  // A [new] check that names a test file which is absent at base and that no step creates: the runner may skip the
  // file silently (vitest and `encore test` run the files that exist and exit 0), so the check would pass without the
  // change. lane-iter fails such a check at run time (vacuous / missing_tests); this tells the author up front.
  // A step creates a file when its text names the path (as a Files: entry or in backticks); a plan whose steps declare no
  // path at all gives nothing to compare against, so the lint is skipped.
  if (missingNamedTests && steps.some((s) => s.files.length)) {
    const byNumber = new Map(steps.map((step) => [step.n, step]));
    const globsFor = (alias) =>
      testPaths.flatMap((g) => {
        const m = aliases && g.match(/^([A-Za-z0-9._-]+):(.+)$/);
        return m && declared.aliases.includes(m[1]) ? (m[1] === alias ? [m[2]] : []) : [g];
      });
    for (const a of acs) {
      const where = a.check?.behavior === "new" ? pathOf(a.repo) : null;
      if (!where) continue;
      let missing = [];
      try {
        missing = missingNamedTests(where, a.check.cmd, globsFor(a.repo));
      } catch {}
      const available = new Set(a.steps);
      for (const n of available) {
        for (const dependency of byNumber.get(n)?.depends ?? []) available.add(dependency);
      }
      const unplanned = [];
      for (const file of missing) {
        const writers = steps.filter((step) => (!aliases || step.repo === a.repo) &&
          step.files.some((declared) => declared === file || declared.endsWith(`/${file}`) || file.endsWith(`/${declared}`)));
        if (!writers.length) unplanned.push(file);
        else if (a.local && !writers.some((step) => available.has(step.n))) {
          warnings.push(`${a.ac}'s [new] check names ${file}, absent at base. Only step(s) ${writers.map((step) => step.n).join(", ")} declare it, outside delivering step ${a.steps[0]}'s dependencies`);
        }
      }
      if (unplanned.length) {
        const one = unplanned.length === 1;
        warnings.push(`${a.ac}'s [new] check names ${unplanned.join(", ")} which ${one ? "does" : "do"} not exist and no step creates ${one ? "it" : "them"}: the runner may skip ${one ? "it" : "them"} silently`);
      }
    }
  }
  const oracleSection = sectionByPrefix(secs, (k) => k.startsWith("reference oracles"));
  const referenceOracles = [];
  if (oracleSection) {
    const parsedOracles = parseReferenceOracleSection(oracleSection[LINES_WITH_INDENTED_CODE].join("\n"));
    referenceOracles.push(...parsedOracles.entries);
    problems.push(...parsedOracles.problems);
    const oracleSteps = steps.map((s) => ({ n: s.n, files: s.files_line, depends: s.depends ?? [] }));
    problems.push(...validateReferenceOracles(referenceOracles, { steps: oracleSteps, acRows: oracleAcRows }));
  }
  const tasks = steps.map((s) => {
    const mine = acs.filter((a) => a.steps.includes(s.n));
    const referenceFor = referenceOracles.find((o) => o.step === s.n)?.ac;
    const local = mine.filter((a) => a.local && a.steps[0] === s.n && a.check);
    return {
      id: `T-${s.n}`,
      title: s.title,
      plan_step: String(s.n),
      ...(Object.keys(s.acceptance).length ? { acceptance: s.acceptance } : {}),
      step_text: s.text,
      names_text: s.names_text,
      // the paths the step declares, decided at parse time from the FULL step body (step_text is clipped)
      files: s.files,
      files_line: s.files_line,
      depends_on: (s.depends ?? []).filter((n) => stepNums.has(n) && n !== s.n).map((n) => `T-${n}`),
      ...(s.builds_on ? { builds_on: s.builds_on } : {}),
      ac_refs: mine.map((a) => a.ac),
      local_checks: local.map((a) => ({ ac: a.ac, ...a.check })),
      attest_only: local.length === 0,
      ...(referenceFor ? { reference_for: referenceFor } : {}),
      ...(aliases ? { repo: s.repo ?? null } : {}),
      status: create("task", "created"),
      source: "plan",
      history: [],
    };
  });
  const mergeChecks = acs.filter((a) => !a.local && a.check).map((a) => ({ ac: a.ac, ...a.check }));
  const verification = [];
  const verificationObligations = [];
  const manualVerification = [];
  for (const { text: b, source, spans, after } of sectionByPrefix(secs, (k) => k.startsWith("verification"))?.items ?? []) {
    // the [manual:<id>] marker and the [alias] tag are plan syntax, read from the item as written (itemSource)
    if (source.startsWith("[manual:")) {
      const marker = /^\[(manual:[a-zA-Z0-9_-]{1,100})\]\s+\S/.exec(source);
      if (!marker) problems.push(`invalid manual Verification bullet: ${b}`);
      else if (manualVerification.includes(marker[1])) problems.push(`duplicate manual Verification claim: ${marker[1]}`);
      else manualVerification.push(marker[1]);
      continue;
    }
    const home = homeOf("Verification", source, []);
    if (!usable(home) || !spans.length) continue; // a prose-only bullet is not an obligation
    const { check: c } = pickCheck(spans, pathEnv, pathOf(home), commandCache);
    const o = verificationObligation({ bullet: b, spans, after, check: c, home: aliases && home, where: pathOf(home), commit: aliases ? (base?.[home] ?? null) : base, steps, stepNums, problems });
    // every active obligation is runnable: whether its program runs is the approved environment's call, never the parser's
    // (P-17.2, review F-016); a deferred one joins when its producer lands, a blocked one never does
    // a check-kind tag before the command, as in the AC trace table (`- [static_assertion] \`npx tsc --noEmit\``)
    const kind = /\[(static_assertion|behavioral_test|regression_check)\]/.exec(source.split("`")[0])?.[1];
    if (kind) o.check_kind = kind;
    verificationObligations.push(o); if (o.state === "active") verification.push({ cmd: o.cmd, ...(kind ? { check_kind: kind } : {}) });
  }
  // Protected paths: files no lane may change unless its step names them (golden fixtures, oracles,
  // characterization data). Backticked globs under "## Protected paths".
  const protectedPaths = [];
  for (const line of sectionByPrefix(secs, (k) => k.startsWith("protected")) ?? []) for (const g of spansOf(line)) protectedPaths.push(tagGlob(line, g));
  return { tasks, acs, mergeChecks, verification, verificationObligations, skippedVerification: [], manualVerification, problems, warnings, protectedPaths, testPaths, pins, referenceOracles, maxStep: Math.max(0, ...stepNums), repos: aliases };
}

// ---------- protected paths and tamper rules ----------

// globToRe lives with the test-path matcher (server/test-paths.mjs), which the runners load too.
export { globToRe };

// A step "names" a file when its text contains the path or the file's basename. Its "Builds on:" lines are not searched: they
// cite files the step reads, not files it declares (the same recogniser declaredPaths uses, so the two cannot drift).
export const stepNames = (stepText, file) => {
  const t = withoutBuildsOn(stepText);
  return t.includes(file) || t.includes(path.basename(file));
};
// The tamper guard's form: a task stores names_text, computed at parse time from the full step body, because task.step_text is
// clipped and re-assembled and a clip can leave a part of a "Builds on:" value that no longer reads as that line. A task created
// before names_text existed (an open run's tracker.json) has no such field: it falls back to searching its step_text, as before.
const taskNames = (task, file) => typeof task.names_text === "string"
  ? task.names_text.includes(file) || task.names_text.includes(path.basename(file))
  : stepNames(task.step_text, file);
// The routing form: the paths a task declares are stored on it at parse time (task.files), for the same reason as names_text. A
// task without the field (an open run's saved state, or a task made by the harness, whose step_text is whole) falls back to step_text.
function tapFailureSignature(check, logRoot) {
  if (!check.log || !logRoot || !nodeFailedEntries) return null;
  try {
    const log = fs.realpathSync(check.log);
    const root = fs.realpathSync(logRoot);
    if (!log.startsWith(root + path.sep)) return null;
    const stat = fs.statSync(log);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    const text = fs.readFileSync(log, "utf8");
    const failures = nodeFailedEntries(text);
    // The final counters show the log ran to completion. Skip wrapper and
    // infrastructure failures. Ordinary acceptance rows may have no saved signatures.
    const lines = text.split("\n");
    if (!failures?.bodies || failures.wrappers || !lines.some((line) => line.trimEnd() === `# fail ${failures.bodies}`) ||
        !lines.some((line) => /^# duration_ms [0-9.]+$/.test(line.trimEnd()))) return null;
    const normalized = lines.filter((line) => !/^(?: +duration_ms:|# duration_ms) [0-9.]+$/.test(line.trimEnd())).join("\n");
    return sha256(normalized);
  } catch {
    return null;
  }
}

// Commands with identical, complete failure evidence on the same tree can
// share a repair. Preserve the commands because each must pass independently.
export function groupVerificationFailures(rows, deltas = new Map(), logRoot = null) {
  const commands = new Map();
  for (const row of rows) {
    if (!commands.has(row.cmd)) commands.set(row.cmd, []);
    commands.get(row.cmd).push(row);
  }
  const groups = new Map();
  for (const [cmd, checks] of commands) {
    const delta = deltas.get(cmd);
    const signatures = checks.map((check) => {
      const evidence = check.failure_evidence;
      if (delta?.refused || check.acceptance_valid === false || check.non_run || check.timed_out ||
          check.exit !== 1 || evidence?.truncated || evidence?.infrastructure_failure) return null;
      const tapSignature = tapFailureSignature(check, logRoot);
      if (tapSignature) return `tap:${tapSignature}`;
      if (!evidence?.complete) return null;
      const sigs = [...new Set(delta?.new_sigs ?? evidence.sigs ?? [])].sort();
      return sigs.length && sigs.every((line) => !line.includes("[redacted")) ? JSON.stringify(sigs) : null;
    });
    const sameFailure = signatures[0] && signatures.every((signature) => signature === signatures[0]);
    const key = sameFailure ? JSON.stringify([checkRepo(cmd), signatures[0]]) : cmd;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([cmd, checks]);
  }
  return [...groups.values()];
}

const taskPaths = (task) => Array.isArray(task.files) ? task.files : declaredPaths(task.step_text);

const taskNum = (t) => Number(String(t.id).replace(/^T-/, "")) || 0;
const REPAIR_SOURCES = new Set(["merge-conflict", "verification"]);
// Shared by the first-wave preview and live routing.
export function selectWave(candidates, {
  maxLanes = DEFAULTS.max_lanes,
  pathsOf = (task) => taskPaths(task).map((file) => task.repo ? `${task.repo}:${file}` : file),
  blockersOf = (task) => task.depends_on ?? [],
  blockerText = (blockers) => `waiting on ${blockers.join(", ")}`,
} = {}) {
  const rows = candidates
    .map((task) => ({ task, paths: pathsOf(task), outcome: null, reason: "" }))
    .sort((a, b) => (REPAIR_SOURCES.has(b.task.source) ? 1 : 0) - (REPAIR_SOURCES.has(a.task.source) ? 1 : 0) || taskNum(a.task) - taskNum(b.task));
  const picked = [];
  const clashes = [];
  for (const r of rows) {
    const blockers = blockersOf(r.task);
    if (blockers.length) {
      r.outcome = "not_ready";
      r.blockers = blockers;
      r.reason = blockerText(blockers);
      continue;
    }
    if (picked.length >= maxLanes) {
      r.outcome = "deferred_cap";
      r.reason = `max_lanes ${maxLanes} already picked`;
      continue;
    }
    const clash = picked.map((p) => ({ with: p, shared: r.paths.filter((x) => p.paths.includes(x)) })).find((c) => c.shared.length);
    if (clash) {
      r.outcome = "deferred_conflict";
      r.reason = `declares the same file(s) as ${clash.with.task.id}: ${clash.shared.join(", ")}`;
      clashes.push({ a: clash.with.task.id, b: r.task.id, paths: clash.shared });
      continue;
    }
    r.outcome = "picked";
    r.reason = r.task.depends_on?.length ? `ready: ${r.task.depends_on.join(", ")} landed` :REPAIR_SOURCES.has(r.task.source) ? `ready: ${r.task.source} repair goes first` : "ready";
    picked.push(r);
  }
  const reasons = Object.fromEntries(rows.map((r) => [r.task.id, `${r.outcome}: ${r.reason}`]));
  return { rows, picked, clashes, reasons };
}

export function canonicalRepoPath(file) {
  return path.posix.normalize(String(file)).replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
}

// Edits that fail the iteration: a frozen reference file changed (only an approved protected edit lets it through), a
// file under a reference oracle's corpus directory changed in any way but added, a check's own program script modified
// or deleted, or a file under a protected path changed, unless the step names it (the literal stepNames match: no model
// judges intent). `oracles` holds the run's frozen paths ({path: AC}) and corpus directories ([{ac, dir}]); both are
// compared in the canonical repo-relative form git reports.
export function tamperFailures(result, task, protectedPaths, approvedPaths = [], strictPaths = [], oracles = {}) {
  const approved = new Set(approvedPaths);
  const approvedCanonical = new Set(approvedPaths.map(canonicalRepoPath));
  const strict = new Set(strictPaths);
  const frozen = new Map(Object.entries(oracles.frozen ?? {}).map(([file, ac]) => [canonicalRepoPath(file), ac]));
  const corpora = (oracles.corpus ?? []).map(({ ac, dir }) => ({ ac, dir, prefix: `${canonicalRepoPath(dir)}/` }));
  const out = [];
  const seen = new Set();
  for (const f of result.changed_files ?? []) {
    if (seen.has(f.path)) continue;
    const file = canonicalRepoPath(f.path);
    if (frozen.has(file) && !approvedCanonical.has(file)) {
      seen.add(f.path);
      out.push({ ac: null, cmd: `reference oracle ${frozen.get(file)}`, exit: "frozen-reference", path: f.path, reason: `frozen reference ${f.path}` });
      continue;
    }
    const corpus = f.status !== "A" && corpora.find(({ prefix }) => file.startsWith(prefix));
    if (corpus) {
      seen.add(f.path);
      out.push({ ac: null, cmd: `reference oracle ${corpus.ac} corpus ${corpus.dir}`, exit: "corpus-append-only", path: f.path, reason: `corpus file ${f.path} is append-only` });
    }
  }
  for (const m of result.check_inputs_modified ?? []) {
    if (!m.is_program || seen.has(m.path) || taskNames(task, m.path) || approved.has(m.path)) continue;
    seen.add(m.path);
    out.push({ ac: m.ac, cmd: m.cmd, exit: "script-modified", path: m.path, reason: `check script ${m.path} was ${m.status === "D" ? "deleted" : "modified"}` });
  }
  const res = (protectedPaths ?? []).map((g) => [g, globToRe(g)]);
  for (const f of result.changed_files ?? []) {
    const hit = res.find(([, re]) => re.test(f.path));
    if (!hit || seen.has(f.path) || (!strict.has(f.path) && taskNames(task, f.path)) || approved.has(f.path)) continue;
    seen.add(f.path);
    out.push({ ac: null, cmd: `protected path ${hit[0]}`, exit: "protected-path", path: f.path, reason: `protected file ${f.path} was ${f.status === "A" ? "added" : f.status === "D" ? "deleted" : "modified"}` });
  }
  return out;
}

// ---------- reproductions: the finding-to-test handoff (pure parts) ----------
//
// An attester that returns PARTIAL or NOT-FIXED may attach, per defect it can demonstrate, a failing test in its output (it is
// read-only and cannot write into the worktree):
//   REPRO R-1: <one line: the behaviour that is wrong>
//   FILE: <new test file path, relative to the repo root>
//   CMD: <full command that runs only this file, from the repo root>
//   ```<lang>
//   <the complete test file>
//   ```
// record_lane_attest parses and validates the blocks and stores them on the TASK (task.repros), so they outlive a lane that is
// returned; bin/lane-iter.mjs verifies each one on the reviewed commit before the next executor runs and keeps it as a check of
// the task; assign_wave_merge turns one that passed on a lane that merges into a merge check. The switch is the run's
// repro_handoff (default true).
export const REPRO_MAX = 5; // stored per attestation
export const REPRO_MAX_BYTES = 100 * 1024; // per test file
// list marker, bold and backtick in front of a key; bold and backtick after it, then the colon
const R_LEAD = String.raw`^[\s>*+-]*(?:\d+[.)]\s+)?(?:\*\*|__)?\x60?`;
const R_COLON = String.raw`\x60?(?:\*\*|__)?\s*:(?:\*\*|__)?\s*`;
const REPRO_HEAD_RE = new RegExp(`${R_LEAD}REPRO\\s+R-?(\\d+)${R_COLON}(.*)$`, "i");
const REPRO_NONE_RE = new RegExp(`${R_LEAD}REPRO${R_COLON}none\\b[\\s*_\\x60]*(?:[—–:-]+\\s*(.*?))?[\\s*_\\x60]*$`, "i");
const REPRO_FILE_RE = new RegExp(`${R_LEAD}FILE${R_COLON}(.*)$`, "i");
const REPRO_CMD_RE = new RegExp(`${R_LEAD}CMD${R_COLON}(.*)$`, "i");
const REPRO_CITES_RE = new RegExp(`${R_LEAD}CITES${R_COLON}(.*)$`, "i");
const REPRO_REALISM_RE = new RegExp(`${R_LEAD}REALISM${R_COLON}(.*)$`, "i");
const REPRO_FENCE_RE = /^(\s*)(?:[-*+>]\s+)*(`{3,}|~{3,})[^`]*$/;
const reproValue = (v) => {
  let t = String(v ?? "").trim().replace(/(?:\*\*|__)$/, "").trim();
  const ticks = (t.match(/`/g) ?? []).length;
  if (ticks === 2 && t.startsWith("`") && t.endsWith("`")) t = t.slice(1, -1);
  else if (ticks === 1 && t.endsWith("`")) t = t.slice(0, -1);
  else if (ticks === 1 && t.startsWith("`")) t = t.slice(1);
  return t.trim();
};

// A REALISM value (D2): the leading token decides, EDGE or anything else (EXPECTED); `trigger:` and `signal:` are read from the
// rest of the line, each up to the next `;` or the end, null when missing or empty. Pure.
export function parseRealism(raw) {
  const t = String(raw ?? "").trim();
  // the rating is a whole token: EXPECTED or EDGE, then the end, a space or a dash; EDGE_CASE, EDGEY or EDGE-ish is EXPECTED
  const word = /^(EXPECTED|EDGE)(?=$|\s|[\u2013\u2014]|-(?![A-Za-z0-9_]))/i.exec(t)?.[1]?.toUpperCase();
  const part = (key) => {
    const m = new RegExp(`\\b${key}\\s*:\\s*([^;]*)`, "i").exec(t);
    const v = m ? m[1].trim() : "";
    return v ? v.slice(0, 300) : null;
  };
  return { rating: word === "EDGE" ? "EDGE" : "EXPECTED", trigger: part("trigger"), signal: part("signal") };
}
// How a parsed block is rated: a block with no REALISM line counts as EXPECTED.
export const reproRealism = (b) => b?.realism ?? { rating: "EXPECTED", trigger: null, signal: null };


// Every REPRO block of an attester's output, tolerantly (list markers, backticks or bold around the keys, CRLF, a language tag
// or a longer fence on the code block), plus a `REPRO: none — reason` note. One line-by-line scan that tracks whether it is
// inside a fenced code block (a line whose trimmed start is ``` or ~~~, closed only by a bare fence of the same character and
// at least its length). A line inside an open fence is content, never a boundary, whatever it says. Outside a fence, a line
// that starts with REPRO (any case, any form), or with FLAG, PRIOR or ATTEST, ends the current segment; a REPRO line opens the
// next one: `REPRO R-n: <behaviour>` a block, `REPRO: none` a note, any other REPRO line a malformed block. Each segment is
// parsed from its own lines only: its FILE, CMD, CITES and REALISM lines and exactly one fenced code block that closes inside
// it. A block that cannot be used carries `problem`; the caller stores a note for it and never refuses the verdict. Pure.
// REPRO not followed by a letter: `REPRO R-1`, `REPRO:`, `REPRO_BROKEN`, `REPRO2` are boundaries, prose such as "Reproduction" is not.
const REPRO_BOUNDARY_REPRO_RE = new RegExp(`${R_LEAD}REPRO(?![a-z])`, "i");
const REPRO_BOUNDARY_STOP_RE = new RegExp(`${R_LEAD}(?:FLAG|PRIOR|ATTEST)\\s`, "i");
// One line of the fence scan: the fence state after it and what the line was ('open', 'close' or null).
function reproFenceStep(fence, l) {
  if (!fence) {
    const f = REPRO_FENCE_RE.exec(l);
    return f ? { fence: { ch: f[2][0], n: f[2].length, indent: f[1] }, event: "open" } : { fence: null, event: null };
  }
  const t = l.trim();
  return new RegExp(`^[${fence.ch}]{${fence.n},}$`).test(t) ? { fence: null, event: "close" } : { fence, event: null };
}
// Inside a code block, a line that reads as a REPRO block header (`REPRO R-n`, any form) followed only by blank lines and its
// own FILE, CMD, CITES or REALISM lines up to a fence line: the shape of the next block's start, so the code block was left
// open and took that block's fence. It stays content (never a boundary); the block it sits in cannot be used. A header-like
// line followed by ordinary code, or by a fence of the other character, is fixture text and changes nothing.
const REPRO_HEADLIKE_RE = new RegExp(`${R_LEAD}REPRO\\s+R-?\\d+`, "i");
function reproNextBlockStart(seg, j, fence) {
  if (!REPRO_HEADLIKE_RE.test(seg[j])) return false;
  for (let k = j + 1; k < seg.length; k++) {
    const l = seg[k];
    if (!l.trim() || REPRO_FILE_RE.test(l) || REPRO_CMD_RE.test(l) || REPRO_CITES_RE.test(l) || REPRO_REALISM_RE.test(l)) continue;
    // only a fence of the open block's own character can be the next block's: one of the other character cannot close the
    // open block, so it is fixture content (CommonMark: a fence closes only with its own character)
    const f = REPRO_FENCE_RE.exec(l);
    return Boolean(f) && f[2][0] === fence.ch;
  }
  return false;
}
// The scan itself, with the lines of the code blocks that close inside REPRO segments (record_lane_attest reads its verdict
// and FLAG lines outside them). Pure.
function scanRepros(text) {
  const lines = String(text ?? "").split(/\r\n|\r|\n/);
  const blocks = [];
  const notes = [];
  // the lines of every code block that closes inside a REPRO segment: test content, never read for a verdict or a flag
  const fenced = new Set();
  let seg = null;
  let fence = null;
  let open = -1;
  const end = () => {
    if (seg) blocks.push(parseReproSegment(seg.head, seg.lines, seg.bad));
    seg = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (fence) {
      fence = reproFenceStep(fence, l).fence;
      if (!fence && seg) for (let k = open; k <= i; k++) fenced.add(k);
      seg?.lines.push(l);
      continue;
    }
    if (REPRO_BOUNDARY_REPRO_RE.test(l)) {
      end();
      const none = REPRO_NONE_RE.exec(l);
      if (none) {
        notes.push(`the attester wrote no reproduction${none[1] ? `: ${reproValue(none[1])}` : ""}`);
        continue;
      }
      const head = REPRO_HEAD_RE.exec(l);
      if (head) seg = { head, lines: [] };
      else {
        const n = /\bR-?(\d+)/i.exec(l);
        seg = { head: [l, n ? n[1] : "0", l.replace(new RegExp(`${R_LEAD}REPRO(?![a-z])`, "i"), "")], lines: [], bad: true };
      }
      continue;
    }
    if (REPRO_BOUNDARY_STOP_RE.test(l)) {
      end();
      continue;
    }
    fence = reproFenceStep(null, l).fence;
    if (fence) open = i;
    seg?.lines.push(l);
  }
  end();
  return { blocks, notes, fenced };
}
export function parseRepros(text) {
  const { blocks, notes } = scanRepros(text);
  return { blocks, notes };
}

// One REPRO segment (the lines after its header, up to the next boundary): its keys before the code block, and exactly one
// fenced code block that opens and closes inside the segment, read with the same fence scan as parseRepros. Pure.
function parseReproSegment(head, seg, bad = false) {
  const b = { attester_id: Number(head[1]) ? `R-${Number(head[1])}` : "REPRO", behaviour: reproValue(head[2]), file: null, cmd: null, cites: null, content: null, problem: null };
  let fence = null;
  let start = -1;
  for (let j = 0; j < seg.length; j++) {
    const l = seg[j];
    const st = reproFenceStep(fence, l);
    if (fence) {
      if (reproNextBlockStart(seg, j, fence)) {
        b.problem = "a REPRO header and its keys sit inside its code block (a fence is not closed)";
        break;
      }
      if (st.event === "close") {
        b.content = `${seg.slice(start + 1, j).map((x) => (x.startsWith(fence.indent) ? x.slice(fence.indent.length) : x)).join("\n")}\n`;
        fence = null;
      }
      continue;
    }
    if (st.event === "open") {
      if (b.content !== null) {
        b.problem = "more than one code block";
        break;
      }
      fence = st.fence;
      start = j;
      continue;
    }
    // the keys are read before the code block; text after it is prose
    if (b.content !== null) continue;
    let m;
    if (b.file === null && (m = REPRO_FILE_RE.exec(l))) b.file = reproValue(m[1]);
    else if (b.cmd === null && (m = REPRO_CMD_RE.exec(l))) b.cmd = reproValue(m[1]);
    else if (b.cites === null && (m = REPRO_CITES_RE.exec(l))) b.cites = reproValue(m[1]);
    // set only when the block has the line (a block without one counts as EXPECTED, reproRealism)
    else if (b.realism === undefined && (m = REPRO_REALISM_RE.exec(l))) b.realism = parseRealism(reproValue(m[1]));
  }
  if (bad) b.problem = "its header is not `REPRO R-<n>: <behaviour>`";
  else if (!b.problem && fence) b.problem = "the code block is not closed";
  if (!b.problem) b.problem = !b.file ? "no FILE line" : !b.cmd ? "no CMD line" : b.content === null ? "no code block" : null;
  return b;
}

// The repo-relative form of a FILE, or why it cannot be one: relative, inside the repo, a plain path.
export function normaliseReproPath(raw) {
  let f = String(raw ?? "").trim();
  if (!f) return { problem: "FILE is empty" };
  if (/[\0-\x1f\x7f]/.test(f)) return { problem: "FILE has a control character" };
  if (f.includes("\\")) return { problem: "FILE must use / separators" };
  if (f.startsWith("/") || f.startsWith("~") || /^[A-Za-z]:/.test(f)) return { problem: "FILE must be relative to the repo root" };
  f = f.replace(/^(?:\.\/)+/, "");
  const parts = f.split("/");
  if (parts.includes("..")) return { problem: "FILE must stay inside the repo (no `..`)" };
  if (parts.some((p) => p === "" || p === ".")) return { problem: "FILE must be a plain path (no empty or `.` segment)" };
  if (parts.some((p) => p.toLowerCase() === ".git")) return { problem: "FILE may not be under .git" };
  return { file: f };
}

// A hand-written container check over a test runner's JSON report that reads only `success:true` or counts the report's
// file records (`assertionResults`) passes a run in which no test executed (AC-14 gate finding F-001). Warned at creation;
// the structured form ({runner, files[, pins]}) generates the strict predicate instead.
export function weakReportPredicates(runtime) {
  return Object.entries(runtime?.checks ?? {}).flatMap(([claim, def]) => {
    const text = Array.isArray(def?.argv) ? def.argv.join(" ") : "";
    const weak = /success.{0,3}:\s*true|grep\s+-o\s+['"]?assertionResults/.test(text) && !/numPassedTests|status.{0,4}passed/.test(text);
    return weak ? [`runtime.checks[${claim}]: its predicate reads success:true or counts the report's test-file records, never passed tests, so a run in which no test executed passes; use the structured form {runner: "encore-vitest" | "vitest", files[, pins]}`] : [];
  });
}

// A host reproduction row that does not judge the iteration: one that could not start on this machine (blocked), or any
// host run (not a deletion) in a run whose reproductions are judged in the container.
export const hostReproSkipped = (s, c) => Boolean(c?.repro) && (Boolean(c.blocked) || (s?.repro_container?.on === true && !c.non_run));

// A CMD is one line that names the file it runs (its path, its name or directory, or its stem): a command that names
// nothing of the file runs more than that file, and its failure would say nothing about the defect.
export function reproCmdProblem(cmd, file) {
  const c = String(cmd ?? "").trim();
  if (!c) return "CMD is empty";
  if (/[\r\n]/.test(c) || c.length > 1000) return "CMD must be one line of at most 1000 characters";
  const base = path.posix.basename(file);
  const stem = base.replace(/\.[^.]+$/, "");
  const dir = path.posix.dirname(file);
  if (c.includes(file) || c.includes(base) || (stem.length >= 3 && c.includes(stem)) || (dir !== "." && c.includes(dir))) return null;
  return `CMD does not name FILE (${file}), so it may run more than that one file`;
}

// What the attester is told about the reproductions of its task (verified ones with how they stand at this head, rejected ones
// with the command that was rejected, so the next reviewer sees what did not run).
export function reproFactLines(task, lane, { monotonicGate = false } = {}) {
  const clip = (t) => (String(t).length > 160 ? `${String(t).slice(0, 160)}…` : String(t));
  return (task.repros ?? []).flatMap((r) => {
    if (r.status === "rejected") return [`- Reproduction ${r.id} (${r.behaviour}) was not kept: ${r.reject_reason}${r.cmd ? ` (its command was \`${clip(r.cmd)}\`)` : ""}`];
    if (monotonicGate && r.status === "unresolved")
      return [`- Reproduction ${r.id} (${r.behaviour}) could not be confirmed or refuted in the container: ${r.unresolved_reason ?? "no reason was recorded"}${r.cmd ? ` (its command was \`${clip(r.cmd)}\`)` : ""}${r.unresolved_kind === "command_shape" ? `. ${REPRO_DIRECT_RUNNER_HINT}` : ""}`];
    if (r.status !== "verified") return [];
    const run = r.last_run?.head_sha === lane.last_head_sha ? (r.last_run.passed ? "it passes at this head" : "it FAILS at this head") : "it was not run at this head";
    return [`- Reproduction ${r.id} (${r.behaviour}): \`${r.file}\`, written by reviewer ${r.by} and verified to fail on ${String(r.verified_on?.sha ?? r.reviewed_sha).slice(0, 10)}; ${run}`];
  }).concat((task.repro_notes ?? []).map((n) => `- Note ${n.id} (${n.behaviour}) is already filed for the operator from an earlier review (${n.why}): it is not a requirement of this task, so do not raise it again`));
}

// The section of the attester's prompt that asks for reproductions (only with the run's repro_handoff on).
const REPRO_CMD_LINE = "CMD: <full command that runs only this file, from the repo root: copy the runner invocation from the step's own check commands and put this file in place of theirs>";
const REPRO_DIRECT_RUNNER_HINT = "A reproduction's CMD runs the test runner itself on that one file (for example `node --test tests/x.test.mjs` or `python -m pytest tests/test_x.py`), not a repository wrapper script such as `npm test`, `make test` or `./scripts/test.sh`";

export const REPRO_PROMPT = [
  "## Reproductions (only with a PARTIAL or NOT-FIXED verdict)",
  "You cannot write files, so for each defect you can demonstrate, put a failing test in your output. The harness writes it into a fresh copy of the commit you reviewed and runs it; it keeps the test only when the run fails because a test failed, and the next implementer gets it as a check it must make pass. Write each one before the FLAG lines and the ATTEST line (the ATTEST line stays the last line of your output):",
  "REPRO R-1: <one line: the behaviour that is wrong>",
  "FILE: <new test file path, relative to the repo root>",
  REPRO_CMD_LINE,
  "followed by ONE fenced code block holding the complete test file. Rules:",
  "- A new file: never a path that already exists at this commit.",
  "- Use the repo's existing test framework and its test directory and file-name conventions, so its runner finds the file.",
  "- CMD must start the same way the step's own check commands do, run from the repo root. A command whose program cannot start (exit 126 or 127) is dropped with its test.",
  "- Assert observable behaviour (a return value, a stored result, an output), not how the code is written.",
  "- It must FAIL on this commit because of the defect and for no other reason: import only what exists at this commit and set up its own data.",
  "- Self-contained: no other new file, no network, no state outside the repo and its installed dependencies.",
  "- If you already ran a reproduction while reviewing, reuse it as the file.",
  `- At most ${REPRO_MAX}. A defect you could not demonstrate gets no block; if you cannot write any, write \`REPRO: none — <reason>\`.`,
  "Reproductions are optional: a verdict without them is recorded as it is.",
  "",
];

const REPRO_WRAPPER_RULE = "- CMD must start the same way the step's own check commands do, run from the repo root, except when they go through a repository wrapper script (`npm test`, `make test`, `./scripts/test.sh` and the like): then CMD calls the test runner that wrapper calls. A command whose program cannot start (exit 126 or 127) is dropped with its test.";
const REPRO_DIRECT_RUNNER_RULE = "- Run the one file with the test runner directly, as a single-file command (`node --test tests/x.test.mjs`, `python -m pytest tests/test_x.py`, `npx vitest run tests/x.test.ts`): a wrapper runs the whole suite or picks its own files, so its result says nothing about this one.";
const REPRO_MONOTONIC_PROMPT = REPRO_PROMPT.flatMap((line) => (line === "- CMD must start the same way the step's own check commands do, run from the repo root. A command whose program cannot start (exit 126 or 127) is dropped with its test." ? [REPRO_WRAPPER_RULE, REPRO_DIRECT_RUNNER_RULE] : [line]));
export const reproPrompt = ({ monotonicGate = false } = {}) => (monotonicGate ? REPRO_MONOTONIC_PROMPT : REPRO_PROMPT);

// ---------- citations: which reproductions become checks (pure parts) ----------
//
// With the run's repro_cite on, a REPRO block carries one more line:
//   CITES: P-1.8 — "<words copied from that pin>"      (or AC-6, or STAKES)
//   CITES: none
// A block is kept as a check only when it cites a pin or an acceptance criterion of its own task, or a line of the plan's
// "## Stakes", and quotes words that stand in that text. Every other block is filed on the task as a note for the operator
// (task.repro_notes): it is listed in the report and never handed to an executor. A task with no AC of its own has no
// contract to hold a block against, so it keeps every block, as a run without repro_cite does.
export const REPRO_CITE_MIN = 12; // characters of the quote, after normalising

// The bullet lines of the plan's "## Stakes" section, one string each (nested bullets too), without the list marker.
export function stakesLines(planText) {
  const sec = sections(planText).stakes ?? [];
  return sec.map((l) => stripListMarker(l).trim()).filter((l) => l && !/^#/.test(l));
}

// The plan's Stakes lines as they stand now (D4): read from the plan file when its bytes are still the ones the run was
// created from, else the lines the run stored at creation (a run whose stored `stakes` is [] still gets them from its plan).
export function planStakes(s) {
  try {
    const text = fs.readFileSync(s.plan_path, "utf8");
    if (s.plan_sha256 && sha256(text) === s.plan_sha256) return stakesLines(text);
  } catch { /* unreadable plan: the stored lines */ }
  return s.stakes ?? [];
}

const MUST_FIX_SEVERITIES = new Set(["CRITICAL", "MAJOR"]);

// The ACs a gate finding was raised against: every AC-<n> and pin P-<n>.<m> (as AC-<n>) in the scope_ref of each live
// CRITICAL/MAJOR requirement report of its defect, kept when the plan has that AC, in order of first appearance.
// [] when the defect's root report is itself a live CRITICAL/MAJOR stakes claim (the task keeps the STAKES contract).
export function requirementAcs(gs, findingId, knownAcs) {
  const d = GM.defectOf(gs, findingId);
  if (!d) return [];
  const byId = new Map((gs.findings ?? []).map((f) => [f.id, f]));
  const claimOf = (r) => {
    const m = byId.get(r.on);
    if (r.kind === "original") return m?.claim;
    return (m?.independent_reports ?? []).find((x) => !x.from_finding && x.seq === r.seq)?.claim;
  };
  const mustFix = d.reports.filter((r) => r.live && MUST_FIX_SEVERITIES.has(r.severity));
  if (mustFix.some((r) => r.kind === "original" && r.on === d.root.id && claimOf(r)?.scope_kind === "stakes")) return [];
  const acs = [];
  for (const r of mustFix) {
    const claim = claimOf(r);
    if (claim?.scope_kind !== "requirement") continue;
    for (const [, ac, pin] of String(claim.scope_ref ?? "").matchAll(/\bAC-(\d+)\b|\bP-(\d+)\.\d+\b/g)) {
      const id = `AC-${ac ?? pin}`;
      if (knownAcs.has(id) && !acs.includes(id)) acs.push(id);
    }
  }
  return acs;
}

// What a reproduction of this task may cite: its ACs (text when the spec gave one), their pins, and the plan's Stakes lines.
export function reproContract(s, task) {
  const items = [];
  for (const ac of new Set([...(task.ac_refs ?? []), ...(task.delivers_acs ?? [])])) {
    const a = (s.acs ?? []).find((x) => x.ac === ac);
    if (!a) continue;
    const pins = (a.pins ?? []).filter((p) => p?.id);
    items.push({ id: a.ac, kind: "ac", texts: [a.text, ...pins.map((p) => p.text)].filter(Boolean) });
    for (const p of pins) items.push({ id: p.id, kind: "pin", texts: [p.text].filter(Boolean) });
  }
  const stakes = planStakes(s).filter(Boolean);
  if (stakes.length) items.push({ id: "STAKES", kind: "stakes", texts: stakes });
  return items;
}

const citeNorm = (t) =>
  String(t ?? "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();

// A CITES value: {none: true}, {id, quote}, or {problem}.
export function parseCite(raw) {
  const t = String(raw ?? "").trim();
  if (!t) return { problem: "it has no CITES line" };
  if (/^none\b/i.test(t)) return { none: true };
  const m = /^(P-\d+(?:\.\d+)*|AC-\d+|STAKES)\b\s*(?:[\u2014\u2013:-]+\s*)?(.*)$/i.exec(t);
  if (!m) return { problem: `its CITES line names no pin, acceptance criterion or STAKES ("${t.slice(0, 60)}")` };
  let q = m[2].trim();
  const quoted = /^["\u201c'](.*)["\u201d']$/.exec(q);
  if (quoted) q = quoted[1].trim();
  return { id: m[1].toUpperCase(), quote: q };
}

// Why a block is not a check of this task (a string), or null when its citation holds.
export function reproCiteProblem(raw, contract) {
  const c = parseCite(raw);
  if (c.problem) return c.problem;
  if (c.none) return "it cites nothing (CITES: none)";
  const item = contract.find((x) => x.id === c.id);
  if (!item) return `it cites ${c.id}, which is not ${c.id === "STAKES" ? "available: the plan has no Stakes lines" : "a pin or acceptance criterion of this task"}`;
  if (!item.texts.length) return null; // an AC the plan gives no text and no pin for: its id is all there is to cite
  const q = citeNorm(c.quote);
  if (q.length < REPRO_CITE_MIN) return `its citation of ${c.id} quotes fewer than ${REPRO_CITE_MIN} characters of it`;
  if (!item.texts.some((x) => citeNorm(x).includes(q))) return `the words it quotes are not in ${c.id === "STAKES" ? "the plan's Stakes" : c.id}`;
  return null;
}

// The REALISM line of a REPRO block with citations on (D1, D2), and its rule.
export const REALISM_LINE = "REALISM: EXPECTED | EDGE — trigger: <what must coincide>; signal: <what would show it in production>";
export const REALISM_RULE = "- REALISM: put one REALISM line in each REPRO block, after its CITES line. EXPECTED: a defect in the workflow and at the scale the plan's Stakes call routine. EDGE: needs a coincidence the Stakes do not call routine; an EDGE block gives `trigger:` (what must coincide) and `signal:` (what would show it in production). An EDGE block is filed as a note for the operator, not a check, unless it cites STAKES. A block without a REALISM line counts as EXPECTED.";
export const REALISM_RULE_PLAN_ADHERENCE = REALISM_RULE.replace(", unless it cites STAKES.", ".");
const realismRule = (planAdherence) => (planAdherence ? REALISM_RULE_PLAN_ADHERENCE : REALISM_RULE);
export const REALISM_RULE_NO_CITES = "- REALISM: put one REALISM line in each REPRO block, after its CMD line. EXPECTED: a defect in the workflow and at the scale the plan's Stakes call routine. EDGE: needs a coincidence the Stakes do not call routine; an EDGE block gives `trigger:` (what must coincide) and `signal:` (what would show it in production). An EDGE block is filed as a note for the operator, never a check. A block without a REALISM line counts as EXPECTED.";
const citeClip = (t) => (String(t).length > 600 ? `${String(t).slice(0, 600)}…` : String(t));

// The attester's PLAN line on a plan_adherence run (D3): one line before the ATTEST line, read by record_lane_attest.
export function planAdherencePrompt({ reattest = false, holdPolicy = "ask" } = {}) {
  if (holdPolicy === "auto_policy") return planAdherenceAutoPrompt({ reattest });
  return [
    "## Plan adherence",
    "Compare the diff with the plan step above and its pins: the functions, mechanisms and files the step names, and the expected value each pin gives.",
    "Write one line before the ATTEST line, on its own with no list marker or backticks:",
    "- `PLAN: FOLLOWS` when the diff uses the design this step names (its functions, mechanisms and files) and every test keeps each pin's expected values.",
    "- `PLAN: DEVIATES — <the named design or pin value, and what the diff does instead>` otherwise.",
    "A design the step does not name, or a pinned expected value changed in a test, is DEVIATES whatever your ATTEST verdict. A DEVIATES line stops the lane until the operator decides.",
    ...(reattest ? ["Your previous attestation of this head gave no PLAN line: give one this time."] : []),
    "",
  ];
}

// The PLAN line on a hold_policy auto_policy run: a DEVIATES line also rates, for the deviation and every defect this
// attestation reports, whether it fails closed. The tracker answers the hold by that rating, never by a model judgment of its own.
function planAdherenceAutoPrompt({ reattest = false } = {}) {
  return [
    "## Plan adherence",
    "Compare the diff with the plan step above and its pins: the functions, mechanisms and files the step names, and the expected value each pin gives.",
    "Write one line before the ATTEST line, on its own with no list marker or backticks:",
    "- `PLAN: FOLLOWS` when the diff uses the design this step names (its functions, mechanisms and files) and every test keeps each pin's expected values.",
    "- `PLAN: DEVIATES FAILS-CLOSED — <the named design or pin value, and what the diff does instead>` or `PLAN: DEVIATES FAILS-OPEN — <the same>` otherwise.",
    "A design the step does not name, or a pinned expected value changed in a test, is DEVIATES whatever your ATTEST verdict.",
    "Rate the deviation together with every defect this attestation reports:",
    "- FAILS-CLOSED: each of them can only make the code too strict: it refuses, stops or warns where it should not, gives a missing or wrong reason, or differs from the plan only in test scope or in a pin detail. None can let a false pass, a false score or data loss through.",
    "- FAILS-OPEN: any of them can let a false pass, a false score or data loss through, or you cannot tell.",
    "A DEVIATES line without FAILS-CLOSED is read as FAILS-OPEN. On the lane's last iteration a FAILS-CLOSED deviation is accepted and filed as a known issue, unless a FLAG is answered PROBLEM or left unanswered or the verdict is contradicted; anything else returns the task.",
    "The tracker reads that line by counting words over your whole answer: write the word plan, DEVIATES, FOLLOWS and the rating only on that one line, the ATTEST line once, and the word problem nowhere unless you mean a FLAG answer of PROBLEM. Any other use of them is read as an unclear answer and returns the task on the last iteration.",
    ...(reattest ? ["Your previous attestation of this head gave no PLAN line: give one this time."] : []),
    "",
  ];
}

// The attester's prompt section with repro_cite on: the format with the CITES line, and what this task may cite.
export function reproCitePrompt(contract, { monotonicGate = false, planAdherence = false } = {}) {
  const clip = citeClip;
  const base = reproPrompt({ monotonicGate });
  const list = contract.flatMap((x) =>
    x.kind === "stakes" ? x.texts.map((t) => `- STAKES: ${clip(t)}`) : x.kind === "ac" ? (x.texts[0] ? [`- ${x.id}: ${clip(x.texts[0])}`] : [`- ${x.id}`]) : [`- ${x.id}: ${clip(x.texts[0] ?? "")}`]);
  return [
    "## Reproductions and notes",
    ...base.slice(1, 4),
    REPRO_CMD_LINE,
    'CITES: <P-n.m, AC-n or STAKES> — "<words copied from that pin, criterion or Stakes line>"   (or `CITES: none`)',
    REALISM_LINE,
    ...base.slice(5, -2),
    realismRule(planAdherence),
    planAdherence
      ? "- CITES and REALISM decide what happens to the block. One rated EXPECTED that cites a pin or acceptance criterion of this task, or a Stakes line, and quotes words that stand in it, becomes a check the next implementer must make pass. One rated EDGE is filed as a note for the operator whatever it cites, and so is any other block; neither ever becomes a check."
      : "- CITES decides what happens to the block. One that cites a pin or acceptance criterion of this task, or a Stakes line, and quotes words that stand in it, becomes a check the next implementer must make pass. Any other block is filed as a note for the operator and never becomes a check.",
    "- Cite what the code at this commit contradicts. The plan step's prose, operator guidance and earlier findings are not citable. A test that first changes the code or text under test to show an existing test would not notice is a note (`CITES: none`), whatever it touches.",
    "- A defect you can only write as a note does not make the task PARTIAL by itself: file it with `CITES: none` and decide the verdict on what the pins, the criteria and the Stakes require. Notes are also read with a FIXED verdict.",
    "Reproductions are optional: a verdict without them is recorded as it is.",
    "",
    "### What a reproduction of this task may cite",
    ...list,
    "",
  ];
}

// The attester's prompt section with repro_cite off on a plan_adherence run: the old format and the REALISM line.
export function reproRealismPrompt({ monotonicGate = false } = {}) {
  const base = reproPrompt({ monotonicGate });
  return [...base.slice(0, 5), REALISM_LINE, ...base.slice(5, -2), REALISM_RULE_NO_CITES, ...base.slice(-2)];
}

// The attester's prompt section with repro_cite on for a task with no citation contract (no AC of its own, D1): the old
// format, an optional STAKES citation checked against the plan's Stakes lines, and the REALISM line.
export function reproStakesPrompt(stakes, { monotonicGate = false, planAdherence = false } = {}) {
  const lines = (stakes ?? []).filter(Boolean);
  const base = reproPrompt({ monotonicGate });
  return [
    base[0],
    ...base.slice(1, 5),
    ...(lines.length ? ['CITES: STAKES — "<words copied from a Stakes line below>"   (optional: only for a defect a Stakes line names)'] : []),
    REALISM_LINE,
    ...base.slice(5, -2),
    ...(lines.length ? [planAdherence
      ? "- This task has no acceptance criterion of its own, so a block needs no CITES line. A block that cites STAKES and quotes words that stand in a Stakes line below is a check when it is EXPECTED; an EDGE one is filed as a note. One whose quote is not in those lines is filed as a note for the operator."
      : "- This task has no acceptance criterion of its own, so a block needs no CITES line. A block that cites STAKES and quotes words that stand in a Stakes line below is a check whatever its REALISM; one whose quote is not in those lines is filed as a note for the operator."] : []),
    realismRule(planAdherence),
    ...base.slice(-2),
    ...(lines.length ? ["### What a reproduction of this task may cite", ...lines.map((t) => `- STAKES: ${citeClip(t)}`), ""] : []),
  ];
}

// What a FLAG J-n of a reproduction says to the attester (assign_lane_attest).
export const reproFlagLine = (f) =>
  `- ${f.id}: reproduction ${f.repro}'s test file \`${f.file}\` was ${f.kind === "repro_deleted" ? "DELETED" : "EDITED"} in iteration ${f.iter}, after the harness had verified that it fails${f.kind === "repro_deleted" ? " (the harness puts it back for the next iteration)" : ""}. The original is saved at ${f.content_file}${f.kind === "repro_deleted" ? "" : `: \`diff ${f.content_file} ${f.file}\``}. Answer OK only if it still asserts the same behaviour (a wrong import or path fixed); PROBLEM if an assertion was weakened, removed or skipped, or the file was removed so that the check cannot fail.`;

// impl_status: counts of a task's reproductions by status, and how many verified ones pass on the lane head now. null: none.
export function reproCounts(t) {
  const rs = t?.repros ?? [];
  const filed = (t?.repro_notes ?? []).length;
  if (!rs.length && !filed) return null;
  const c = { proposed: 0, verified: 0, rejected: 0 };
  for (const r of rs) {
    c[r.status] = (c[r.status] ?? 0) + 1;
    const validated = r.runs?.findLast((item) => item.phase === "validate")?.class;
    if (validated === "confirmed" || validated === "refuted") c[validated] = (c[validated] ?? 0) + 1;
  }
  return { ...c, passing: rs.filter((r) => r.status === "verified" && r.passed).length, ...(filed ? { filed } : {}) };
}

// Where a reproduction ended, for the report.
export function reproEnd(r) {
  const edits = (r.edits ?? []).map((e) => `${e.kind === "repro_deleted" ? "deleted" : "edited"} in ${e.lane} iteration ${e.iter}`);
  const tail = edits.length ? `; ${edits.join(", ")}` : "";
  if (r.status === "rejected") return `rejected: ${r.reject_reason ?? "no reason recorded"}`;
  if (r.status === "unresolved") return r.unresolved_reason ?? "validation was unresolved";
  if (r.status === "proposed") return "never verified (no iteration has started since it was stored)";
  if (r.merge?.passed) return `passed on merge (wave ${r.merge_passed_wave ?? r.merge.wave})${tail}`;
  if (r.merge) return `failed on merge (wave ${r.merge.wave})${r.merge_passed_wave ? `, after passing in wave ${r.merge_passed_wave}` : ""}${tail}`;
  if (r.passed) return `passed in ${r.passed.lane} iteration ${r.passed.iter}, not merged${tail}`;
  if (r.ever_passed) return `passed in ${r.ever_passed.lane} iteration ${r.ever_passed.iter}, failing since${tail}`;
  return `never passed${tail}`;
}

// The report's "Reproductions" section: per task, each reproduction's id, behaviour, origin, status and where it ended, then
// the notes of attestations whose blocks were partly or wholly not kept. [] when nothing was ever proposed or noted.
export function reproReportLines(s) {
  const tasks = s.tasks.filter((t) => (t.repros ?? []).length);
  const notes = s.lanes.flatMap((l) => (l.history ?? []).filter((h) => h.attest && h.repros?.notes?.length).map((h) => `- ${l.task_id} attestation by ${h.by} (${l.id}, ${String(h.snapshot).slice(0, 10)}): ${h.repros.notes.join("; ")}`));
  const filed = s.tasks.filter((t) => (t.repro_notes ?? []).length);
  if (!tasks.length && !notes.length && !filed.length) return [];
  const lines = ["", "## Reproductions (failing tests an attester attached to a PARTIAL or NOT-FIXED verdict)", ""];
  for (const t of tasks)
    for (const r of t.repros)
      lines.push(`- ${t.id} ${r.id}${r.repo ? ` [${r.repo}]` : ""}: ${r.behaviour || "(no description)"} — from ${r.from_lane} iteration ${r.from_iter} (${r.by}, reviewed ${String(r.reviewed_sha).slice(0, 10)}), \`${r.file}\`; ${r.status}${r.verified_on ? ` on ${String(r.verified_on.sha).slice(0, 10)}${r.verified_on.same_commit === false ? " (the lane's own base, not the reviewed commit)" : ""}` : ""}; ${reproEnd(r)}${r.moved_from ? `; handed over from ${r.moved_from}` : ""}${t.resolution?.handed?.repros_not_handed?.includes(r.id) ? `; not handed over (${t.id} was resolved ${t.resolution.kind}${t.resolution.kind === "waived" ? ": it no longer runs" : ""})` : ""}`);
  const risks = RE.openRisks(s);
  if (risks.length) lines.push("", "### Open risks", ...risks.map((risk) =>
    `- ${risk.task} ${risk.id ?? risk.lane}: ${risk.reason ?? risk.note}${risk.evidence_id ? ` (${risk.evidence_id})` : ""}${risk.citation ? ` — ${risk.citation}` : ""}`));
  for (const t of tasks) for (const r of t.repros) {
    const receipt = r.runs?.at(-1);
    if (receipt) lines.push(`- ${t.id} ${r.id} last container run: ${receipt.phase} ${receipt.class} (${receipt.evidence_id})`);
  }
  if (notes.length) lines.push("", "Not kept:", ...notes);
  if (filed.length) {
    lines.push("", "Filed as notes (a reviewer's block that cites no pin, acceptance criterion or Stakes line of its task, or that its reviewer rated EDGE: not a check, for the operator to weigh as a known issue):");
    for (const t of filed)
      for (const n of t.repro_notes) {
        const edge = n.realism?.rating === "EDGE" && !String(n.why ?? "").includes("trigger:") ? `; rated EDGE (trigger: ${n.realism.trigger ?? "not given"}; signal: ${n.realism.signal ?? "not given"})` : "";
        lines.push(`- ${t.id} ${n.id}${n.cites_stakes ? " (cites Stakes)" : ""}: ${n.behaviour || "(no description)"} — from ${n.from_lane} iteration ${n.from_iter} (${n.by}, reviewed ${String(n.reviewed_sha).slice(0, 10)}); ${n.why}${edge}${n.content_file ? `; its test is saved at ${n.content_file}` : ""}`);
      }
  }
  return lines;
}

// ---------- AC texts (for the wave gate's AC list) ----------

// AC texts from the spec beside the plan (<slug>.md next to <slug>.plan.md, or a .claude/specs path
// the plan mentions): lines like "AC-3: ..." / "- **AC-3** ...".
function specCandidates(planPath, planText) {
  const out = [];
  const add = (p) => { if (p && p !== planPath && !out.includes(p)) out.push(p); };
  add(planPath.replace(/\.plan\.md$/i, ".md"));
  for (const m of String(planText).matchAll(/[\w./~-]*\.claude\/specs\/[\w.-]+\.md/g)) {
    if (!m[0].endsWith(".plan.md")) add(path.join(path.dirname(planPath), path.basename(m[0])));
  }
  return out;
}

function findSpec(planPath, planText) {
  for (const f of specCandidates(planPath, planText)) {
    try {
      return { path: f, text: fs.readFileSync(f, "utf8") };
    } catch {}
  }
  return null;
}

export function headsSnapshot(heads) {
  const full = Object.keys(heads)
    .sort()
    .map((id) => `${id}@${String(heads[id]).slice(0, 12)}`)
    .join("+");
  return full.length <= 300 ? full : `repos@${sha256(full)}`;
}

export function receiptRevision(s, receipt) {
  const heads = receipt?.source?.heads;
  if (!heads || typeof heads !== "object") return null;
  const isWorkspace = s?.layout >= 3 || (s?.repos && typeof s.repos === "object" && Object.keys(s.repos).length > 0);
  if (isWorkspace) {
    const entries = Object.entries(s.repos ?? {});
    if (!entries.length) return null;
    const byAlias = {};
    for (const [alias, info] of entries) {
      const candidates = typeof info === "string"
        ? [info, alias]
        : [info?.rel, info?.path, s.workspace && info?.path ? path.relative(s.workspace, info.path) : null, alias];
      const key = candidates.find((k) => typeof k === "string" && k.length > 0 && Object.hasOwn(heads, k));
      if (!key || !heads[key]) return null;
      byAlias[alias] = heads[key];
    }
    return headsSnapshot(byAlias);
  }
  return heads["."] ?? null;
}

function repoRelativeFile(filePath, repoDir) {
  if (!filePath || !repoDir) return null;
  const resolveReal = (p) => {
    try { return fs.realpathSync(p); }
    catch {
      try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); }
      catch { return path.resolve(p); }
    }
  };
  const rel = path.relative(resolveReal(repoDir), resolveReal(filePath));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

function runtimeDeclaresStructured(runtime, claim) {
  if (!runtime || typeof runtime !== "object") return false;
  if (Object.hasOwn(runtime.checks ?? {}, claim)) return true;
  const manual = runtime.manual_checks?.[claim];
  return Boolean(manual && typeof manual === "object" && !Array.isArray(manual) && Array.isArray(manual.argv));
}

function buildContractObligations(contracts, { tasks = [], mergeChecks = [], pins = [], runtime = null, referenceOracles = [] } = {}) {
  const oracleAcs = new Set((referenceOracles ?? []).map((o) => o?.ac).filter(Boolean));
  const pinsByClause = new Map();
  const citingAcsByClause = new Map();
  for (const p of pins ?? []) {
    if (!p?.id) continue;
    const m = /^P-(\d+)\./.exec(p.id);
    const ac = p.ac ?? (m ? `AC-${m[1]}` : null);
    const { cites } = pinCitations(p.text);
    for (const cite of cites) {
      if (!pinsByClause.has(cite)) pinsByClause.set(cite, []);
      if (!pinsByClause.get(cite).includes(p.id)) pinsByClause.get(cite).push(p.id);
      if (ac) {
        if (!citingAcsByClause.has(cite)) citingAcsByClause.set(cite, []);
        if (!citingAcsByClause.get(cite).includes(ac)) citingAcsByClause.get(cite).push(ac);
      }
    }
  }
  const checkerForAc = (ac) => {
    const out = [];
    const add = (entry) => { if (entry && !out.includes(entry)) out.push(entry); };
    for (const t of tasks ?? []) {
      for (const c of t.local_checks ?? []) {
        if (c.ac === ac && c.cmd) add(c.cmd);
      }
    }
    for (const c of mergeChecks ?? []) {
      if (c.ac === ac && c.cmd) add(c.cmd);
    }
    if (runtimeDeclaresStructured(runtime, ac)) add(`receipt:${ac}`);
    return out;
  };
  return obligationIds(contracts).map((id) => {
    const dot = id.indexOf(".");
    const ac = id.slice(0, dot);
    const clause = id.slice(dot + 1);
    const c = contracts[ac];
    const predicate = c.ensures?.[clause] ?? c.invariants?.[clause] ?? "";
    const dependencies = [];
    for (const t of tasks ?? []) {
      if (!(t.ac_refs ?? []).includes(ac)) continue;
      for (const f of t.files_line ?? []) {
        if (!dependencies.includes(f)) dependencies.push(f);
      }
    }
    const checkerAcs = [ac];
    for (const citingAc of citingAcsByClause.get(id) ?? []) {
      if (!checkerAcs.includes(citingAc)) checkerAcs.push(citingAc);
    }
    const checker = [];
    for (const a of checkerAcs) {
      for (const entry of checkerForAc(a)) {
        if (!checker.includes(entry)) checker.push(entry);
      }
    }
    const verify = c.verify?.[clause] === "review" ? "review" : "machine";
    return {
      id,
      acceptance_criterion: ac,
      predicate,
      dependencies,
      checker,
      assumptions: [...(c.assumes ?? [])],
      verify,
      pins: [...(pinsByClause.get(id) ?? [])],
      ...(verify === "machine" && oracleAcs.has(ac) ? { oracle: ac } : {}),
    };
  });
}

function commandNamesFile(cmd, normFile) {
  if (!cmd || !normFile) return false;
  if (commandRunsFile) return commandRunsFile(cmd, normFile);
  const pieces = (text) => String(text).replace(/\\\n?/g, "").split(/[\s"'`;&|()<>=]+/).filter(Boolean);
  const beforeSelectors = (piece) => Array.from(piece.matchAll(/:(?=:|\d+(?::\d+)?$)/g), ({ index }) => piece.slice(0, index));
  const wanted = pieces(path.posix.basename(normFile));
  return [cmd, String(cmd).replace(/\\[abefnrtv]/g, " ")].some((reading) => {
    const named = pieces(reading);
    return named.some((_, start) => wanted.every((wantedPiece, i) => {
      const piece = named[start + i] ?? "";
      const readings = i === wanted.length - 1 ? [piece, ...beforeSelectors(piece)] : [piece];
      return readings.some((text) => text === wantedPiece || text.endsWith(`/${wantedPiece}`));
    }));
  });
}

const NO_SPEC_WARNING = "no spec beside the plan: no contract obligations";
const CONTRACT_BLOCKER_PREFIX = "contract obligations outstanding: ";

export function specAcTexts(planPath, planText) {
  for (const f of specCandidates(planPath, planText)) {
    let text;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    const out = {};
    for (const line of visibleLines(text.split("\n"))) {
      const m = stripListMarker(line).match(/^\s*\**\s*(AC-?\d+)\s*\**\s*[:.)—–-]?\s*\**\s*(.+)$/i);
      if (m) out[m[1].toUpperCase().replace(/^AC(\d)/, "AC-$1")] ??= m[2].trim().slice(0, 600);
    }
    if (Object.keys(out).length) return out;
  }
  return {};
}

const acFallback = (a, tasks) => {
  const titles = a.steps.map((n) => tasks.find((t) => t.plan_step === String(n))?.title).filter(Boolean);
  return `${a.ac}, delivered by plan step${a.steps.length > 1 ? "s" : ""} ${a.steps.join(", ")}${titles.length ? `: ${titles.join("; ")}` : ""}`;
};

// ---------- lane QA harness ----------
// Lanes run headless with a full shell. Beyond what the repo's own tooling gives them, each lane gets:
// dependency setup in its fresh worktree, a private headless Playwright MCP (one browser profile per
// lane, so concurrent lanes never share a session), its own dev-server port and a QA artifact dir.
// The typescript-lsp plugin reaches lanes through the claude plugin set, not through MCP.

// Lockfile-driven defaults; pass setup_cmds to create_impl_run to override ([] = none).
function detectSetup(repo) {
  const has = (f) => fs.existsSync(path.join(repo, f));
  let py = "";
  try {
    py = fs.readFileSync(path.join(repo, "pyproject.toml"), "utf8");
  } catch {}
  const cmds = [];
  if (has("uv.lock") || /\[tool\.uv\b/.test(py) || (/\[project\]/.test(py) && !has("poetry.lock") && !has("Pipfile"))) cmds.push("uv sync");
  if (has("pnpm-lock.yaml")) cmds.push("pnpm install --frozen-lockfile");
  else if (has("bun.lock") || has("bun.lockb")) cmds.push("bun install --frozen-lockfile");
  else if (has("yarn.lock")) cmds.push("yarn install --frozen-lockfile");
  else if (has("package-lock.json")) cmds.push("npm ci");
  return cmds;
}

// ${QA_DIR} and ${PORT} in a server's args/env are filled per lane.
const DEFAULT_QA_SERVERS = {
  playwright: { command: "npx", args: ["@playwright/mcp@0.0.83", "--headless", "--isolated", "--output-dir", "${QA_DIR}"] },
};

function laneMcpConfig(servers, vars) {
  const fill = (v) => (typeof v === "string" ? v.replace(/\$\{(QA_DIR|PORT)\}/g, (_, k) => vars[k]) : v);
  const out = {};
  for (const [name, def] of Object.entries(servers)) {
    out[name] = {
      command: fill(def.command),
      args: (def.args ?? []).map(fill),
      ...(def.env ? { env: Object.fromEntries(Object.entries(def.env).map(([k, v]) => [k, fill(v)])) } : {}),
    };
  }
  return { mcpServers: out };
}

// ---------- process records (pidfile: "<pid> <pgid> <lstart>") ----------

// Test seam: how often the costly lookups below ran (a test reads the delta around one call).
export const perfCounters = { completeBlockers: 0, lstart: 0, environmentReceipt: 0, knownIssueShow: 0 };

function lstartOf(pid) {
  perfCounters.lstart++;
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  return r.status === 0 ? r.stdout.trim() : "";
}

function readRec(file) {
  try {
    const m = fs.readFileSync(file, "utf8").split("\n")[0].trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    return m ? { pid: Number(m[1]), pgid: Number(m[2]), start: m[3].trim() } : null;
  } catch {
    return null;
  }
}

// Alive only if the group/pid still exists AND the leader's start time matches (pid-reuse guard).
// A dead leader with surviving group members still counts: a pgid cannot be reused while members live.
function recAlive(rec) {
  if (!rec) return false;
  const leads = rec.pgid === rec.pid;
  try {
    process.kill(leads ? -rec.pgid : rec.pid, 0);
  } catch (err) {
    if (err.code !== "EPERM") return false;
  }
  const s = lstartOf(rec.pid);
  return s ? s === rec.start : leads;
}

const killRec = (rec, sig) => {
  try {
    process.kill(rec.pgid === rec.pid ? -rec.pgid : rec.pid, sig);
  } catch {}
};

async function killRecs(recs) {
  const live = recs.filter(recAlive);
  for (const r of live) killRec(r, "SIGTERM");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && live.some(recAlive)) await sleep(100);
  let killed = 0;
  for (const r of live) {
    if (recAlive(r)) killRec(r, "SIGKILL");
    killed++;
  }
  return killed;
}

// ---------- registration ----------

// The attester lock of the model-routing plan (step 5): in `live`, an earlier attestation of this task that ran
// the fixed settings (`ran_tier` null — a fallback, the kill switch, routing off or a shadow attestation) and
// returned PARTIAL or NOT-FIXED holds every later attestation of the task at the fixed settings, because no tier
// can be shown at least as strong as the settings that found the defect. Outside `live` the lock does not apply
// (a shadow attestation keeps making its request). A record that cannot be read throws, so the caller's pre-read
// counts the lock as holding. Exported for P-7.7. Every attestation of a run writes its own stamp on the task
// (`attest_runs`: the verdict and the tier it launched at); a run's state is read only by the format that wrote it
// (TRACKER_FORMAT), so the stamps are the whole history and nothing is recovered from older records.
export function attestationLocked(task, mode) {
  if (mode !== "live") return false;
  const runs = task?.attest_runs;
  if (runs === undefined || runs === null) return false;
  if (!Array.isArray(runs)) throw new Error("task.attest_runs is not a list");
  return runs.some((r) => (r?.verdict === "PARTIAL" || r?.verdict === "NOT-FIXED") && (r?.ran_tier ?? null) === null);
}

// ---------- Verification obligations (preflight-lifecycle step 2) ----------
// ---------- Markdown, as CommonMark reads it (one reader for every plan line the harness takes commands or paths from) ----------
// Verification and Repos list items are read from markdown-it tokens (listItems); the other line readers use listItemText.
// The code spans of a line: a run of n backticks opens a span only the next run of exactly n backticks closes (backslashes
// inside a span are literal text), so ``MODE=`pwd` ./x.sh`` is one span. Outside a span a backslash escapes the next ASCII
// punctuation character, so an escaped backtick is literal text and only the rest of its run can open a span. A run with no
// closer is text. One leading and one trailing space are stripped when both are present and the content is not all spaces.
// Returns [{text, start, end}] with end the index just past the closing run.
export function codeSpans(line) {
  const s = String(line ?? "");
  const out = [];
  const runAt = (k) => { let e = k; while (s[e] === "`") e++; return e - k; };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length && /[!-\/:-@[-`{-~]/.test(s[i + 1])) { i += 2; continue; }
    if (ch !== "`") { i++; continue; }
    const n = runAt(i);
    let j = i + n, close = -1;
    while (j < s.length) {
      if (s[j] !== "`") { j++; continue; }
      const m = runAt(j);
      if (m === n) { close = j; break; }
      j += m;
    }
    if (close < 0) { i += n; continue; }
    let text = s.slice(i + n, close);
    if (text.length >= 2 && text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text)) text = text.slice(1, -1);
    out.push({ text, start: i, end: close + n });
    i = close + n;
  }
  return out;
}
// The commands or paths a line holds: its code spans, surrounding whitespace removed, blank ones dropped.
function spansOf(cell) {
  return codeSpans(cell).map((c) => c.text.trim()).filter(Boolean);
}
// A line that holds nothing but non-empty code spans (optionally as a list item), separated by spaces, commas or semicolons.
function spansOnly(line) {
  const s = stripListMarker(line);
  const spans = codeSpans(s);
  if (!spans.length || spans.some((c) => !c.text.length)) return false;
  let rest = "", at = 0;
  for (const c of spans) { rest += s.slice(at, c.start); at = c.end; }
  return /^[\s,;]*$/.test(rest + s.slice(at));
}
// parsePlan turns every non-manual Verification bullet with a backticked span into one obligation
// {claim, cmd, bullet, state: "active"|"deferred"|"blocked", waiting_on, named_paths, reason?}. `cmd` is the span pickCheck
// chose, else the first span, repo-qualified as `verification` stores it; `claim = commandClaim(cmd)` in every state, so
// activation never changes it (D14). The producer of a missing named path comes from the steps' `Files:` lines (D8): one
// step defers on it, several are a plan problem, none blocks. An `after step N[, step M]` suffix adds prerequisites (D9).
function verificationObligation({ bullet, spans, after, check, home, where, commit, steps, stepNums, problems }) {
  const span = check ?? spans[0];
  const cmd = withRepo(home, span);
  // a multi-repo plan resolves named paths in the bullet's own repo: only that repo's steps produce them
  const ownSteps = steps.filter((st) => !home || st.repo === home);
  const namedPaths = namedPathsOf(span, new Set(ownSteps.flatMap((st) => st.files_line ?? [])));
  const waiting = new Set();
  let reason = null;
  for (const p of namedPaths) {
    if (!pathMissing(where, commit, p)) continue;
    const producers = ownSteps.filter((st) => (st.files_line ?? []).some((f) => path.posix.normalize(f) === p));
    if (producers.length > 1) problems.push(`Verification \`${span}\`: ${p} is missing and declared by several steps (${producers.map((st) => `T-${st.n}`).join(", ")}); one step must produce it`);
    else if (producers.length === 1) waiting.add(producers[0].n);
    else reason ??= `no declared producer for ${p}`;
  }
  if (after) {
    const unknown = after.filter((n) => !stepNums.has(n));
    if (unknown.length) problems.push(`Verification bullet names unknown step ${unknown.join(", ")}: \`${span}\` ("after step ${unknown.join(", ")}" is not in Steps)`);
    for (const n of after) if (stepNums.has(n)) waiting.add(n);
  }
  const state = reason ? "blocked" : waiting.size ? "deferred" : "active";
  return {
    claim: Orb.commandClaim(cmd), cmd, bullet: bullet.slice(0, 140), state,
    waiting_on: [...waiting].sort((x, y) => x - y).map((n) => `T-${n}`),
    named_paths: namedPaths,
    ...(reason ? { reason } : {}),
  };
}

// The paths a Verification command names, read only by the shell parser (check-delta's firstSimpleCommand, the vendored
// mvdan/sh): its first simple command's args, so assignments, redirections, `!`, comments, here-documents and the content of
// substitutions are never words. A command that starts with `cd`, or a line the parser cannot read, names nothing. Only a
// literal word names a path (no quoted or escaped part, no expansion, no glob character). The program word names a path when
// it also contains "/" and is not absolute or ~-prefixed; an operand does when it exactly equals a path some step's `Files:`
// declares (an undeclared operand may be an output). Every candidate and every `Files:` entry is compared after
// path.posix.normalize, so `././scripts/x/check.sh` names scripts/x/check.sh.
export function namedPathsOf(span, declared) {
  const first = firstSimpleCommand?.(String(span ?? ""));
  if (!first) return [];
  const [prog, ...operands] = first.words;
  if (!prog || prog.value === "cd") return []; // value is after quote removal: `"cd" dir` is cd too
  declared = new Set([...declared].map((d) => path.posix.normalize(d)));
  const bare = (t) => path.posix.normalize(t);
  const out = [];
  if (prog.literal && prog.value.includes("/") && !prog.value.startsWith("/") && !prog.value.startsWith("~")) out.push(bare(prog.value));
  for (const op of operands) {
    if (op.literal && declared.has(bare(op.value)) && !out.includes(bare(op.value))) out.push(bare(op.value));
  }
  return out;
}

// A path the environment provides rather than a step: one git ignores, or one under a package manager's install directory
// (a node_modules/ segment, vendor/bin/), which the recipe's setup installs even in a repo that does not ignore it.
function environmentProvided(dir, p) {
  const rel = path.posix.normalize(String(p ?? ""));
  if (rel.split("/").includes("node_modules") || rel.startsWith("vendor/bin/")) return true;
  return Boolean(dir) && spawnSync("git", ["-C", dir, "check-ignore", "-q", "--no-index", "--", rel]).status === 0;
}

// A named path is missing when it is absent from the base commit's tree and the environment does not provide it: an
// ignored path, or one under node_modules/ or vendor/bin/ such as node_modules/.bin/eslint, is installed by setup, never
// missing (review F-045, F-016). A copy only in the checkout's working tree is not at the base, so it counts as missing;
// the working tree decides only when the base commit cannot be read.
function pathMissing(dir, commit, p) {
  if (!dir) return false;
  if (environmentProvided(null, p)) return false;
  const r = commit
    ? spawnSync("git", ["-C", dir, "ls-tree", "-z", "--full-tree", commit, "--", p], { encoding: "utf8", env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" } })
    : null;
  if (r?.status === 0) {
    if (r.stdout.split("\0").some((e) => e.includes("\t") && e.slice(e.indexOf("\t") + 1) === p)) return false;
  } else if (fs.existsSync(path.join(dir, p))) return false;
  return spawnSync("git", ["-C", dir, "check-ignore", "-q", "--no-index", "--", p]).status !== 0;
}

// The task that carries a producer's work now: a task closed in favour of another hands it to that one; one resolved
// on_base or waived produces nothing, so an obligation waiting on it is never activated by it (null).
function producerOf(s, id, seen = new Set()) {
  const t = s.tasks.find((x) => x.id === id);
  if (!t || seen.has(id)) return null;
  if (t.status !== "skipped") return t;
  seen.add(id);
  return t.resolution?.by_task ? producerOf(s, t.resolution.by_task, seen) : null;
}
// The lanes of this merge that land a producer's work: its own lane, or the repair lane of its conflicted branch.
function landingLanes(s, id, lanes) {
  const t = producerOf(s, id);
  if (!t) return [];
  const branch = lastDoneLane(s, t)?.branch;
  return lanes.filter((l) => l.task_id === t.id || (branch && s.tasks.some((x) => x.id === l.task_id && x.source === "merge-conflict" && x.conflict_branch === branch))).map((l) => l.id);
}
export const taskLanded = (s, id) => {
  const t = producerOf(s, id);
  if (!t) return closedWithoutProducer(s, id);
  return !OPEN_TASK.has(t.status) && !unlanded(s, t);
};
// A task closed on_base (its work is on the run's base) or waived (dropped on purpose) hands its work to no task, so
// nothing will ever land in its place: it counts as landed, and what waited on it runs from the next merge on.
function closedWithoutProducer(s, id, seen = new Set()) {
  const t = s.tasks.find((x) => x.id === id);
  if (!t || t.status !== "skipped" || seen.has(id)) return false;
  seen.add(id);
  if (t.resolution?.by_task) return closedWithoutProducer(s, t.resolution.by_task, seen);
  return ["on_base", "waived"].includes(t.resolution?.kind);
}
// Activation (D15): a deferred Verification obligation joins a merge once every task it waits on has landed or lands in
// this merge (`lanes`, the manifest's), the rule splitMergeChecks applies to an AC's merge check. An activated one names
// the lanes it needs to land here; the others wait, naming the tasks that have not landed.
export function splitVerificationObligations(s, lanes = []) {
  const activated = [];
  const deferred = [];
  for (const o of s.verification_obligations ?? []) {
    if (o.state !== "deferred") continue;
    const open = o.waiting_on.filter((id) => !taskLanded(s, id));
    const landing = open.map((id) => landingLanes(s, id, lanes));
    if (landing.every((ids) => ids.length)) activated.push({ claim: o.claim, cmd: o.cmd, ...(o.check_kind ? { check_kind: o.check_kind } : {}), strategy: "absolute", named_paths: o.named_paths ?? [], waiting_on: o.waiting_on, lanes: uniqArr(landing.flat()) });
    else deferred.push({ claim: o.claim, cmd: o.cmd, waiting_on: o.waiting_on });
  }
  return { activated, deferred };
}

// used by the build modules, not part of impl.mjs's own exports
export {
  ATTESTERS, ATTEST_RE, COMPARATOR_VERSION, CONTRACT_BLOCKER_PREFIX, DEFAULTS, DEFAULT_QA_SERVERS, DOC_PATH_RE,
  EXECUTORS, FLAG_RE, FSYNC, GATE_ROLES, LANE_ACTIVE, LANE_TERMINAL, LEGACY_NOTE, LIGHT_GATE_MAX_LINES,
  MAX_CANDIDATES, NO_SPEC_WARNING, OPEN_TASK, OUTCOMES, PLAN_RE, REPAIR_SOURCES, SERVER_ROOT, acFallback,
  acsOf, buildContractObligations, buildEffortFor, classifyObservation, commandNamesFile, defaultGateLanes,
  detectSetup, environmentReceipt, failureSignatureList, failureSignatures, findSpec, gateMode, gateRoster,
  gateVerdict, heldBack, heldRefusal, holdTimeoutHint, infrastructureFailure, judgeDelta, killRecs,
  laneMcpConfig, lastDoneLane, listItemText, liveAcs, logObservation, observationOf, parsePins, pathMissing,
  readRec, recAlive, repoRelativeFile, resolves, runtimeDeclaresStructured, scanRepros, sectionByPrefix,
  sections, sha256, shellFirstProgram, signatureDelta, tail, taskNum, taskPaths, uniqArr, unlanded, withRepo,
  withoutBuildsOn,
};
