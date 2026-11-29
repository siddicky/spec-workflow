// R-golden: what a test compares against an old commit comes from a committed golden fixture, never from git history at run time.
// The three fixtures under test/fixtures/ are generated from git history by the commands held in this file's own source (not in the
// fixtures), each with the sha256 of the bytes it must have:
//   P-9.4 fixture digests  every fixture's sha256 equals the constant below, wherever this runs (a deployment snapshot has no .git)
//   P-9.4 provenance       the commands, commits and file lists below equal the ones the approved plan's R-golden paragraph names,
//                          so this file cannot point the regeneration at another commit without contradicting the plan
//   P-9.4 regeneration     inside a git checkout, every fixture regenerates byte-equal from git; a missing commit object fails
// The fixtures, this file and the plan are protected paths, and no later step names them, so later steps read the fixtures only.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv, execGuard } from "./helpers/node-report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(HERE, "fixtures");
const RT = "plugins/spec-workflow/review-tracker";
const PLAN = path.resolve(HERE, "..", "..", "..", "..", ".claude", "specs", "s01-property-reliability.plan.md");

// ---- what the fixtures are generated from (checked against the plan by P-9.4 provenance)
const BASE = { short: "4c6a4fb", full: "4c6a4fb02c5a804b6c793c3cd09aaa67c4112637" };
const FIXES = [
  { short: "3a668af", full: "3a668afcdfed965bcf4447a8f5a4b78609adc8dd", files: [`${RT}/server/impl.mjs`] },
  { short: "41257a8", full: "41257a8ce17ad0d7271236dd91b111b827ed4303", files: [`${RT}/server/impl.mjs`] },
  { short: "617f005", full: "617f0057f1a22b80fa0ec7af5f3d3b86e46a3255", files: [`${RT}/server/environment.mjs`, `${RT}/server/impl.mjs`, `${RT}/bin/check-delta.mjs`] },
];
// the files whose lines mention one of these words are listed (whole words, any case)
const MENTION_WORDS = ["cargo", "rustc", "ephyra"];
const SCAN = {
  extensions: [".sh", ".zsh", ".mjs", ".js"],
  roots: [`${RT}/test/`, `${RT}/bin/`, `${RT}/server/`],
  scriptsGlob: /^plugins\/spec-workflow\/skills\/[^/]+\/scripts\//,
  excludedSegment: "node_modules",
  excludedRoot: `${RT}/companions/`,
};
const SPECS = [
  { file: "base-test-impl-seq.sh.txt", command: `git show ${BASE.short}:${RT}/test/test-impl-seq.sh`, sha256: "bf3cb8310e73a3c9d83199d45023a4944f59227d9155eacd73aa5415eca65165" },
  { file: "history-fix-hunks.json", command: "git show <commit> -- <file>", sha256: "6b50b54fed735fb8f75e248b588784a0893e182e391fada37bb2cc174bb3c466" },
  { file: "rust-mentions-base.txt", command: `git ls-tree -r ${BASE.short}, then git cat-file --batch`, sha256: "d1862be591259c679572546945661a942181485264100e481dc622d9970f674b" },
];
const SOURCE = { base: BASE, fixes: FIXES, words: MENTION_WORDS, scan: SCAN, specs: SPECS };

// ---- generators (the only code that reads git history)
// generators:begin
const GIT_ENV = () => childEnv();
function git(cwd, args, { input, raw = false } = {}) {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], { cwd, env: GIT_ENV(), input: input === undefined ? undefined : Buffer.from(input), encoding: raw ? "buffer" : "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.error?.message ?? String(r.stderr)}`);
  return r.stdout;
}
function requireCommit(cwd, full) {
  const r = spawnSync("git", ["cat-file", "-e", `${full}^{commit}`], { cwd, env: GIT_ENV() });
  if (r.status !== 0) throw new Error(`commit object ${full} is missing from this checkout`);
}
// the hunks of `git show <commit> -- <file>`: each with its header and its added and removed lines (context dropped)
function parseHunks(diff) {
  const hunks = [];
  let hunk = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) { hunk = { header: line, added: [], removed: [] }; hunks.push(hunk); continue; }
    if (!hunk || line.startsWith("\\")) continue;
    if (line.startsWith("+")) hunk.added.push(line.slice(1));
    else if (line.startsWith("-")) hunk.removed.push(line.slice(1));
  }
  return hunks;
}
function generateBase(cwd, spec, src) {
  requireCommit(cwd, src.base.full);
  return git(cwd, ["show", `${src.base.full}:${spec.command.split(":").pop()}`], { raw: true });
}
function generateHunks(cwd, spec, src) {
  const entries = [];
  for (const fix of src.fixes) {
    requireCommit(cwd, fix.full);
    for (const file of fix.files) {
      const diff = git(cwd, ["show", "--no-color", "--no-ext-diff", "--no-renames", "--format=", "--unified=3", fix.full, "--", file]);
      entries.push({ commit: fix.full, short: fix.short, file, hunks: parseHunks(diff) });
    }
  }
  return Buffer.from(`${JSON.stringify({ entries }, null, 2)}\n`);
}
function isScanned(entry, src) {
  const { mode, type, p } = entry;
  if (type !== "blob" || (mode !== "100644" && mode !== "100755")) return false;
  if (p.split("/").includes(src.scan.excludedSegment) || p.startsWith(src.scan.excludedRoot)) return false;
  return src.scan.roots.some((r) => p.startsWith(r)) || src.scan.scriptsGlob.test(p);
}
function generateMentions(cwd, spec, src) {
  requireCommit(cwd, src.base.full);
  const tree = git(cwd, ["ls-tree", "-r", "-z", src.base.full]).split("\0").filter(Boolean).map((row) => {
    const [meta, p] = [row.slice(0, row.indexOf("\t")), row.slice(row.indexOf("\t") + 1)];
    const [mode, type, oid] = meta.split(" ");
    return { mode, type, oid, p };
  }).filter((e) => isScanned(e, src)).sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
  const blobs = git(cwd, ["cat-file", "--batch"], { input: tree.map((e) => `${e.oid}\n`).join(""), raw: true });
  const word = new RegExp(`\\b(?:${src.words.join("|")})\\b`, "i");
  const lines = [];
  let at = 0;
  for (const e of tree) {
    const nl = blobs.indexOf(10, at);
    const [, , size] = blobs.subarray(at, nl).toString("utf8").split(" ");
    const body = blobs.subarray(nl + 1, nl + 1 + Number(size));
    at = nl + 1 + Number(size) + 1;
    if (body.includes(0)) continue;
    const text = body.toString("utf8");
    const scanned = src.scan.extensions.some((x) => e.p.endsWith(x)) || e.mode === "100755" || text.startsWith("#!");
    if (!scanned) continue;
    for (const line of text.split("\n")) if (word.test(line)) lines.push(`${e.p}\t${line.replace(/\r$/, "")}`);
  }
  return Buffer.from(lines.length ? `${lines.join("\n")}\n` : "");
}
const GENERATORS = { "base-test-impl-seq.sh.txt": generateBase, "history-fix-hunks.json": generateHunks, "rust-mentions-base.txt": generateMentions };
// generators:end

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const fixtureBytes = (file) => fs.readFileSync(path.join(FIXTURES_DIR, file));

// ---- provenance: this file's constants against the plan's R-golden paragraph
function provenanceProblems(src, planText) {
  const problems = [];
  const para = planText.split("\n").find((l) => l.startsWith("- **R-golden"));
  if (!para) return ["the plan has no R-golden paragraph"];
  const ticks = new Set([...para.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  const shorts = new Set([...para.matchAll(/\b[0-9a-f]{7}\b/g)].map((m) => m[0]));
  const mine = new Set([src.base.short, ...src.fixes.map((f) => f.short)]);
  if ([...shorts].sort().join() !== [...mine].sort().join()) problems.push(`commits: the plan names ${[...shorts].sort()}, this file ${[...mine].sort()}`);
  for (const f of src.fixes) if (!f.full.startsWith(f.short)) problems.push(`${f.short} is not the start of ${f.full}`);
  if (!src.base.full.startsWith(src.base.short)) problems.push(`${src.base.short} is not the start of ${src.base.full}`);
  for (const s of src.specs) {
    if (!ticks.has(s.file)) problems.push(`the plan does not name the fixture ${s.file}`);
  }
  const [base, hunks, mentions] = src.specs;
  if (!ticks.has(base.command)) problems.push(`the plan does not name the command ${base.command}`);
  if (!ticks.has(hunks.command)) problems.push(`the plan does not name the command ${hunks.command}`);
  // the fix commits' files: the plan names them after the commit ("3a668af `server/impl.mjs`, 41257a8, and 617f005 ...")
  const rel = (p) => p.replace(`${RT}/`, "");
  const named = (short) => {
    const i = para.indexOf(`${short} `);
    const rest = para.slice(i + short.length);
    const files = [];
    for (const part of rest.split(/,\s*(?:and\s+)?|\s+and\s+/)) {
      const m = part.match(/^\s*`((?:server|bin)\/[^`]+)`/);
      if (!m) break;
      files.push(m[1]);
    }
    return files;
  };
  const historyFiles = para.slice(para.indexOf("history-fix-hunks.json"), para.indexOf("rust-mentions-base.txt"));
  for (const f of src.fixes) {
    const want = named(f.short);
    const have = f.files.map(rel);
    if (want.length && want.join() !== have.join()) problems.push(`${f.short}: the plan names ${want}, this file ${have}`);
    for (const file of have) if (!historyFiles.includes(`\`${file}\``)) problems.push(`${f.short}: the plan does not name ${file}`);
  }
  for (const w of src.words) if (!para.includes(`\`${w}\``) && !para.includes(`/\`${w}\``)) problems.push(`the plan does not name the word ${w}`);
  const wordsInPlan = [...para.matchAll(/`(cargo)`\/`(rustc)`\/`(ephyra)`/g)].flatMap((m) => m.slice(1));
  if (wordsInPlan.join() !== src.words.join()) problems.push(`words: the plan names ${wordsInPlan}, this file ${src.words}`);
  if (!para.includes(`${BASE.short} tree`) && !para.includes(`in the ${src.base.short} tree`)) problems.push("the plan does not tie the mention listing to the base tree");
  void mentions;
  // step 8's scanned paths: every extension and root this file scans is named in the plan's step 8
  const step8 = planText.split("\n").find((l) => l.includes("The scanned files are every")) ?? "";
  for (const x of src.scan.extensions) if (!step8.includes(`\`${x}\``)) problems.push(`step 8 does not name the extension ${x}`);
  for (const r of ["R/test", "R/bin", "R/server", "plugins/spec-workflow/skills/*/scripts", "node_modules", "R/companions"]) if (!step8.includes(r)) problems.push(`step 8 does not name ${r}`);
  const mineRoots = src.scan.roots.map((r) => r.replace(`${RT}/`, "R/").replace(/\/$/, ""));
  if (mineRoots.join() !== "R/test,R/bin,R/server") problems.push(`scan roots ${mineRoots} differ from step 8's`);
  return problems;
}

// R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
function t(name, options, fn) {
  if (typeof options === "function") [options, fn] = [{}, options];
  test(name, options, guard.wrap(name, fn, { skip: options.skip }));
}

t("P-9.4 fixture digests", (ctx, end) => {
  for (const s of SPECS) {
    const bytes = fixtureBytes(s.file);
    assert.ok(bytes.length > 0, `${s.file} is empty`);
    assert.match(s.sha256, /^[0-9a-f]{64}$/, `${s.file}: no digest constant`);
    assert.equal(sha256(bytes), s.sha256, `${s.file} differs from the digest in this file's source`);
    // a fixture changed by one byte fails
    const changed = Buffer.from(bytes);
    changed[Math.floor(changed.length / 2)] ^= 1;
    assert.notEqual(sha256(changed), s.sha256, `${s.file}: a one-byte change kept the digest`);
  }
  assert.deepEqual(fs.readdirSync(FIXTURES_DIR).filter((f) => SPECS.some((s) => s.file === f)).sort(), SPECS.map((s) => s.file).sort());
  end();
});

t("P-9.4 provenance", (ctx, end) => {
  const planText = fs.readFileSync(PLAN, "utf8");
  assert.deepEqual(provenanceProblems(SOURCE, planText), []);
  // controls: pointing the regeneration at another commit, file or command contradicts the plan
  const other = (patch) => ({ ...SOURCE, ...patch });
  const swapped = FIXES.map((f, i) => (i === 0 ? { ...f, short: "3a668ae", full: `3a668ae${f.full.slice(7)}` } : f));
  assert.notDeepEqual(provenanceProblems(other({ fixes: swapped }), planText), []);
  assert.notDeepEqual(provenanceProblems(other({ fixes: FIXES.slice(0, 2) }), planText), []);
  assert.notDeepEqual(provenanceProblems(other({ base: { short: "8de97be", full: `8de97be${BASE.full.slice(7)}` } }), planText), []);
  assert.notDeepEqual(provenanceProblems(other({ fixes: FIXES.map((f, i) => (i === 2 ? { ...f, files: f.files.slice(1) } : f)) }), planText), []);
  assert.notDeepEqual(provenanceProblems(other({ specs: SPECS.map((s, i) => (i === 0 ? { ...s, command: s.command.replace(BASE.short, "8de97be") } : s)) }), planText), []);
  assert.notDeepEqual(provenanceProblems(other({ words: ["cargo", "rustc"] }), planText), []);
  end();
});

const probe = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: HERE, env: GIT_ENV(), encoding: "utf8" });
const IN_GIT = probe.status === 0 && probe.stdout.trim() === "true";
// skipped only outside a git checkout (a deployment snapshot has no .git); a linked worktree counts as a checkout
t("P-9.4 regeneration", { skip: IN_GIT ? false : "not inside a git checkout" }, (ctx, end) => {
  const top = git(HERE, ["rev-parse", "--show-toplevel"]).trim();
  for (const s of SPECS) {
    const bytes = GENERATORS[s.file](top, s, SOURCE);
    assert.ok(bytes.length > 0, `${s.file} regenerated empty`);
    assert.equal(sha256(bytes), sha256(fixtureBytes(s.file)), `${s.file} does not regenerate byte-equal from git`);
  }
  // a commit that does not exist fails, it is not skipped
  const ghost = { ...SOURCE, base: { short: "0000000", full: "0000000000000000000000000000000000000000" } };
  assert.throws(() => generateBase(top, SPECS[0], ghost), /missing/);
  assert.throws(() => generateMentions(top, SPECS[2], ghost), /missing/);
  assert.throws(() => generateHunks(top, SPECS[1], { ...SOURCE, fixes: [{ ...FIXES[0], full: ghost.base.full }] }), /missing/);
  end();
});

// R-exec: every declared test reached its last statement, apart from the one regeneration skip outside a git checkout
test("guard: executed-count", () => {
  assert.deepEqual(guard.problems((name) => name === "P-9.4 regeneration" && !IN_GIT), [], "declared tests that did not run to their last assertion");
  assert.equal(guard.declared.length, 3);
  // calibration: a body that returns early is listed
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  return assert.rejects(body(true), /returned before its last statement/).then(() => assert.deepEqual(early.problems(), ["early"]));
});
