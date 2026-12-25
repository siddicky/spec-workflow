import crypto from "node:crypto";
import MarkdownIt from "markdown-it";
import YAML from "yaml";

const MD = new MarkdownIt({ html: true });
const HIDDEN_BLOCKS = new Set(["fence", "code_block", "html_block"]);
const LONE_CR = "\uE000";
const LINE_END_RE = /\r?\n/;
const BULLET_RE = /^\s*(?:[-*+]|\d{1,9}[.)])\s+([^\n]*)$/;
const AC_LINE_RE = /^\s*\**\s*(AC-?\d+)\s*\**\s*[:.)—–-]?\s*\**\s*(.+)$/i;
const RAW_AC_RE = /^\s*ac\s*:\s*["']?(AC-\d+)["']?\s*(?:#.*)?$/m;
const AC_ID_RE = /^AC-\d+$/;
const ASSUME_ID_RE = /^A-\d+$/;
const ALLOWED_KEYS = new Set(["ac", "requires", "ensures", "invariants", "assumes", "verify"]);
const CLAUSE_SECTIONS = [
  ["requires", /^R\d+$/, "R"],
  ["ensures", /^E\d+$/, "E"],
  ["invariants", /^I\d+$/, "I"],
];
const PROPERTY_PREFIX_RE = /^\[\s*property\s*:\s*[\w-]*\s*\]\s*/i;
const CITE_BRACKET_RE = /^\[\s*(AC-\d+\.[REI]\d+(?:\s*,\s*AC-\d+\.[REI]\d+)*)\s*\]\s*([\s\S]*)$/;
const PIN_LINE_RE = /^\s*[*_`]*\s*(P-[\w.]+)[*_`]*\s*[:—–-]?\s*([^\n]*)$/i;
const PIN_ID_RE = /^P-(\d+)\.(\d+)$/;
const BEGINS_WITH_PIN_ID_RE = /^[*_`]*\s*P-\d+\.\d+/i;
const BEGINS_OWN_PIN_RE = /^[*_`]*\s*P-\d+\.\d+[\w.]*[*_`]*\s*[*_]*[:[\p{Pd}]/iu;
const PIN_PROPERTY_RE = /^\[\s*property\s*:\s*([\w-]*)\s*\]\s*([^\n]*)$/i;
const PIN_COVERS_RE = /^\s+[*_]*covers[*_]*\s*:\s*([^\n]*)$/i;
const PIN_NO_TEST_RE = /^\s*[*_`]*\s*(AC-?\d+)[*_`]*\s*:\s*[*_`]*no\s+tests?[*_`]*\s*:?\s*([^\n]*)$/i;
const TWIN_KINDS = [
  { field: "wrong_answer", label: "Wrong answer:", begins: /^wrong\s+answer[^\p{L}\p{N}:]*:/iu },
  { field: "no_twin", label: "no twin:", begins: /^no\s+twin[^\p{L}\p{N}:]*:/iu },
];
const TWIN_TEXT_RE = /^([*_]*)(?:wrong\s+answer|no\s+twin)\s*:\s*\1\s*([^\n]*)$/i;
const MARKERS_RE = /[*_`~\p{Cf}]/gu;
const BLOCK_PREFIX_RE = /^(?:[\s#>|]|(?:[-*+]|\d{1,9}[.)]|\[[xX]\])\s)+/;
const TABLE_DELIMITER_RE = /^[-|:\s]*-[-|:\s]*$/;
const BLOCK_START_RE = /^(?:[#>|<]|`{3}|~{3}|(?:[-*+]|\d+[.)])(?:\s|$)|[-=*_\s]+$)/;
const IN_TRACE_TABLE = Symbol("inTraceTable");
const UNMAPPED_DISPOSITION = "block: approved postcondition not discharged";

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function listItemText(line) {
  const m = BULLET_RE.exec(String(line ?? ""));
  return m ? m[1] : null;
}

function stripListMarker(line) {
  return listItemText(line) ?? String(line ?? "");
}

function parseMarkdown(lines) {
  const src = lines.map((l) => String(l ?? ""));
  const env = {};
  const tokens = MD.parse(src.map((l) => l.replaceAll("\r", LONE_CR)).join("\n"), env);
  const visible = [...src];
  const find = (str, from, end) => {
    for (let l = from.l; l < end && l < visible.length; l++) {
      const i = visible[l].indexOf(str, l === from.l ? from.c : 0);
      if (i >= 0) return { l, c: i };
    }
    return null;
  };
  let row = null;
  for (const t of tokens) {
    if (t.type === "tr_open") row = t.map;
    if (HIDDEN_BLOCKS.has(t.type) && t.map) {
      for (let i = t.map[0]; i < t.map[1] && i < visible.length; i++) visible[i] = "";
      continue;
    }
    if (t.type !== "inline" || !t.children?.some((c) => c.type === "html_inline")) continue;
    const [start, end] = t.map ?? row ?? [];
    if (start === undefined) continue;
    const before = visible.slice(start, end);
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
        visible[first.l] = visible[first.l].slice(0, first.c) + visible[first.l].slice(first.c + frags[0].length);
        at = first;
        continue;
      }
      const lastL = first.l + frags.length - 1;
      if (lastL >= end) continue;
      const last = frags[frags.length - 1];
      const j = visible[lastL].indexOf(last);
      if (j < 0) continue;
      visible[first.l] = visible[first.l].slice(0, first.c);
      for (let l = first.l + 1; l < lastL; l++) visible[l] = "";
      const prefix = visible[lastL].match(/^[\s>]*/)[0];
      visible[lastL] = prefix + visible[lastL].slice(j + last.length);
      at = { l: lastL, c: prefix.length };
    }
    for (let l = start; l < end; l++) {
      if (visible[l] !== before[l - start] && !visible[l].replace(/[\s>]/g, "")) visible[l] = "";
    }
  }
  return { tokens, visible, references: env.references ?? {} };
}

function h2SectionRanges(tokens, lineCount, title) {
  const heads = [];
  tokens.forEach((t, i) => {
    if (t.type === "heading_open" && t.tag === "h2" && t.level === 0 && t.markup === "##") heads.push(i);
  });
  const ranges = [];
  for (let k = 0; k < heads.length; k++) {
    const i = heads[k];
    const heading = tokens[i + 1]?.content.replaceAll(LONE_CR, "\r").trim().toLowerCase();
    if (heading !== title) continue;
    const next = heads[k + 1];
    ranges.push([tokens[i].map[1], next === undefined ? lineCount : tokens[next].map[0]]);
  }
  return ranges;
}

function extractAcs(tokens, visible) {
  const acs = [];
  const seen = new Set();
  for (const [from, to] of h2SectionRanges(tokens, visible.length, "acceptance criteria")) {
    for (const line of visible.slice(from, to)) {
      const m = stripListMarker(line).match(AC_LINE_RE);
      if (!m) continue;
      const id = m[1].toUpperCase().replace(/^AC(\d)/, "AC-$1");
      if (!seen.has(id)) {
        seen.add(id);
        acs.push(id);
      }
    }
  }
  return acs;
}

function formatYamlError(err) {
  return String(err?.message ?? err)
    .split(LINE_END_RE)
    .map((l) => l.trim())
    .filter((l) => l && !/^\^+$/.test(l))
    .join(" ");
}

function rawAcHint(text, blockNum) {
  const m = RAW_AC_RE.exec(text);
  return m ? { label: m[1], ac: m[1] } : { label: `block ${blockNum}`, ac: null };
}

export function parseSpecContracts(specText, { requireObligationClause = true } = {}) {
  const lines = String(specText ?? "").split(LINE_END_RE);
  const { tokens, visible } = parseMarkdown(lines);
  const acs = extractAcs(tokens, visible);
  const acSet = new Set(acs);
  const contracts = {};
  const problems = [];
  const seenAcs = new Set();

  let blockNum = 0;
  for (const token of tokens) {
    if (token.type !== "fence" || token.info.trim() !== "contract") continue;
    blockNum += 1;
    const body = token.content.replaceAll(LONE_CR, "\r");

    let raw;
    try {
      raw = YAML.parse(body, { uniqueKeys: true });
    } catch (err) {
      const { label, ac } = rawAcHint(body, blockNum);
      if (ac) {
        if (seenAcs.has(ac)) delete contracts[ac];
        seenAcs.add(ac);
      }
      problems.push(`${label}: invalid YAML: ${formatYamlError(err)}`);
      continue;
    }

    if (!isPlainObject(raw)) {
      problems.push(`block ${blockNum}: contract block must be a YAML mapping`);
      continue;
    }

    const validAc = typeof raw.ac === "string" && AC_ID_RE.test(raw.ac);
    const ac = validAc ? raw.ac : null;
    const label = ac ?? `block ${blockNum}`;
    const blockProblems = [];

    if (!validAc) {
      blockProblems.push(`${label}: missing or invalid ac (expected AC-<n>)`);
    } else {
      if (!acSet.has(ac)) blockProblems.push(`${ac}: not an AC of the spec`);
      if (seenAcs.has(ac)) {
        blockProblems.push(`${ac}: duplicate contract block`);
        delete contracts[ac];
      }
      seenAcs.add(ac);
    }

    for (const key of Object.keys(raw)) {
      if (!ALLOWED_KEYS.has(key)) blockProblems.push(`${label}: unknown key ${key}`);
    }

    const sections = { requires: {}, ensures: {}, invariants: {} };
    for (const [name, idRe, prefix] of CLAUSE_SECTIONS) {
      const val = raw[name];
      if (val === undefined || val === null) continue;
      if (!isPlainObject(val)) {
        blockProblems.push(`${label}: ${name} must be a mapping`);
        continue;
      }
      for (const [cid, text] of Object.entries(val)) {
        if (!idRe.test(cid)) {
          blockProblems.push(`${label}: invalid clause id ${cid} in ${name} (expected ${prefix}<n>)`);
          continue;
        }
        if (typeof text !== "string" || !text.trim()) {
          blockProblems.push(`${label}: ${name}.${cid} must be non-empty text`);
          continue;
        }
        sections[name][cid] = text.trim();
      }
    }

    const assumes = [];
    if (raw.assumes !== undefined && raw.assumes !== null) {
      if (!Array.isArray(raw.assumes)) {
        blockProblems.push(`${label}: assumes must be a list of A-<n> ids`);
      } else {
        for (const item of raw.assumes) {
          if (typeof item !== "string" || !ASSUME_ID_RE.test(item)) {
            blockProblems.push(`${label}: invalid assumes id ${JSON.stringify(item)} (expected A-<n>)`);
          } else {
            assumes.push(item);
          }
        }
      }
    }

    const verify = {};
    if (raw.verify !== undefined && raw.verify !== null) {
      if (!isPlainObject(raw.verify)) {
        blockProblems.push(`${label}: verify must be a mapping`);
      } else {
        for (const [cid, mode] of Object.entries(raw.verify)) {
          if (!Object.hasOwn(sections.ensures, cid) && !Object.hasOwn(sections.invariants, cid)) {
            blockProblems.push(`${label}: verify entry ${cid} does not name an ensures or invariant clause`);
          } else if (mode !== "review") {
            blockProblems.push(`${label}: verify entry ${cid} must be "review"`);
          } else {
            verify[cid] = "review";
          }
        }
      }
    }

    if (requireObligationClause && Object.keys(sections.ensures).length === 0 && Object.keys(sections.invariants).length === 0) {
      blockProblems.push(`${label}: contract must declare at least one ensures or invariant clause`);
    }

    if (blockProblems.length) {
      problems.push(...blockProblems);
    } else {
      contracts[ac] = {
        ac,
        requires: sections.requires,
        ensures: sections.ensures,
        invariants: sections.invariants,
        assumes,
        verify,
      };
    }
  }

  const missing = acs.filter((ac) => !seenAcs.has(ac));
  return { acs, contracts, missing, problems };
}

const ASSUMPTION_ENTRY_KEYS = new Set(["claim", "check"]);
const ASSUMPTIONS_LABEL = "assumptions block";

function isNonEmptyString(value) {
  return typeof value === "string" && value !== "";
}

function isRegistryMapping(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function readAssumptionEntry(id, entry, problems) {
  if (!isRegistryMapping(entry)) {
    problems.push(`${id}: claim must be a non-empty string`);
    return null;
  }
  for (const key of Object.keys(entry)) {
    if (!ASSUMPTION_ENTRY_KEYS.has(key)) problems.push(`${id}: unknown key ${key}`);
  }
  const hasCheck = Object.hasOwn(entry, "check");
  const claimOk = isNonEmptyString(entry.claim);
  const checkOk = !hasCheck || isNonEmptyString(entry.check);
  if (!claimOk) problems.push(`${id}: claim must be a non-empty string`);
  if (!checkOk) problems.push(`${id}: check must be a non-empty string`);
  if (!claimOk || !checkOk) return null;
  return hasCheck ? { claim: entry.claim, check: entry.check } : { claim: entry.claim };
}

function readAssumptionRegistry(raw) {
  if (!isRegistryMapping(raw)) return { assumptions: {}, problems: [`${ASSUMPTIONS_LABEL}: must be a YAML mapping of A-<n> ids`] };
  const assumptions = {};
  const problems = [];
  for (const [id, entry] of Object.entries(raw)) {
    if (!ASSUME_ID_RE.test(id)) {
      problems.push(`bad assumption id ${id}`);
      continue;
    }
    assumptions[id] = readAssumptionEntry(id, entry, problems);
  }
  return problems.length ? { assumptions: {}, problems } : { assumptions, problems };
}

export function parseSpecAssumptions(specText) {
  const lines = String(specText ?? "").split(LINE_END_RE);
  const { tokens } = parseMarkdown(lines);
  const ranges = h2SectionRanges(tokens, lines.length, "assumptions");
  const blocks = tokens.filter(
    (t) => t.type === "fence" && t.info.trim() === "assumptions" && t.map && ranges.some(([from, to]) => t.map[0] >= from && t.map[0] < to),
  );
  if (blocks.length === 0) return { assumptions: {}, problems: [] };
  if (blocks.length > 1) return { assumptions: {}, problems: ["more than one assumptions block"] };
  let raw;
  try {
    raw = YAML.parse(blocks[0].content.replaceAll(LONE_CR, "\r"), { uniqueKeys: true });
  } catch (err) {
    return { assumptions: {}, problems: [`${ASSUMPTIONS_LABEL}: invalid YAML: ${formatYamlError(err)}`] };
  }
  return readAssumptionRegistry(raw);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function contractSha256(contracts) {
  return crypto.createHash("sha256").update(canonicalJson(contracts ?? {})).digest("hex");
}

export function assumptionsSha256(assumptions) {
  return crypto.createHash("sha256").update(canonicalJson(assumptions ?? {})).digest("hex");
}

function numericSuffixOrder(prefixRe) {
  return (a, b) => {
    const na = Number(String(a).replace(prefixRe, ""));
    const nb = Number(String(b).replace(prefixRe, ""));
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return String(a).localeCompare(String(b));
  };
}

const acOrder = numericSuffixOrder(/^AC-/i);
const clauseOrder = numericSuffixOrder(/^[REI]/i);

export function obligationIds(contracts) {
  const ids = [];
  for (const ac of Object.keys(contracts ?? {}).sort(acOrder)) {
    const c = contracts[ac];
    if (!c) continue;
    for (const id of Object.keys(c.ensures ?? {}).sort(clauseOrder)) ids.push(`${ac}.${id}`);
    for (const id of Object.keys(c.invariants ?? {}).sort(clauseOrder)) ids.push(`${ac}.${id}`);
  }
  return ids;
}

export function pinCitations(pinText) {
  const afterProp = String(pinText ?? "").trim().replace(PROPERTY_PREFIX_RE, "");
  const m = CITE_BRACKET_RE.exec(afterProp);
  if (!m) return { cites: [], rest: afterProp };
  return { cites: m[1].split(/\s*,\s*/), rest: m[2].trim() };
}

function extractH2Sections(tokens, visible) {
  const heads = [];
  tokens.forEach((t, i) => {
    if (t.type === "heading_open" && t.tag === "h2" && t.level === 0 && t.markup === "##") heads.push(i);
  });
  const out = {};
  for (let k = 0; k < heads.length; k++) {
    const i = heads[k];
    const next = heads[k + 1];
    const from = tokens[i].map[1];
    const to = next === undefined ? visible.length : tokens[next].map[0];
    const name = tokens[i + 1]?.content.replaceAll(LONE_CR, "\r").trim().toLowerCase() ?? "";
    out[name] = visible.slice(from, to);
  }
  return out;
}

function sectionMatching(secs, pred) {
  const key = Object.keys(secs).find(pred);
  return key ? secs[key] : null;
}

function splitTableRow(line) {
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

function parseTraceTableAcNums(lines) {
  const nums = new Set();
  for (const line of lines ?? []) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = splitTableRow(line);
    if (cells.length < 3 || /^:?-{2,}:?$/.test(cells[0]) || /^ac$/i.test(cells[0])) continue;
    const m = cells[0].replace(/[`*]/g, "").trim().match(/^AC-?(\d+)/i);
    if (m) nums.add(Number(m[1]));
  }
  return nums;
}

const TAB_STOP = 4;
const columnAfter = (prefix) => [...prefix].reduce((column, char) => column + (char === "\t" ? TAB_STOP - (column % TAB_STOP) : 1), 0);
const indentOf = (line) => columnAfter(line.match(/^\s*/)[0]);

// markdown-it's own rule drops a space from each side of a code span, and its tokens do not say that it did.
function codeAsWritten(state, silent) {
  const [run] = /^`*/.exec(state.src.slice(state.pos, state.posMax));
  if (!run) return false;
  const span = /^(`+)(?!`)([^]*?[^`])\1(?!`)/.exec(state.src.slice(state.pos, state.posMax));
  if (!silent && span) {
    const token = state.push("code_inline", "code", 0);
    token.markup = run;
    token.content = span[2];
  } else if (!silent) state.push("code_open", "", 0).markup = run;
  state.pos += (span?.[0] ?? run).length;
  return true;
}

const TWIN_MD = new MarkdownIt({ html: true });
TWIN_MD.inline.ruler.at("backticks", codeAsWritten);
const twinTokens = (source, references) => TWIN_MD.parseInline(source.replaceAll("\r", LONE_CR), { references })[0].children;

const readableText = ({ type, markup, content }) => {
  if (type === "text") return content.replaceAll(LONE_CR, "\r");
  if (type === "code_inline" && !content.includes("\n")) return `${markup}${content.replaceAll(LONE_CR, "\r")}${markup}`;
  if (type === "softbreak") return " ";
  return /^(?:em|strong)_(?:open|close)$/.test(type) ? "" : null;
};

const renderedText = (token) => {
  if (token.type === "image") return token.content;
  return readableText(token) ?? (/^(?:link|s)_(?:open|close)$/.test(token.type) ? "" : " ");
};
const textFromFirstWord = (tokens) => tokens.map(renderedText).join("").replace(MARKERS_RE, "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

/** Whether a heading's source, as Markdown renders it, begins with the word "pins" after any characters that are no letter or digit. */
const isRenderedPinsHeading = (source, references) => /^pins\b/i.test(textFromFirstWord(twinTokens(source, references)));

/**
 * Every "Pins" section of a plan, in the plan's order, for every reader of its pins. A section ends at the next h2 heading; an
 * underlined heading does not end one that a "##" heading started.
 * @param {{tokens: object[], visible: string[], lines: string[], references: object}} plan its markdown-it block tokens, its
 *   lines without their hidden regions, the same lines as written, and its link reference definitions
 * @returns {{visible: string[], source: string[]}[]}
 */
export function pinsSectionsOf({ tokens, visible, lines, references }) {
  const ranges = [];
  let open = null;
  tokens.forEach((token, i) => {
    if (token.type !== "heading_open" || token.tag !== "h2" || token.level !== 0) return;
    const startsSection = token.markup === "##";
    if (open?.startsSection && !startsSection) return;
    if (open) open.to = token.map[0];
    const { content } = tokens[i + 1];
    const isPins = /^pins\b/i.test(content.replaceAll(LONE_CR, "\r").trim()) || isRenderedPinsHeading(content, references);
    open = isPins ? { startsSection, from: token.map[1], to: lines.length } : null;
    if (open) ranges.push(open);
  });
  return ranges.map(({ from, to }) => ({ visible: visible.slice(from, to), source: lines.slice(from, to) }));
}

function twinLabel(line, references) {
  const tokens = twinTokens(line.replace(BLOCK_PREFIX_RE, "").trim(), references);
  const text = textFromFirstWord(tokens);
  const kind = TWIN_KINDS.find(({ begins }) => begins.test(text));
  if (!kind) return null;
  const hasCode = tokens.some(({ type, content }) => type === "code_inline" && content.trim());
  return { kind, isEmpty: !hasCode && !text.replace(kind.begins, "").trim() };
}

function twinValue({ isEmpty, source }, references) {
  if (isEmpty) return "";
  const parts = twinTokens(source, references).map(readableText);
  return parts.includes(null) ? null : TWIN_TEXT_RE.exec(parts.join(""))?.[2].trim() ?? null;
}

function twinLineProblem({ id, twins, unread, unreadPin }, references) {
  if (unreadPin) return `${id}: cannot read the line "${unreadPin}" as a pin`;
  if (!twins.length) return `${id}: has no "Wrong answer: <what a wrong implementation gives for the same case>" line and no "no twin: <reason>" line`;
  const [twin] = twins;
  const { kind } = twin;
  if (twins.some((other) => other.kind !== kind)) return `${id}: has both a "Wrong answer:" and a "no twin:" line; keep one`;
  if (twins.length > 1) return `${id}: has ${twins.length} "${kind.label}" lines; keep one`;
  const value = twinValue(twin, references);
  if (value === "") return `${id}: its "${kind.label}" line is empty; write its text on the same line`;
  const line = value === null ? twin.source.replaceAll("\n", " ") : unread;
  return line ? `${id}: cannot read the line "${line}" under it` : null;
}

function twinFields({ twins }, references) {
  const fields = {};
  for (const twin of twins) {
    const value = twinValue(twin, references);
    if (value) fields[twin.kind.field] ??= value;
  }
  return fields;
}

function writtenPinId(line) {
  const id = PIN_LINE_RE.exec(stripListMarker(line))?.[1].toUpperCase().replace(/\.+$/, "") ?? "";
  return /^P-\d/.test(id) ? id : null;
}

function unreadPinId(line, references) {
  const text = textFromFirstWord(twinTokens(line.replace(BLOCK_PREFIX_RE, "").trim(), references));
  return /^P-\d+\.\d+/i.exec(text)?.[0].toUpperCase() ?? null;
}

/**
 * Reads the `Wrong answer: <text>` and `no twin: <reason>` lines of a "## Pins" section, for every reader of it.
 * @param {string[]} visible the section's lines without their hidden regions
 * @param {string[]} source the same lines as written
 * @param {object} references the plan's link reference definitions, as markdown-it collects them
 * @returns {{pins: Map<number, {id: string, fields: {wrong_answer?: string, no_twin?: string}, problem: string | null}>, taken: Set<number>}}
 *   `pins`: by line index, every line that begins a pin, a repeated id included; `problem` is null when the pin has exactly one
 *   line that says something and none that cannot be read, and its own line is one that the readers take as a pin.
 *   `taken`: the indexes of lines that are no part of any pin's behaviour.
 */
export function readPinTwins(visible, source, references) {
  const begun = new Map();
  const taken = new Set();
  let pin = null;
  let isUnder = false;
  let isAfterTwin = false;
  let open = null;
  const cannotRead = (line) => { if (pin) pin.unread ??= line; };
  visible.forEach((line, i) => {
    const written = source[i].trim();
    const isBlock = BLOCK_START_RE.test(written) || TABLE_DELIMITER_RE.test(written);
    isUnder &&= indentOf(source[i]) > pin.indent;
    if (!line.trim()) {
      if (written && ((isUnder && isAfterTwin) || twinLabel(source[i], references))) cannotRead(written);
      isUnder = isAfterTwin = false;
      open = null;
      return;
    }
    const text = stripListMarker(line).trimStart();
    const label = twinLabel(line, references);
    if (label) {
      open = {
        ...label,
        source: stripListMarker(source[i]).trim(),
        column: columnAfter(line.slice(0, line.length - text.length)),
        isListItem: listItemText(line) !== null,
      };
      isAfterTwin = true;
      taken.add(i);
      if (isUnder) pin.twins.push(open);
      else cannotRead(written);
      return;
    }
    if (PIN_COVERS_RE.test(line)) {
      open = null;
      return;
    }
    const beginsOwnPin = BEGINS_OWN_PIN_RE.test(text);
    const isPinOrSentence = open && !open.isListItem && BEGINS_WITH_PIN_ID_RE.test(text);
    const canContinue = !beginsOwnPin && (!isPinOrSentence || pin);
    if (open && !isBlock && indentOf(line) >= open.column && canContinue) {
      if (isPinOrSentence) {
        cannotRead(written);
        isUnder = false;
        open = { ...open };
      }
      open.source += `\n${written}`;
      taken.add(i);
      return;
    }
    open = null;
    const readId = writtenPinId(line);
    const id = readId ?? (isBlock || !isUnder ? unreadPinId(line, references) : null);
    const isNoTest = PIN_NO_TEST_RE.test(text);
    const beginsOwnEntry = (id && (beginsOwnPin || isBlock || !isUnder)) || (isNoTest && !isUnder);
    if (isAfterTwin && !beginsOwnEntry && (isUnder || !isBlock)) cannotRead(written);
    if (id) {
      pin = { id, indent: indentOf(line), twins: [], unread: null, unreadPin: readId ? null : written };
      begun.set(i, pin);
      isUnder = true;
      isAfterTwin = false;
    } else if (isNoTest) {
      pin = null;
      isUnder = isAfterTwin = false;
    } else {
      if (isAfterTwin) taken.add(i);
      if (isBlock && !isUnder) pin = null;
    }
  });
  const pins = new Map([...begun].map(([i, entry]) => [i, { id: entry.id, fields: twinFields(entry, references), problem: twinLineProblem(entry, references) }]));
  return { pins, taken };
}

/**
 * The pins of every "Pins" section of a plan, in the plan's order. A repeated id stays in the list, so that `contractCoverage`
 * can check what it cites; only the id's first declaration covers a clause.
 */
export function pinLines(planText) {
  const lines = String(planText ?? "").split(LINE_END_RE);
  const { tokens, visible, references } = parseMarkdown(lines);
  const traceNums = parseTraceTableAcNums(sectionMatching(extractH2Sections(tokens, visible), (k) => k.includes("ac trace")));
  return pinsSectionsOf({ tokens, visible, lines, references }).flatMap((section) => pinsOfSection(section, references, traceNums));
}

function pinsOfSection({ visible, source }, references, traceNums) {
  const pins = [];
  const twins = readPinTwins(visible, source, references);
  let last = null;
  for (const [i, line] of visible.entries()) {
    if (twins.taken.has(i)) continue;
    const pm = stripListMarker(line).match(PIN_LINE_RE);
    if (pm) {
      last = null;
      const id = pm[1].toUpperCase().replace(/\.+$/, "");
      const im = id.match(PIN_ID_RE);
      const text = pm[2].replace(/^[*_`\s]+/, "").trim();
      const km = text.match(PIN_PROPERTY_RE);
      const body = km && im ? km[2].trim() : text;
      if (!im || !body) continue;
      const entry = { id, text, ...twins.pins.get(i).fields };
      Object.defineProperty(entry, IN_TRACE_TABLE, {
        value: traceNums.has(Number(im[1])),
        enumerable: false,
      });
      pins.push((last = entry));
      continue;
    }
    if (last && PIN_COVERS_RE.test(line)) continue;
    if (PIN_NO_TEST_RE.test(stripListMarker(line))) {
      last = null;
      continue;
    }
    if (last && line.trim() && /^\s+\S/.test(line) && listItemText(line) === null) {
      last.text += ` ${line.trim()}`;
    } else {
      last = null;
    }
  }
  return pins;
}

export function contractCoverage(contracts, pins) {
  const known = new Set();
  for (const [ac, c] of Object.entries(contracts ?? {})) {
    if (!c) continue;
    for (const id of Object.keys(c.requires ?? {})) known.add(`${ac}.${id}`);
    for (const id of Object.keys(c.ensures ?? {})) known.add(`${ac}.${id}`);
    for (const id of Object.keys(c.invariants ?? {})) known.add(`${ac}.${id}`);
  }

  const covered = new Set();
  const unknown = [];
  const seenIds = new Set();

  for (const pin of pins ?? []) {
    if (!pin || typeof pin.id !== "string") continue;
    const isDuplicate = seenIds.has(pin.id);
    seenIds.add(pin.id);
    const inTrace = pin[IN_TRACE_TABLE] !== false;
    const retained = !isDuplicate && inTrace;

    const { cites } = pinCitations(pin.text);
    for (const cite of cites) {
      if (!known.has(cite)) {
        unknown.push({ pin: pin.id, cite });
      } else if (retained) {
        covered.add(cite);
      }
    }
  }

  const unmapped = obligationIds(contracts)
    .filter((id) => !covered.has(id))
    .map((id) => ({ id, disposition: UNMAPPED_DISPOSITION }));

  return { unmapped, unknown };
}

const DISPOSITION_ORDER = {
  block: 0,
  pending_approval: 1,
  needs_justification: 2,
  permitted: 3,
};

const SECTION_ORDER = {
  contract: 0,
  requires: 1,
  ensures: 2,
  invariants: 3,
  assumes: 4,
  verify: 5,
};

const assumeOrder = numericSuffixOrder(/^A-/i);

export function classifyContractChanges(before, after) {
  const prev = before ?? {};
  const next = after ?? {};
  const allAcs = [...new Set([...Object.keys(prev), ...Object.keys(next)])].sort(acOrder);
  const changes = [];

  for (const ac of allAcs) {
    const b = prev[ac];
    const a = next[ac];
    if (b && !a) {
      changes.push({
        ac,
        clause: null,
        kind: "contract_removed",
        disposition: "block",
        before: b,
        after: null,
        _section: "contract",
      });
      continue;
    }
    if (!b && a) {
      changes.push({
        ac,
        clause: null,
        kind: "contract_added",
        disposition: "permitted",
        before: null,
        after: a,
        _section: "contract",
      });
      continue;
    }

    const diffMap = (section, bMap, aMap, kinds) => {
      const bm = bMap ?? {};
      const am = aMap ?? {};
      const keys = [...new Set([...Object.keys(bm), ...Object.keys(am)])].sort(clauseOrder);
      for (const cid of keys) {
        const hasB = Object.hasOwn(bm, cid);
        const hasA = Object.hasOwn(am, cid);
        if (hasB && !hasA) {
          changes.push({
            ac,
            clause: cid,
            kind: kinds.removed.kind,
            disposition: kinds.removed.disposition,
            before: bm[cid],
            after: null,
            _section: section,
          });
        } else if (!hasB && hasA) {
          changes.push({
            ac,
            clause: cid,
            kind: kinds.added.kind,
            disposition: kinds.added.disposition,
            before: null,
            after: am[cid],
            _section: section,
          });
        } else if (bm[cid] !== am[cid]) {
          changes.push({
            ac,
            clause: cid,
            kind: kinds.changed.kind,
            disposition: kinds.changed.disposition,
            before: bm[cid],
            after: am[cid],
            _section: section,
          });
        }
      }
    };

    diffMap("requires", b.requires, a.requires, {
      removed: { kind: "requires_removed", disposition: "permitted" },
      added: { kind: "requires_added", disposition: "pending_approval" },
      changed: { kind: "requires_changed", disposition: "pending_approval" },
    });
    diffMap("ensures", b.ensures, a.ensures, {
      removed: { kind: "ensures_removed", disposition: "block" },
      added: { kind: "ensures_added", disposition: "permitted" },
      changed: { kind: "ensures_changed", disposition: "pending_approval" },
    });
    diffMap("invariants", b.invariants, a.invariants, {
      removed: { kind: "invariant_removed", disposition: "block" },
      added: { kind: "invariant_added", disposition: "permitted" },
      changed: { kind: "invariant_changed", disposition: "pending_approval" },
    });

    const bAssumes = new Set(b.assumes ?? []);
    const aAssumes = new Set(a.assumes ?? []);
    const allAssumes = [...new Set([...bAssumes, ...aAssumes])].sort(assumeOrder);
    for (const id of allAssumes) {
      if (bAssumes.has(id) && !aAssumes.has(id)) {
        changes.push({
          ac,
          clause: id,
          kind: "assumes_removed",
          disposition: "permitted",
          before: id,
          after: null,
          _section: "assumes",
        });
      } else if (!bAssumes.has(id) && aAssumes.has(id)) {
        changes.push({
          ac,
          clause: id,
          kind: "assumes_added",
          disposition: "needs_justification",
          before: null,
          after: id,
          _section: "assumes",
        });
      }
    }

    const bVerify = b.verify ?? {};
    const aVerify = a.verify ?? {};
    const verifyIds = [...new Set([...Object.keys(bVerify), ...Object.keys(aVerify)])].sort(clauseOrder);
    for (const cid of verifyIds) {
      const wasReview = bVerify[cid] === "review";
      const isReview = aVerify[cid] === "review";
      if (!wasReview && isReview) {
        changes.push({
          ac,
          clause: cid,
          kind: "verify_review_added",
          disposition: "pending_approval",
          before: "machine",
          after: "review",
          _section: "verify",
        });
      } else if (wasReview && !isReview) {
        const clauseStillExists = Object.hasOwn(a.ensures ?? {}, cid) || Object.hasOwn(a.invariants ?? {}, cid);
        if (clauseStillExists) {
          changes.push({
            ac,
            clause: cid,
            kind: "verify_review_removed",
            disposition: "permitted",
            before: "review",
            after: "machine",
            _section: "verify",
          });
        }
      }
    }
  }

  changes.sort((x, y) => {
    const d = (DISPOSITION_ORDER[x.disposition] ?? 99) - (DISPOSITION_ORDER[y.disposition] ?? 99);
    if (d !== 0) return d;
    const a = acOrder(x.ac, y.ac);
    if (a !== 0) return a;
    const s = (SECTION_ORDER[x._section] ?? 99) - (SECTION_ORDER[y._section] ?? 99);
    if (s !== 0) return s;
    if (x.clause === y.clause) return 0;
    if (x.clause === null) return -1;
    if (y.clause === null) return 1;
    return x._section === "assumes" ? assumeOrder(x.clause, y.clause) : clauseOrder(x.clause, y.clause);
  });

  return changes.map(({ _section, ...rest }) => rest);
}

export function undefinedAssumptionIds(contracts, assumptions) {
  const defined = assumptions ?? {};
  const ids = new Set();
  for (const contract of Object.values(contracts ?? {})) {
    for (const id of contract?.assumes ?? []) {
      if (!Object.hasOwn(defined, id)) ids.add(id);
    }
  }
  return [...ids].sort(assumeOrder);
}

function checkChangeKind(was, is) {
  if (was === null) return "assumption_check_added";
  if (is === null) return "assumption_check_removed";
  return "assumption_check_changed";
}

export function classifyAssumptionChanges(before, after, contracts) {
  const prev = before ?? {};
  const next = after ?? {};
  const assumed = new Set(Object.values(contracts ?? {}).flatMap((c) => c?.assumes ?? []));
  const ids = [...new Set([...Object.keys(prev), ...Object.keys(next)])].sort(assumeOrder);
  const changes = [];
  for (const id of ids) {
    const b = Object.hasOwn(prev, id) ? prev[id] : undefined;
    const a = Object.hasOwn(next, id) ? next[id] : undefined;
    if (b && !a) {
      changes.push({
        assumption: id,
        kind: "assumption_removed",
        disposition: assumed.has(id) ? "block" : "permitted",
        before: b,
        after: null,
      });
      continue;
    }
    if (!b && a) {
      changes.push({ assumption: id, kind: "assumption_added", disposition: "permitted", before: null, after: a });
      continue;
    }
    const claimWas = b.claim ?? null;
    const claimIs = a.claim ?? null;
    if (claimWas !== claimIs) {
      changes.push({ assumption: id, kind: "assumption_claim_changed", disposition: "pending_approval", before: claimWas, after: claimIs });
    }
    const checkWas = b.check ?? null;
    const checkIs = a.check ?? null;
    if (checkWas !== checkIs) {
      changes.push({ assumption: id, kind: checkChangeKind(checkWas, checkIs), disposition: "pending_approval", before: checkWas, after: checkIs });
    }
  }
  return changes;
}
