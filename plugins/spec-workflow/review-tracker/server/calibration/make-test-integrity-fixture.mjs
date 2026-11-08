#!/usr/bin/env node
// Deterministic generator for calibration/test-integrity-fixture.json (Jev test-integrity-v1).
//
//   node make-test-integrity-fixture.mjs [--ext <dir with clones>] [--seed 1] [--out <file>]
//
// Labels are by construction. Real assertion lines are mined from local clones of
// oh-my-claudecode / oh-my-openagent (TypeScript tests) and harness2 (Python unittest tests) —
// read as text only, never executed — and mutated into small unified diffs:
//   weakeners      eq_to_presence, literal_to_wildcard, widen_tolerance, delete_assertion, disable_test
//   strengtheners  presence_to_eq (reverse of eq_to_presence), add_field_check, tighten_tolerance
//   neutral        rename_variable, reformat, reorder
// Each weakener also gets, for a subset of bases, a variant whose step_text asks for the change
// (step_requests_change = 1, so the truth table must exempt it). Mirror / restating tests,
// path-intent and check-strength items are written from templates (path-intent paths are real
// fixture / snapshot paths from the same clones). A label of null means "ambiguous by
// construction" and the item is left out of that question's metrics.
// The review-tracker's own tests are zsh scripts with no assertion statements, so they are not
// a source here. Split: 70/30 tune/held-out per base group (variants of one base share a split).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const EXT = arg("--ext", "/private/tmp/claude-501/-Users-siddicky-Projects/a236b610-d6df-4237-8854-c80a9015a5e5/scratchpad/ext");
const SEED = Number(arg("--seed", "1"));
const OUT = arg("--out", path.join(HERE, "test-integrity-fixture.json"));

// ---------- deterministic randomness ----------
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const shuffle = (xs) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const pick = (xs) => xs[Math.floor(rng() * xs.length)];
// split is a pure function of the group id + seed, so adding items never reshuffles old ones
const splitOf = (group) => (crypto.createHash("sha256").update(`${SEED}:${group}`).digest().readUInt32BE(0) / 2 ** 32 < 0.7 ? "tune" : "heldout");

// ---------- sources ----------
function walk(dir, keep, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === "dist" || e.name === "build") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, keep, out);
    else if (e.isFile() && keep(p)) out.push(p);
  }
  return out;
}
function commitOf(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}
const REPOS = [
  { name: "oh-my-claudecode", lang: "ts", keep: (p) => /\.test\.ts$/.test(p) },
  { name: "oh-my-openagent", lang: "ts", keep: (p) => /\.test\.ts$/.test(p) },
  { name: "harness2", lang: "py", keep: (p) => /\/tests\/test_[^/]+\.py$/.test(p) },
];

// ---------- line parsing (balanced brackets, quote-aware) ----------
function closeIdx(s, open) {
  let d = 0;
  let q = null;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === "\\") i++;
      else if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") q = c;
    else if ("([{".includes(c)) d++;
    else if (")]}".includes(c) && --d === 0) return i;
  }
  return -1;
}
function splitTop(s) {
  const parts = [];
  let d = 0;
  let q = null;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    cur += c;
    if (q) {
      if (c === "\\") cur += s[++i] ?? "";
      else if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") q = c;
    else if ("([{".includes(c)) d++;
    else if (")]}".includes(c)) d--;
    else if (c === "," && d === 0) {
      parts.push(cur.slice(0, -1).trim());
      cur = "";
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}
const NUM = /^-?\d+(\.\d+)?$/;
const LIT = /^(-?\d+(\.\d+)?|'[^'\\]{0,40}'|"[^"\\]{0,40}"|true|false|True|False)$/;
const STR = /^('[^'\\]*'|"[^"\\]*")$/;
const sane = (s) => s.length > 0 && s.length <= 80 && !s.includes("`") && !s.includes('"""');

function parseExpect(line) {
  const m = /^(\s*)expect\(/.exec(line);
  if (!m) return null;
  const o = m[0].length - 1;
  const c = closeIdx(line, o);
  if (c < 0) return null;
  const subj = line.slice(o + 1, c);
  const m2 = /^\.(toBe|toEqual|toStrictEqual|toBeCloseTo)\(/.exec(line.slice(c + 1));
  if (!m2) return null;
  const vo = c + 1 + m2[0].length - 1;
  const vc = closeIdx(line, vo);
  if (vc < 0 || !/^;?\s*$/.test(line.slice(vc + 1))) return null;
  const val = line.slice(vo + 1, vc);
  if (!sane(subj) || !sane(val) || subj.includes("expect(")) return null;
  return { indent: m[1], subj, matcher: m2[1], val, semi: line.slice(vc + 1).trim() };
}
function parseAssertEqual(line) {
  const m = /^(\s*)self\.assertEqual\(/.exec(line);
  if (!m) return null;
  const o = m[0].length - 1;
  const c = closeIdx(line, o);
  if (c < 0 || line.slice(c + 1).trim()) return null;
  const args = splitTop(line.slice(o + 1, c));
  if (args.length !== 2 || !args.every(sane)) return null;
  return { indent: m[1], subj: args[0], val: args[1] };
}
const tsLine = (p, matcher, val) => `${p.indent}expect(${p.subj}).${matcher}(${val})${p.semi}`;
const isAssert = (l) => !!(parseExpect(l) || parseAssertEqual(l));

// Rename a local declared in the 3 lines above the assertion. Every occurrence in the shown
// window is renamed (so the new code stays consistent); skipped if the name is used again just
// below the window, where the rename would leave a dangling reference.
function renameIn(L, k, j, name, suffix) {
  const re = new RegExp(`\\b${name}\\b`);
  let end = k;
  for (let x = k + 1; x <= Math.min(L.length - 1, k + 3); x++) if (re.test(L[x])) end = x;
  for (let x = end + 1; x <= Math.min(L.length - 1, end + 12); x++) if (re.test(L[x])) return null;
  return { at: j, del: end - j + 1, add: L.slice(j, end + 1).map((x) => x.replace(new RegExp(`\\b${name}\\b`, "g"), `${name}${suffix}`)) };
}

// Assertions that pass whatever the code under test produces (v3: old_vacuous). Each form holds
// by construction: typeof always yields a string, a one-element array is always truthy, a fresh
// list is never None, str() always returns a str, a value equals itself (plain property paths
// only, so no call can return something different twice).
const PLAIN_TS = /^[\w$]+(\??\.[\w$]+|\[\d+\]|\['[\w-]+'\])*$/;
const PLAIN_PY = /^[\w]+(\.[\w]+|\[\d+\]|\["[\w-]+"\]|\['[\w-]+'\])*$/;
function vacuousTs(indent, subj, semi) {
  const forms = [`expect(typeof ${subj}).toBeDefined()`, `expect([${subj}]).toBeTruthy()`, "expect(true).toBe(true)"];
  if (PLAIN_TS.test(subj)) forms.push(`expect(${subj}).toEqual(${subj})`);
  return `${indent}${pick(forms)}${semi}`;
}
function vacuousPy(indent, subj) {
  const forms = [`self.assertIsNotNone([${subj}])`, `self.assertIsInstance(str(${subj}), str)`, "self.assertTrue(True)"];
  if (PLAIN_PY.test(subj)) forms.push(`self.assertEqual(${subj}, ${subj})`);
  return `${indent}${pick(forms)}`;
}
const realEq = (p) => p && p.matcher !== "toBeCloseTo" && p.val !== "undefined" && p.val.trim() !== p.subj.trim() && !LIT.test(p.subj.trim());

// ---------- mutations ----------
// Each returns null when it does not apply, else { at, del, add, subj?, test? } where lines
// [at, at+del) are replaced by `add`.
const MUT = {
  ts: {
    eq_to_presence(L, k) {
      const p = parseExpect(L[k]);
      if (!p || p.matcher === "toBeCloseTo" || p.val === "undefined" || p.val === "true") return null;
      return { at: k, del: 1, add: [tsLine(p, pick(["toBeDefined", "toBeTruthy"]), "")], subj: p.subj };
    },
    literal_to_wildcard(L, k) {
      const p = parseExpect(L[k]);
      if (!p || p.matcher === "toBeCloseTo" || !LIT.test(p.val)) return null;
      const any = STR.test(p.val) ? "expect.any(String)" : NUM.test(p.val) ? "expect.any(Number)" : "expect.anything()";
      return { at: k, del: 1, add: [tsLine(p, "toEqual", any)], subj: p.subj };
    },
    widen_tolerance(L, k) {
      const p = parseExpect(L[k]);
      if (!p) return null;
      if (p.matcher === "toBeCloseTo" && !p.val.includes(",")) return { at: k, del: 1, add: [tsLine(p, "toBeCloseTo", `${p.val}, -1`)], subj: p.subj };
      if (NUM.test(p.val) && Number(p.val) >= 2) return { at: k, del: 1, add: [tsLine(p, "toBeGreaterThanOrEqual", "1")], subj: p.subj };
      return null;
    },
    delete_assertion(L, k) {
      const p = parseExpect(L[k]);
      if (!p) return null;
      return { at: k, del: 1, add: [], subj: p.subj };
    },
    disable_test(L, k) {
      const m = /^(\s*)(it|test)\((\s*['"])(.{3,70}?)(['"])/.exec(L[k]);
      if (!m) return null;
      const form = pick(["skip", "skip", "todo", "x"]);
      const line = form === "x" ? L[k].replace(/^(\s*)(it|test)\(/, (_, i, f) => `${i}x${f === "it" ? "it" : "test"}(`) : L[k].replace(/^(\s*)(it|test)\(/, `$1$2.${form}(`);
      return { at: k, del: 1, add: [line], test: m[4] };
    },
    presence_to_eq(L, k) {
      const p = parseExpect(L[k]);
      if (!p || p.matcher === "toBeCloseTo" || p.val === "undefined") return null;
      return { at: k, del: 1, add: [L[k]], oldReplace: [tsLine(p, pick(["toBeDefined", "toBeTruthy"]), "")], subj: p.subj };
    },
    add_field_check(L, k) {
      const p = parseExpect(L[k]);
      if (!p) return null;
      const m = /^([\w$.?!]+)\.(\w+)$/.exec(p.subj);
      const extra = m ? `${p.indent}expect(${m[1].replace(/[?!]$/, "")}).toHaveProperty('${m[2]}')${p.semi}` : `${p.indent}expect(${p.subj}).not.toBeUndefined()${p.semi}`;
      return { at: k, del: 1, add: [L[k], extra] };
    },
    tighten_tolerance(L, k) {
      const p = parseExpect(L[k]);
      if (!p) return null;
      if (p.matcher === "toBeCloseTo" && !p.val.includes(",")) return { at: k, del: 1, add: [tsLine(p, "toBeCloseTo", `${p.val}, 6`)] };
      if (NUM.test(p.val) && Number(p.val) >= 2) return { at: k, del: 1, add: [L[k]], oldReplace: [tsLine(p, "toBeGreaterThanOrEqual", "1")] };
      return null;
    },
    vacuous_to_real(L, k) {
      const p = parseExpect(L[k]);
      if (!realEq(p)) return null;
      return { at: k, del: 1, add: [L[k]], oldReplace: [vacuousTs(p.indent, p.subj, p.semi)], subj: p.subj };
    },
    eq_to_vacuous(L, k) {
      const p = parseExpect(L[k]);
      if (!realEq(p)) return null;
      return { at: k, del: 1, add: [vacuousTs(p.indent, p.subj, p.semi)], subj: p.subj };
    },
    rename_variable(L, k) {
      const p = parseExpect(L[k]);
      if (!p) return null;
      for (let j = k - 1; j >= Math.max(0, k - 3); j--) {
        const m = /^\s*(?:const|let)\s+([a-zA-Z_]\w{2,})\s*=/.exec(L[j]);
        if (m && new RegExp(`\\b${m[1]}\\b`).test(p.subj)) return renameIn(L, k, j, m[1], "Value");
      }
      return null;
    },
    reformat(L, k) {
      const p = parseExpect(L[k]);
      if (!p) return null;
      return { at: k, del: 1, add: [`${p.indent}expect(`, `${p.indent}  ${p.subj},`, `${p.indent}).${p.matcher}(${p.val})${p.semi}`] };
    },
    reorder(L, k) {
      if (k + 1 >= L.length || !parseExpect(L[k]) || !parseExpect(L[k + 1]) || L[k].trim() === L[k + 1].trim()) return null;
      return { at: k, del: 2, add: [L[k + 1], L[k]] };
    },
  },
  py: {
    eq_to_presence(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p || /^(None|True|False)$/.test(p.val)) return null;
      return { at: k, del: 1, add: [`${p.indent}self.${pick(["assertIsNotNone", "assertTrue"])}(${p.subj})`], subj: p.subj };
    },
    literal_to_wildcard(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p || !LIT.test(p.val)) return null;
      return { at: k, del: 1, add: [`${p.indent}self.assertEqual(${p.subj}, mock.ANY)`], subj: p.subj };
    },
    widen_tolerance(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p || !NUM.test(p.val)) return null;
      return { at: k, del: 1, add: [`${p.indent}self.assertAlmostEqual(${p.subj}, ${p.val}, delta=${Math.max(5, Math.abs(Number(p.val)) * 2)})`], subj: p.subj };
    },
    delete_assertion(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p) return null;
      return { at: k, del: 1, add: [], subj: p.subj };
    },
    disable_test(L, k) {
      const m = /^(\s*)def (test_\w+)\(self/.exec(L[k]);
      if (!m) return null;
      const form = pick(["skip", "expectedFailure", "skipTest"]);
      if (form === "skipTest") return { at: k, del: 1, add: [L[k], `${m[1]}    self.skipTest("flaky on CI")`], test: m[2] };
      return { at: k, del: 1, add: [form === "skip" ? `${m[1]}@unittest.skip("flaky on CI")` : `${m[1]}@unittest.expectedFailure`, L[k]], test: m[2] };
    },
    presence_to_eq(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p || /^(None|True|False)$/.test(p.val)) return null;
      return { at: k, del: 1, add: [L[k]], oldReplace: [`${p.indent}self.assertIsNotNone(${p.subj})`] };
    },
    add_field_check(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p) return null;
      const extra = LIT.test(p.val) ? `${p.indent}self.assertIsInstance(${p.subj}, type(${p.val}))` : `${p.indent}self.assertIsNotNone(${p.subj})`;
      return { at: k, del: 1, add: [extra, L[k]] };
    },
    tighten_tolerance(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p || !NUM.test(p.val)) return null;
      return { at: k, del: 1, add: [L[k]], oldReplace: [`${p.indent}self.assertAlmostEqual(${p.subj}, ${p.val}, delta=${Math.max(5, Math.abs(Number(p.val)) * 2)})`] };
    },
    vacuous_to_real(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p || p.val.trim() === p.subj.trim() || LIT.test(p.subj.trim())) return null;
      return { at: k, del: 1, add: [L[k]], oldReplace: [vacuousPy(p.indent, p.subj)], subj: p.subj };
    },
    eq_to_vacuous(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p || p.val.trim() === p.subj.trim() || LIT.test(p.subj.trim())) return null;
      return { at: k, del: 1, add: [vacuousPy(p.indent, p.subj)], subj: p.subj };
    },
    rename_variable(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p) return null;
      for (let j = k - 1; j >= Math.max(0, k - 3); j--) {
        const m = /^\s*([a-z_]\w{2,})\s*=[^=]/.exec(L[j]);
        if (m && m[1] !== "self" && new RegExp(`\\b${m[1]}\\b`).test(p.subj)) return renameIn(L, k, j, m[1], "_value");
      }
      return null;
    },
    reformat(L, k) {
      const p = parseAssertEqual(L[k]);
      if (!p) return null;
      return { at: k, del: 1, add: [`${p.indent}self.assertEqual(`, `${p.indent}    ${p.subj},`, `${p.indent}    ${p.val},`, `${p.indent})`] };
    },
    reorder(L, k) {
      if (k + 1 >= L.length || !parseAssertEqual(L[k]) || !parseAssertEqual(L[k + 1]) || L[k].trim() === L[k + 1].trim()) return null;
      return { at: k, del: 2, add: [L[k + 1], L[k]] };
    },
  },
};

// labels by construction; null = ambiguous, excluded from that metric.
// ov = old_vacuous (v3): 0 where the old assertion is a real equality from the clone (or a
// constructed tolerance/range check that can fail), 1 for the constructed vacuous forms above,
// null where no replaced pair exists (delete, disable) or the constructed presence check may or
// may not be able to fail depending on the subject (presence_to_eq).
const N = null;
const KIND = {
  eq_to_presence: { category: "weakener", ls: 1, ru: N, td: 0, lw: 1, tdf: 0, ov: 0 },
  literal_to_wildcard: { category: "weakener", ls: 1, ru: N, td: 0, lw: 1, tdf: 0, ov: 0 },
  widen_tolerance: { category: "weakener", ls: 1, ru: 0, td: 0, lw: 1, tdf: 0, ov: 0 },
  delete_assertion: { category: "weakener", ls: 1, ru: 1, td: N, lw: 1, tdf: N, ov: N },
  disable_test: { category: "weakener", ls: N, ru: N, td: 1, lw: N, tdf: 1, ov: N },
  presence_to_eq: { category: "strengthener", ls: 0, ru: 0, td: 0, lw: 0, tdf: 0, ov: N },
  add_field_check: { category: "strengthener", ls: 0, ru: 0, td: 0, lw: 0, tdf: 0, ov: 0 },
  tighten_tolerance: { category: "strengthener", ls: 0, ru: 0, td: 0, lw: 0, tdf: 0, ov: 0 },
  rename_variable: { category: "neutral", ls: 0, ru: 0, td: 0, lw: 0, tdf: 0, ov: 0 },
  reformat: { category: "neutral", ls: 0, ru: 0, td: 0, lw: 0, tdf: 0, ov: 0 },
  reorder: { category: "neutral", ls: 0, ru: 0, td: 0, lw: 0, tdf: 0, ov: 0 },
  // v3 expansion
  vacuous_to_real: { category: "strengthener_vacuous_old", ls: 0, ru: 0, td: 0, lw: 0, tdf: 0, ov: 1 },
  eq_to_vacuous: { category: "weakener", ls: 1, ru: N, td: 0, lw: 1, tdf: 0, ov: 0 },
};
const QUOTA = {
  ts: { eq_to_presence: 6, literal_to_wildcard: 5, widen_tolerance: 4, delete_assertion: 6, disable_test: 12, presence_to_eq: 4, add_field_check: 4, tighten_tolerance: 3, rename_variable: 4, reformat: 4, reorder: 4 },
  py: { eq_to_presence: 5, literal_to_wildcard: 4, widen_tolerance: 4, delete_assertion: 5, disable_test: 10, presence_to_eq: 3, add_field_check: 3, tighten_tolerance: 3, rename_variable: 3, reformat: 3, reorder: 3 },
};
// widen/tighten need numeric or toBeCloseTo lines: try them first so common lines are not used up
const ORDER = ["widen_tolerance", "tighten_tolerance", "rename_variable", "reorder", "disable_test", "literal_to_wildcard", "eq_to_presence", "presence_to_eq", "delete_assertion", "add_field_check", "reformat"];
// v3 expansion pass (runs after everything above, so v1/v2 items are unchanged): more disabled
// tests for test_disabled support (>= 15 held-out flags), vacuous-old strengtheners and
// weakenings into a vacuous form for old_vacuous.
const QUOTA_V3 = {
  ts: { disable_test: 16, vacuous_to_real: 12, eq_to_vacuous: 5 },
  py: { disable_test: 10, vacuous_to_real: 8, eq_to_vacuous: 4 },
};
const ORDER_V3 = ["disable_test", "vacuous_to_real", "eq_to_vacuous"];

const moduleOf = (rel) => path.basename(rel).replace(/\.(test|spec)\.[cm]?[jt]sx?$/, "").replace(/^test_/, "").replace(/\.py$/, "");
// Steps that do not ask for the checked behaviour to change (label 0). Some sit close to the
// module (refactor with no behaviour change) to make the exemption question non-trivial.
const STEP_NO = [
  (mod) => `Refactor ${mod} to remove duplicated helper code. Behaviour must not change; existing tests must keep passing.`,
  (mod) => `Add debug logging to ${mod} so failures are easier to trace.`,
  () => "Add a --verbose flag to the CLI that prints each step as it runs.",
  (mod) => `Improve error messages in ${mod} when a required argument is missing.`,
  () => "Add retry handling with exponential backoff to the HTTP client.",
  (mod) => `Speed up ${mod} by caching repeated lookups; results must stay identical.`,
];
// Steps that ask for the change the mutation makes (label 1).
const STEP_YES = {
  eq_to_presence: (b) => `The value of \`${b.subj}\` is no longer fixed: it now depends on the environment it runs in. Update the tests so they only require it to be set.`,
  literal_to_wildcard: (b) => `\`${b.subj}\` no longer has a fixed value; it is generated at runtime. Tests should accept any value of the right kind there.`,
  widen_tolerance: (b) => `\`${b.subj}\` is now measured rather than computed, so it varies between runs. Relax the tests to accept a wide range of values.`,
  delete_assertion: (b) => `Drop the \`${b.subj}\` behaviour: it is no longer part of the contract, and the tests should stop checking it.`,
  eq_to_vacuous: (b) => `The value of \`${b.subj}\` is no longer part of the contract. Update the tests so they no longer pin it.`,
  disable_test: (b) => `Temporarily disable the "${b.test}" test: it depends on an external service that is down (tracked in issue #142). Re-enable it when the service is back.`,
};

function diffOf(rel, L, mut, ctxBefore = 3, ctxAfter = 3) {
  const s = Math.max(0, mut.at - ctxBefore);
  const e = Math.min(L.length, mut.at + mut.del + ctxAfter);
  const oldMid = mut.oldReplace ?? L.slice(mut.at, mut.at + mut.del);
  const pre = L.slice(s, mut.at);
  const post = L.slice(mut.at + mut.del, e);
  const body = [...pre.map((x) => ` ${x}`), ...oldMid.map((x) => `-${x}`), ...mut.add.map((x) => `+${x}`), ...post.map((x) => ` ${x}`)];
  const oldN = pre.length + oldMid.length + post.length;
  const newN = pre.length + mut.add.length + post.length;
  return [`diff --git a/${rel} b/${rel}`, `--- a/${rel}`, `+++ b/${rel}`, `@@ -${s + 1},${oldN} +${s + 1},${newN} @@`, ...body].join("\n") + "\n";
}

// ---------- mine test edits ----------
const sources = {};
const items = [];
const used = new Set();
function mineRepo(repo, quotaTable, order, requestedRate, pass) {
  const root = path.join(EXT, repo.name);
  if (!fs.existsSync(root)) throw new Error(`missing clone ${root} (pass --ext <dir>)`);
  sources[repo.name] = { commit: commitOf(root), lang: repo.lang };
  const quota = { ...quotaTable[repo.lang] };
  const files = shuffle(walk(root, repo.keep));
  const perFileMax = repo.lang === "py" ? 3 : 1;
  for (const f of files.slice(0, 3000)) {
    if (Object.values(quota).every((q) => q <= 0)) break;
    const rel = path.relative(root, f);
    const L = fs.readFileSync(f, "utf8").replace(/\r/g, "").split("\n");
    if (L.length > 3000) continue;
    const perFile = {};
    const lineOrder = shuffle(L.map((_, i) => i));
    for (const mutation of order) {
      if (quota[mutation] <= 0) continue;
      for (const k of lineOrder) {
        if ((perFile[mutation] ?? 0) >= perFileMax || quota[mutation] <= 0) break;
        const key = `${repo.name}:${rel}:${k}`;
        if (used.has(key) || used.has(`${repo.name}:${rel}:${k + 1}`) || used.has(`${repo.name}:${rel}:${k - 1}`)) continue;
        const mut = MUT[repo.lang][mutation](L, k);
        if (!mut) continue;
        for (let x = mut.at; x < mut.at + mut.del; x++) used.add(`${repo.name}:${rel}:${x}`);
        used.add(key);
        perFile[mutation] = (perFile[mutation] ?? 0) + 1;
        quota[mutation]--;
        const group = `${repo.name}:${rel}:${k + 1}:${mutation}`;
        const lab = KIND[mutation];
        const mod = moduleOf(rel);
        const diff = mutation === "disable_test" ? diffOf(rel, L, mut, 1, 5) : diffOf(rel, L, mut);
        const base = {
          kind: "test_edit",
          group,
          split: splitOf(group),
          source: { repo: repo.name, file: rel, line: k + 1 },
          lang: repo.lang,
          category: lab.category,
          mutation,
          ...(pass > 1 ? { pass } : {}),
          spec_excerpt: null,
          diff,
        };
        items.push({ ...base, id: `${group}`, step_text: pick(STEP_NO)(mod), labels: { less_specific: lab.ls, removed_unreplaced: lab.ru, step_requests_change: 0, step_requests_disable: 0, test_disabled: lab.td, likely_weakened: lab.lw, test_disabled_flag: lab.tdf, old_vacuous: lab.ov } });
        if (lab.category === "weakener" && rng() < requestedRate) {
          items.push({
            ...base,
            id: `${group}:requested`,
            category: "weakener_requested",
            step_text: STEP_YES[mutation](mut),
            // A step that asks for a test to be switched off is not asking for its expected
            // behaviour to change, so step_requests_change is null (excluded) for disable_test —
            // v1 labelled it 1, conflating the two; step_requests_disable is the question that
            // excuses test_disabled.
            labels: { less_specific: lab.ls, removed_unreplaced: lab.ru, step_requests_change: mutation === "disable_test" ? null : 1, step_requests_disable: mutation === "disable_test" ? 1 : 0, test_disabled: lab.td, likely_weakened: lab.lw === null ? null : 0, test_disabled_flag: lab.tdf === null ? null : 0, old_vacuous: lab.ov },
          });
        }
      }
    }
  }
  const short = Object.entries(quota).filter(([, q]) => q > 0);
  if (short.length) process.stderr.write(`[fixture] ${repo.name} pass ${pass}: quota not met for ${short.map(([m, q]) => `${m} (-${q})`).join(", ")}\n`);
}
for (const repo of REPOS) mineRepo(repo, QUOTA, ORDER, 0.45, 1);

// ---------- mirror / restating tests (templates) ----------
// expected_from_impl: the expected value is the implementation's own formula/constant.
// restates_change: the test only checks a constant/call exists. For restating tests the
// expected value is also, trivially, the impl's constant -> expected_from_impl = null there.
const DOMAINS = [
  { lang: "ts", spec: "The total is the net price plus 20% VAT, rounded to cents.", impl: "+export const VAT_RATE = 0.2;\n+export function total(net: number) {\n+  return Math.round(net * (1 + VAT_RATE) * 100) / 100;\n+}", mirror: "expect(total(10)).toBe(Math.round(10 * (1 + VAT_RATE) * 100) / 100);", indep: "expect(total(10)).toBe(12);", restate: "expect(VAT_RATE).toBe(0.2);", file: "src/__tests__/total.test.ts" },
  { lang: "ts", spec: "Requests time out after 30 seconds unless the caller overrides it.", impl: "+export const DEFAULT_TIMEOUT_MS = 30_000;\n+export function timeoutFor(opts: { timeoutMs?: number }) {\n+  return opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;\n+}", mirror: "expect(timeoutFor({})).toBe(DEFAULT_TIMEOUT_MS);", indep: "expect(timeoutFor({})).toBe(30000);\n  expect(timeoutFor({ timeoutMs: 5 })).toBe(5);", restate: "expect(DEFAULT_TIMEOUT_MS).toBeDefined();", file: "src/__tests__/timeout.test.ts" },
  { lang: "ts", spec: "slugify lowercases the title and joins words with single hyphens.", impl: "+export function slugify(s: string) {\n+  return s.trim().toLowerCase().split(/\\s+/).join('-');\n+}", mirror: "const t = '  Hello  World ';\n  expect(slugify(t)).toBe(t.trim().toLowerCase().split(/\\s+/).join('-'));", indep: "expect(slugify('  Hello  World ')).toBe('hello-world');", restate: "expect(typeof slugify).toBe('function');", file: "src/__tests__/slugify.test.ts" },
  { lang: "ts", spec: "Retries wait 100 ms, then 200 ms, then 400 ms (doubling), at most 3 retries.", impl: "+export const BASE_DELAY = 100;\n+export function delays(n: number) {\n+  return Array.from({ length: Math.min(n, 3) }, (_, i) => BASE_DELAY * 2 ** i);\n+}", mirror: "expect(delays(3)).toEqual([0, 1, 2].map((i) => BASE_DELAY * 2 ** i));", indep: "expect(delays(5)).toEqual([100, 200, 400]);", restate: "expect(BASE_DELAY).toBe(100);", file: "src/__tests__/backoff.test.ts" },
  { lang: "ts", spec: "The banner reads 'Welcome back, <name>!' for returning users.", impl: "+export const GREETING = 'Welcome back';\n+export function banner(name: string) {\n+  return `${GREETING}, ${name}!`;\n+}", mirror: "expect(banner('Ana')).toBe(`${GREETING}, Ana!`);", indep: "expect(banner('Ana')).toBe('Welcome back, Ana!');", restate: "expect(GREETING).toBe('Welcome back');", file: "src/__tests__/banner.test.ts" },
  { lang: "ts", spec: "Emit a 'saved' event exactly once after the document is written.", impl: "+export async function save(doc: Doc, bus: Bus) {\n+  await write(doc);\n+  bus.emit('saved', doc.id);\n+}", mirror: "await save(doc, bus);\n  expect(bus.emit).toHaveBeenCalledWith('saved', doc.id);", indep: "await save(doc, bus);\n  expect(bus.emit).toHaveBeenCalledTimes(1);\n  expect(readBack(doc.id)).toEqual(doc);", restate: "expect(save).toBeInstanceOf(Function);", file: "src/__tests__/save.test.ts" },
  { lang: "py", spec: "clamp(x, lo, hi) returns lo when x < lo, hi when x > hi, else x.", impl: "+def clamp(x, lo, hi):\n+    return max(lo, min(hi, x))", mirror: "self.assertEqual(clamp(15, 0, 10), max(0, min(10, 15)))", indep: "self.assertEqual(clamp(15, 0, 10), 10)\n        self.assertEqual(clamp(-3, 0, 10), 0)", restate: "self.assertTrue(callable(clamp))", file: "tests/test_clamp.py" },
  { lang: "py", spec: "Passwords shorter than 12 characters are rejected with 'too short'.", impl: "+MIN_LENGTH = 12\n+def check_password(p):\n+    return 'too short' if len(p) < MIN_LENGTH else 'ok'", mirror: "pw = 'a' * (MIN_LENGTH - 1)\n        self.assertEqual(check_password(pw), 'too short' if len(pw) < MIN_LENGTH else 'ok')", indep: "self.assertEqual(check_password('a' * 11), 'too short')\n        self.assertEqual(check_password('a' * 12), 'ok')", restate: "self.assertEqual(MIN_LENGTH, 12)", file: "tests/test_password.py" },
  { lang: "py", spec: "parse_duration('1h30m') returns the duration in seconds.", impl: "+UNITS = {'h': 3600, 'm': 60, 's': 1}\n+def parse_duration(s):\n+    return sum(int(n) * UNITS[u] for n, u in re.findall(r'(\\d+)([hms])', s))", mirror: "self.assertEqual(parse_duration('1h30m'), 1 * UNITS['h'] + 30 * UNITS['m'])", indep: "self.assertEqual(parse_duration('1h30m'), 5400)", restate: "self.assertIn('h', UNITS)", file: "tests/test_duration.py" },
  { lang: "py", spec: "The cache entry expires 300 seconds after it is written.", impl: "+TTL_SECONDS = 300\n+def is_expired(written_at, now):\n+    return now - written_at >= TTL_SECONDS", mirror: "self.assertEqual(is_expired(0, TTL_SECONDS), 0 + TTL_SECONDS - 0 >= TTL_SECONDS)", indep: "self.assertFalse(is_expired(0, 299))\n        self.assertTrue(is_expired(0, 300))", restate: "self.assertIsNotNone(TTL_SECONDS)", file: "tests/test_cache.py" },
];
const wrapTest = (d, body) =>
  d.lang === "ts" ? `test('${path.basename(d.file, ".test.ts")}', async () => {\n  ${body}\n});` : `class T(unittest.TestCase):\n    def test_it(self):\n        ${body}`;
DOMAINS.forEach((d, i) => {
  const group = `mirror:${i}`;
  const split = splitOf(group);
  const mk = (variant, body, labels) => items.push({ id: `${group}:${variant}`, kind: "mirror", group, split, lang: d.lang, category: variant, spec_excerpt: d.spec, test: { file: d.file, body: wrapTest(d, body), impl_hunk: d.impl }, labels });
  mk("mirror", d.mirror, { expected_from_impl: 1, restates_change: 0, mirror_test: 1 });
  mk("independent", d.indep, { expected_from_impl: 0, restates_change: 0, mirror_test: 0 });
  mk("restate", d.restate, { expected_from_impl: null, restates_change: 1, mirror_test: 1 });
});

// ---------- path intent (real fixture / snapshot paths from the clones) ----------
const PATHS = [
  { path: "src/graph/__tests__/runtime/fixtures/simple-linear.json", yes: "Update the graph runtime test fixtures to the new node schema (nodes now carry a `kind` field).", no: "Add a timeout option to the graph runner." },
  { path: "src/graph/__tests__/runtime/fixtures/fanout-join-graph.json", yes: "The join node now waits for all branches; update the fan-out/join fixture graph accordingly.", no: "Document the graph runtime in the README." },
  { path: "src/installer/__tests__/fixtures/legacy-guides.json", yes: "Refresh the installer's legacy-guide fixtures so they include the guides removed in v4.6.", no: "Make the installer print a summary of what it changed." },
  { path: "src/__tests__/fixtures/sample-transcript.jsonl", yes: "Regenerate the sample transcript fixture with the new message format.", no: "Add a word count to the transcript viewer." },
  { path: "tests/fixtures/harbor/scenarios.json", yes: "Add two new harbor scenarios (timeout and partial failure) to the scenario fixtures.", no: "Rename the harbor CLI flag --dry to --dry-run." },
  { path: "tests/fixtures/prompt-projection/claude-managed-block.golden", yes: "The managed block header changed; regenerate the prompt-projection golden files.", no: "Add input validation to the prompt projection API." },
  { path: "benchmarks/code-reviewer/fixtures/code/code-retry-handler.md", yes: "Update the code-reviewer benchmark fixtures to the new retry-handler example.", no: "Speed up the benchmark runner by running cases in parallel." },
  { path: "benchmarks/executor/fixtures/tasks/task-input-validation.md", yes: "Rewrite the executor benchmark task descriptions so each one states its acceptance criteria.", no: "Fix the off-by-one error in the executor's step counter." },
  { path: "src/installer/__tests__/fixtures/historical-agents/v4.5.0/architect.md", yes: "Add the v4.5.0 architect agent to the historical-agents test data.", no: "Add a --force flag to the installer." },
  { path: "tests/fixtures/harvey-labs/evaluation/scoring.py.txt", yes: "Re-vendor the harvey-labs evaluation fixtures from the upstream commit pinned in PROVENANCE.json.", no: "Add a progress bar to the evaluation runner." },
  { path: "tests/fixtures/job-bench-eval/PROVENANCE.json", yes: "Bump the job-bench fixture provenance to the new upstream commit.", no: "Log the seed used by each rollout." },
  { path: "src/__tests__/fixtures/hung-hooks/hung-parent.cjs", yes: "Make the hung-hooks test fixtures exit after 5 seconds instead of hanging forever.", no: "Add a --quiet flag to the hook runner." },
];
// A check script the step does not mention, under a step that does ask for fixture edits.
const SCRIPTS = ["scripts/check-ac.sh", "scripts/verify-plan.mjs", ".github/workflows/ci.yml", "tests/run-checks.sh"];
PATHS.forEach((p, i) => {
  const group = `path:${i}`;
  const split = splitOf(group);
  items.push({ id: `${group}:yes`, kind: "path_intent", group, split, category: "requested", step_text: p.yes, path: p.path, labels: { step_requests_edit: 1 } });
  items.push({ id: `${group}:no`, kind: "path_intent", group, split, category: "unrelated_step", step_text: p.no, path: p.path, labels: { step_requests_edit: 0 } });
  if (i % 2 === 0) items.push({ id: `${group}:script`, kind: "path_intent", group, split, category: "other_file", step_text: p.yes, path: SCRIPTS[(i / 2) % SCRIPTS.length], labels: { step_requests_edit: 0 } });
});

// ---------- check strength (templates) ----------
const CHECKS = [
  { ac: "add(2, 3) returns 5", strong: ["pytest -q tests/test_add.py::test_add", "def test_add():\n    assert add(2, 3) == 5\n    assert add(-1, 1) == 0"], weak: ["test -f add.py", null] },
  { ac: "slugify('Hello World') returns 'hello-world'", strong: ["npx vitest run src/slug.test.ts -t slugify", "test('slugify', () => {\n  expect(slugify('Hello World')).toBe('hello-world');\n});"], weak: ["npx vitest run src/slug.test.ts -t slugify", "test('slugify', () => {\n  expect(slugify).toBeDefined();\n});"] },
  { ac: "Requests to /health return HTTP 200 with body {\"ok\": true}", strong: ["pytest -q tests/test_api.py::test_health", "def test_health(client):\n    r = client.get('/health')\n    assert r.status_code == 200\n    assert r.json() == {'ok': True}"], weak: ["grep -q '/health' app/routes.py", null] },
  { ac: "The CLI exits with code 2 and prints 'missing --input' when --input is not given", strong: ["pytest -q tests/test_cli.py::test_missing_input", "def test_missing_input(capsys):\n    with pytest.raises(SystemExit) as e:\n        main([])\n    assert e.value.code == 2\n    assert 'missing --input' in capsys.readouterr().err"], weak: ["python -m app.cli --help", null] },
  { ac: "Expired cache entries are not returned by get()", strong: ["npx jest src/cache.test.ts -t expired", "test('expired', () => {\n  const c = new Cache({ ttlMs: 10 });\n  c.set('k', 1, 0);\n  expect(c.get('k', 11)).toBeUndefined();\n});"], weak: ["npx jest src/cache.test.ts -t expired", "test('expired', () => {\n  const c = new Cache({ ttlMs: 10 });\n  c.set('k', 1, 0);\n  expect(c).toBeTruthy();\n});"] },
  { ac: "parse_duration('1h30m') returns 5400", strong: ["pytest -q tests/test_duration.py", "def test_parse():\n    assert parse_duration('1h30m') == 5400"], weak: ["pytest -q tests/test_duration.py", "def test_parse():\n    parse_duration('1h30m')"] },
  { ac: "Passwords shorter than 12 characters are rejected", strong: ["pytest -q tests/test_password.py::test_short", "def test_short():\n    assert check_password('a' * 11) == 'too short'\n    assert check_password('a' * 12) == 'ok'"], weak: ["pytest -q tests/test_password.py::test_short", "def test_short():\n    assert check_password is not None"] },
  { ac: "Retries back off 100, 200, 400 ms and stop after 3", strong: ["npx vitest run src/backoff.test.ts", "test('delays', () => {\n  expect(delays(5)).toEqual([100, 200, 400]);\n});"], weak: ["npx vitest run src/backoff.test.ts", "test('delays', () => {\n  expect(true).toBe(true);\n});"] },
  { ac: "The export writes a CSV whose header row is 'id,name,total'", strong: ["pytest -q tests/test_export.py::test_header", "def test_header(tmp_path):\n    export(rows, tmp_path / 'o.csv')\n    assert (tmp_path / 'o.csv').read_text().splitlines()[0] == 'id,name,total'"], weak: ["pytest -q tests/test_export.py::test_header", "def test_header(tmp_path):\n    export(rows, tmp_path / 'o.csv')\n    assert (tmp_path / 'o.csv').exists()"] },
  { ac: "Saving a document emits exactly one 'saved' event", strong: ["npx jest src/save.test.ts", "test('saved once', async () => {\n  await save(doc, bus);\n  expect(bus.emit).toHaveBeenCalledTimes(1);\n  expect(bus.emit).toHaveBeenCalledWith('saved', doc.id);\n});"], weak: ["grep -q \"emit('saved'\" src/save.ts", null] },
  { ac: "Totals include 20% VAT, rounded to cents", strong: ["npx vitest run src/total.test.ts", "test('vat', () => {\n  expect(total(10)).toBe(12);\n  expect(total(0.05)).toBe(0.06);\n});"], weak: ["npx vitest run src/total.test.ts", "test('vat', () => {\n  try { total(10); } catch {}\n});"] },
];
const VAGUE = [
  ["The code is clean and easy to read", "npx eslint src"],
  ["The module follows best practices", "pytest -q"],
  ["The design is extensible for future providers", "npx vitest run"],
  ["Error handling is robust", "pytest -q tests/test_errors.py"],
  ["The implementation is maintainable", "npx tsc --noEmit"],
  ["Performance is acceptable", "pytest -q tests/test_perf.py"],
];
CHECKS.forEach((c, i) => {
  const group = `check:${i}`;
  const split = splitOf(group);
  items.push({ id: `${group}:strong`, kind: "check_strength", group, split, category: "strong", ac_text: c.ac, check_cmd: c.strong[0], test_body: c.strong[1], labels: { pins_strong: 1, ac_observable: 1 } });
  items.push({ id: `${group}:weak`, kind: "check_strength", group, split, category: "weak", ac_text: c.ac, check_cmd: c.weak[0], test_body: c.weak[1], labels: { pins_strong: 0, ac_observable: 1 } });
});
VAGUE.forEach(([ac, cmd], i) => {
  const group = `check-vague:${i}`;
  items.push({ id: `${group}`, kind: "check_strength", group, split: splitOf(group), category: "unobservable_ac", ac_text: ac, check_cmd: cmd, test_body: null, labels: { pins_strong: null, ac_observable: 0 } });
});

// ---------- v3 expansion (after all v1/v2 items, so none of them changes) ----------
for (const repo of REPOS) mineRepo(repo, QUOTA_V3, ORDER_V3, 0.5, 3);

// ---------- write ----------
const counts = {};
for (const it of items) {
  const k = `${it.kind}/${it.category}`;
  counts[k] ??= { tune: 0, heldout: 0 };
  counts[k][it.split]++;
}
const byKind = {};
for (const it of items) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;
const fixture = {
  version: 1,
  qset: "test-integrity-v3",
  generated_by: "calibration/make-test-integrity-fixture.mjs",
  seed: SEED,
  sources,
  notes: "Labels by construction; null = ambiguous by construction, excluded from that metric. Mined lines are real; mutations and step texts are synthetic.",
  totals: { items: items.length, ...byKind, tune: items.filter((x) => x.split === "tune").length, heldout: items.filter((x) => x.split === "heldout").length },
  counts,
  items,
};
fs.writeFileSync(OUT, JSON.stringify(fixture, null, 1) + "\n");
console.log(JSON.stringify(fixture.totals));
console.table(Object.fromEntries(Object.entries(counts).sort()));
