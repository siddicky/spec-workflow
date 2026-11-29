// R-golden: what a test compares against an old commit comes from a committed golden fixture, never from git history at run time.
// The three fixtures under test/fixtures/ are generated from git history by the commands held in this file's own source (not in the
// fixtures), each with the sha256 of the bytes it must have:
//   P-9.4 fixture digests  every fixture's sha256 equals the constant below, wherever this runs (a deployment snapshot has no .git)
//   P-9.4 provenance       every generating command, commit and file list below equals the one the approved plan's R-golden paragraph
//                          names, so this file cannot point the regeneration at another commit without contradicting the plan. The
//                          commands are the argument lists the generators run (a recorded command that no generator runs is a
//                          contradiction), and history-fix-hunks.json records, in its header, the commit and file list it was made
//                          from: the header must equal this file's constants. A commit whose files the plan does not list (41257a8)
//                          has its list recorded in that header, and `P-9.4 regeneration` checks every list against git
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
// listing "plan": the plan's R-golden paragraph names the commit's files, and they must equal `files`. listing "header": the plan names
// none (41257a8), so `files` is recorded in the fixture's header and is checked against git: it is exactly the tracker's own source
// files (`server/*.mjs`, `bin/*.mjs`) the commit changed.
const FIXES = [
  { short: "3a668af", full: "3a668afcdfed965bcf4447a8f5a4b78609adc8dd", listing: "plan", files: [`${RT}/server/impl.mjs`] },
  { short: "41257a8", full: "41257a8ce17ad0d7271236dd91b111b827ed4303", listing: "header", files: [`${RT}/server/impl.mjs`] },
  { short: "617f005", full: "617f0057f1a22b80fa0ec7af5f3d3b86e46a3255", listing: "plan", files: [`${RT}/server/environment.mjs`, `${RT}/server/impl.mjs`, `${RT}/bin/check-delta.mjs`] },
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
// `command` is how the plan and this file's readers name the generating command; `argv` is what the generators run (git arguments,
// `<commit>` and `<file>` filled in per fix); `plumbing` lists, per step, the flags that only shape the output for the parser (NUL
// separators, no colour, no rename detection, the context width) and are not part of the recorded command. P-9.4 provenance runs the
// generators against a recording git and requires every argument list they really spawn, less the plumbing, to equal the recorded
// command token by token, so a flag dropped or changed in the generator (`-r`, say) contradicts the recorded command.
const SPECS = [
  { file: "base-test-impl-seq.sh.txt", command: `git show ${BASE.short}:${RT}/test/test-impl-seq.sh`, argv: [["show", `${BASE.full}:${RT}/test/test-impl-seq.sh`]], plumbing: [[]], sha256: "bf3cb8310e73a3c9d83199d45023a4944f59227d9155eacd73aa5415eca65165" },
  { file: "history-fix-hunks.json", command: "git show <commit> -- <file>", argv: [["show", "--no-color", "--no-ext-diff", "--no-renames", "--format=", "--unified=3", "<commit>", "--", "<file>"]], plumbing: [["--no-color", "--no-ext-diff", "--no-renames", "--format=", "--unified=3"]], sha256: "007c8a1598b3a6197b9113be476284794a323e19a351a71c805dc8dc668de67c" },
  { file: "rust-mentions-base.txt", command: `git ls-tree -r ${BASE.short}, then git cat-file --batch`, argv: [["ls-tree", "-r", "-z", BASE.full], ["cat-file", "--batch"]], plumbing: [["-z"], []], sha256: "d1862be591259c679572546945661a942181485264100e481dc622d9970f674b" },
];
const SOURCE = { base: BASE, fixes: FIXES, words: MENTION_WORDS, scan: SCAN, specs: SPECS };

// ---- generators (the only code that reads git history)
// generators:begin
const GIT_ENV = () => childEnv();
// the global options every git call starts with (not part of a recorded command)
const GIT_GLOBAL = ["-c", "core.quotepath=off"];
const realExec = (cwd, args, { input, raw = false } = {}) =>
  spawnSync("git", args, { cwd, env: GIT_ENV(), input: input === undefined ? undefined : Buffer.from(input), encoding: raw ? "buffer" : "utf8", maxBuffer: 256 * 1024 * 1024 });
// the one place git is run: P-9.4 provenance swaps in a recorder to see the argument lists the generators really spawn
let exec = realExec;
function git(cwd, args, { input, raw = false } = {}) {
  const r = exec(cwd, [...GIT_GLOBAL, ...args], { input, raw });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.error?.message ?? String(r.stderr)}`);
  return r.stdout;
}
function requireCommit(cwd, full) {
  const r = exec(cwd, ["cat-file", "-e", `${full}^{commit}`], {});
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
// the arguments of one step of a spec with `<commit>` and `<file>` filled in
const stepArgs = (spec, i, fix) => spec.argv[i].map((a) => (fix ? a.replace("<commit>", fix.full).replace("<file>", fix.file) : a));
function generateBase(cwd, spec, src) {
  requireCommit(cwd, src.base.full);
  return git(cwd, stepArgs(spec, 0).map((a) => a.replace(BASE.full, src.base.full)), { raw: true });
}
// the header of history-fix-hunks.json: the command and the commits and files its entries come from
const hunksHeader = (spec, src) => ({ command: spec.command, commits: src.fixes.map((f) => ({ short: f.short, commit: f.full, listing: f.listing, files: f.files })) });
function generateHunks(cwd, spec, src) {
  const entries = [];
  for (const fix of src.fixes) {
    requireCommit(cwd, fix.full);
    for (const file of fix.files) {
      const diff = git(cwd, stepArgs(spec, 0, { full: fix.full, file }));
      entries.push({ commit: fix.full, short: fix.short, file, hunks: parseHunks(diff) });
    }
  }
  return Buffer.from(`${JSON.stringify({ generated: hunksHeader(spec, src), entries }, null, 2)}\n`);
}
function isScanned(entry, src) {
  const { mode, type, p } = entry;
  if (type !== "blob" || (mode !== "100644" && mode !== "100755")) return false;
  if (p.split("/").includes(src.scan.excludedSegment) || p.startsWith(src.scan.excludedRoot)) return false;
  return src.scan.roots.some((r) => p.startsWith(r)) || src.scan.scriptsGlob.test(p);
}
function generateMentions(cwd, spec, src) {
  requireCommit(cwd, src.base.full);
  const tree = git(cwd, stepArgs(spec, 0).map((a) => a.replace(BASE.full, src.base.full))).split("\0").filter(Boolean).map((row) => {
    const [meta, p] = [row.slice(0, row.indexOf("\t")), row.slice(row.indexOf("\t") + 1)];
    const [mode, type, oid] = meta.split(" ");
    return { mode, type, oid, p };
  }).filter((e) => isScanned(e, src)).sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
  const blobs = git(cwd, stepArgs(spec, 1), { input: tree.map((e) => `${e.oid}\n`).join(""), raw: true });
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

// ---- provenance: this file's constants against the plan's R-golden paragraph and against the fixture's own header
const rel = (p) => p.replace(`${RT}/`, "");
// what a recorded command says about the git it runs: its subcommands, the commits it names and the paths it names
const commandProblems = (spec, src, planShorts) => {
  const problems = [];
  const subs = [...spec.command.matchAll(/\bgit ([a-z-]+)/g)].map((m) => m[1]);
  if (subs.join() !== spec.argv.map((a) => a[0]).join()) problems.push(`${spec.file}: the recorded command runs git ${subs}, the generator runs git ${spec.argv.map((a) => a[0])}`);
  const named = [...spec.command.matchAll(/(?<![0-9a-f])[0-9a-f]{7}(?![0-9a-f])/g)].map((m) => m[0]);
  const run = spec.argv.flat().flatMap((a) => [...a.matchAll(/(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g)].map((m) => m[0].slice(0, 7)));
  if ([...new Set(named)].sort().join() !== [...new Set(run)].sort().join()) problems.push(`${spec.file}: the recorded command names commits ${[...new Set(named)].sort()}, the generator runs ${[...new Set(run)].sort()}`);
  for (const c of named) if (!planShorts.has(c)) problems.push(`${spec.file}: the recorded command names ${c}, which the plan does not`);
  for (const a of spec.argv.flat()) if (a.includes(":") && !spec.command.includes(a.slice(a.indexOf(":") + 1))) problems.push(`${spec.file}: the recorded command does not name the path ${a.slice(a.indexOf(":") + 1)} the generator reads`);
  return problems;
};
// The argument lists a generator really spawns, recorded by running it against a git that runs nothing (it answers "ok, empty"); the
// commit-existence probes (`cat-file -e`) are left out. A generator that throws against it is itself a problem.
function spawnedArgv(spec, src) {
  const calls = [], saved = exec;
  exec = (cwd, args, opts) => { calls.push(args); return { status: 0, stdout: opts.raw ? Buffer.alloc(0) : "", stderr: "" }; };
  try { GENERATORS[spec.file](HERE, spec, src); } finally { exec = saved; }
  return calls.filter((a) => !(a[0] === "cat-file" && a[1] === "-e"));
}
// The recorded command, token by token: one list per `git ...` step, a short commit widened to the full one this file knows it by.
const recordedSteps = (spec, src, fix) => {
  const known = [src.base.full, ...src.fixes.map((f) => f.full)];
  const widen = (t) => t.replace(/(?<![0-9a-f])[0-9a-f]{7}(?![0-9a-f])/g, (m) => known.find((f) => f.startsWith(m)) ?? m);
  return spec.command.split(/,\s*then\s+/).map((step) => step.trim().replace(/^git\s+/, "").split(/\s+/).map((t) => (fix ? t.replace("<commit>", fix.full).replace("<file>", fix.file) : t)).map(widen));
};
// Every argument list the generator spawns, less its global options and its declared plumbing flags, equals the recorded step's tokens.
function argvProblems(spec, src) {
  let calls;
  try { calls = spawnedArgv(spec, src); } catch (e) { return [`${spec.file}: the generator does not run against the recorded sources: ${e.message}`]; }
  const problems = [];
  const jobs = spec.file === "history-fix-hunks.json" ? src.fixes.flatMap((fix) => fix.files.map((file) => ({ fix: { full: fix.full, file } }))) : [{}];
  const expected = jobs.flatMap((job) => recordedSteps(spec, src, job.fix));
  if (calls.length !== expected.length) return [`${spec.file}: the generator runs ${calls.length} git commands, the recorded command has ${expected.length}`];
  calls.forEach((call, i) => {
    const step = i % spec.argv.length;
    if (call.slice(0, GIT_GLOBAL.length).join(" ") !== GIT_GLOBAL.join(" ")) return problems.push(`${spec.file}: git run ${i + 1} does not start with ${GIT_GLOBAL.join(" ")}`);
    const rest = call.slice(GIT_GLOBAL.length);
    for (const flag of spec.plumbing?.[step] ?? []) {
      const at = rest.indexOf(flag);
      if (at < 0) problems.push(`${spec.file}: git run ${i + 1} lacks its declared plumbing flag ${flag}`); else rest.splice(at, 1);
    }
    if (rest.join("\0") !== expected[i].join("\0")) problems.push(`${spec.file}: git run ${i + 1} is git ${rest.join(" ")}, the recorded command is git ${expected[i].join(" ")}`);
  });
  return problems;
}
function provenanceProblems(src, planText, header) {
  const problems = [];
  const para = planText.split("\n").find((l) => l.startsWith("- **R-golden"));
  if (!para) return ["the plan has no R-golden paragraph"];
  const ticks = new Set([...para.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  const shorts = new Set([...para.matchAll(/\b[0-9a-f]{7}\b/g)].map((m) => m[0]));
  const mine = new Set([src.base.short, ...src.fixes.map((f) => f.short)]);
  if ([...shorts].sort().join() !== [...mine].sort().join()) problems.push(`commits: the plan names ${[...shorts].sort()}, this file ${[...mine].sort()}`);
  for (const f of src.fixes) if (!f.full.startsWith(f.short)) problems.push(`${f.short} is not the start of ${f.full}`);
  if (!src.base.full.startsWith(src.base.short)) problems.push(`${src.base.short} is not the start of ${src.base.full}`);
  for (const s of src.specs) if (!ticks.has(s.file)) problems.push(`the plan does not name the fixture ${s.file}`);
  // every recorded generating command: the base and the hunks command are named in the plan as written; the mentions command is
  // named by what it does (the whole-word listing of the base tree), so it is held to the commits and subcommands it runs
  const [base, hunks, mentions] = src.specs;
  if (!ticks.has(base.command)) problems.push(`the plan does not name the command ${base.command}`);
  if (!ticks.has(hunks.command)) problems.push(`the plan does not name the command ${hunks.command}`);
  for (const spec of src.specs) problems.push(...commandProblems(spec, src, shorts), ...argvProblems(spec, src));
  if (mentions.command !== `git ls-tree -r ${src.base.short}, then git cat-file --batch`) problems.push(`the mentions command ${mentions.command} is not a listing of the ${src.base.short} tree read with git cat-file`);
  // the fix commits' files: the plan names them after the commit ("3a668af `server/impl.mjs`, 41257a8, and 617f005 ...")
  const named = (short) => {
    const m = new RegExp(`${short}(?![0-9a-f])`).exec(para);
    if (!m) return [];
    const files = [];
    for (const part of para.slice(m.index + short.length).split(/,\s*(?:and\s+)?|\s+and\s+/)) {
      const f = part.match(/^\s*`((?:server|bin)\/[^`]+)`/);
      if (!f) break;
      files.push(f[1]);
    }
    return files;
  };
  const historyFiles = para.slice(para.indexOf("history-fix-hunks.json"), para.indexOf("rust-mentions-base.txt"));
  for (const f of src.fixes) {
    const want = named(f.short), have = f.files.map(rel);
    if (!["plan", "header"].includes(f.listing)) problems.push(`${f.short}: listing must be plan or header`);
    if (f.listing === "plan" && !want.length) problems.push(`${f.short}: this file takes the file list from the plan, which names none`);
    if (f.listing === "plan" && want.length && want.join() !== have.join()) problems.push(`${f.short}: the plan names ${want}, this file ${have}`);
    // a list the plan does not give is the header's: it must not contradict a list the plan does give
    if (f.listing === "header" && want.length) problems.push(`${f.short}: the plan names ${want}, so this file's own list is not the one to use`);
    if (!have.length) problems.push(`${f.short}: no files listed`);
    if (f.listing === "plan") for (const file of have) if (!historyFiles.includes(`\`${file}\``)) problems.push(`${f.short}: the plan does not name ${file}`);
  }
  for (const w of src.words) if (!para.includes(`\`${w}\``) && !para.includes(`/\`${w}\``)) problems.push(`the plan does not name the word ${w}`);
  const wordsInPlan = [...para.matchAll(/`(cargo)`\/`(rustc)`\/`(ephyra)`/g)].flatMap((m) => m.slice(1));
  if (wordsInPlan.join() !== src.words.join()) problems.push(`words: the plan names ${wordsInPlan}, this file ${src.words}`);
  if (!para.includes(`${src.base.short} tree`)) problems.push("the plan does not tie the mention listing to the base tree");
  // step 8's scanned paths: every extension and root this file scans is named in the plan's step 8
  const step8 = planText.split("\n").find((l) => l.includes("The scanned files are every")) ?? "";
  for (const x of src.scan.extensions) if (!step8.includes(`\`${x}\``)) problems.push(`step 8 does not name the extension ${x}`);
  for (const r of ["R/test", "R/bin", "R/server", "plugins/spec-workflow/skills/*/scripts", "node_modules", "R/companions"]) if (!step8.includes(r)) problems.push(`step 8 does not name ${r}`);
  const mineRoots = src.scan.roots.map((r) => r.replace(`${RT}/`, "R/").replace(/\/$/, ""));
  if (mineRoots.join() !== "R/test,R/bin,R/server") problems.push(`scan roots ${mineRoots} differ from step 8's`);
  // the committed fixture records what it was generated from: it must equal this file's constants, and its entries must be those files
  if (!header) problems.push("history-fix-hunks.json has no header recording its commits and files");
  else if (JSON.stringify(header.generated) !== JSON.stringify(hunksHeader(hunks, src))) problems.push(`the fixture header records ${JSON.stringify(header.generated)}, this file ${JSON.stringify(hunksHeader(hunks, src))}`);
  else if (JSON.stringify(header.entries.map((e) => [e.commit, e.file])) !== JSON.stringify(src.fixes.flatMap((f) => f.files.map((file) => [f.full, file])))) problems.push("the fixture's entries are not the commits and files its header records");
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

const historyFixture = () => JSON.parse(fixtureBytes("history-fix-hunks.json").toString("utf8"));
t("P-9.4 provenance", (ctx, end) => {
  const planText = fs.readFileSync(PLAN, "utf8"), header = historyFixture();
  assert.deepEqual(provenanceProblems(SOURCE, planText, header), []);
  // every commit has an exact, non-empty file list (41257a8's is the header's, the plan names none)
  for (const f of FIXES) assert.ok(f.files.length > 0 && new Set(f.files).size === f.files.length, f.short);
  assert.deepEqual(header.generated.commits.map((c) => [c.short, c.files]), FIXES.map((f) => [f.short, f.files]));
  // controls: pointing the regeneration at another commit, file or command contradicts the plan or the fixture's header
  const other = (patch, h = header) => provenanceProblems({ ...SOURCE, ...patch }, planText, h);
  const swapped = FIXES.map((f, i) => (i === 0 ? { ...f, short: "3a668ae", full: `3a668ae${f.full.slice(7)}` } : f));
  assert.notDeepEqual(other({ fixes: swapped }), []);
  assert.notDeepEqual(other({ fixes: FIXES.slice(0, 2) }), []);
  assert.notDeepEqual(other({ base: { short: "8de97be", full: `8de97be${BASE.full.slice(7)}` } }), []);
  assert.notDeepEqual(other({ fixes: FIXES.map((f, i) => (i === 2 ? { ...f, files: f.files.slice(1) } : f)) }), []);
  assert.notDeepEqual(other({ specs: SPECS.map((s, i) => (i === 0 ? { ...s, command: s.command.replace(BASE.short, "8de97be") } : s)) }), []);
  assert.notDeepEqual(other({ words: ["cargo", "rustc"] }), []);
  // the commit the plan lists no files for: its list is the header's, so a different list, an empty one and a header that differs are each refused
  assert.notDeepEqual(other({ fixes: FIXES.map((f, i) => (i === 1 ? { ...f, files: [`${RT}/server/environment.mjs`] } : f)) }), []);
  assert.notDeepEqual(other({ fixes: FIXES.map((f, i) => (i === 1 ? { ...f, files: [] } : f)) }), []);
  assert.notDeepEqual(other({ fixes: FIXES.map((f, i) => (i === 1 ? { ...f, files: [...f.files, `${RT}/server/environment.mjs`] } : f)) }), []);
  const editedHeader = (edit) => { const h = structuredClone(header); edit(h.generated.commits[1]); return h; };
  assert.notDeepEqual(other({}, editedHeader((c) => { c.files = []; })), []);
  assert.notDeepEqual(other({}, editedHeader((c) => { c.commit = FIXES[0].full; })), []);
  assert.notDeepEqual(other({}, { ...header, generated: undefined }), []);
  assert.notDeepEqual(other({}, null), []);
  assert.notDeepEqual(other({}, { ...header, entries: header.entries.filter((e) => e.short !== "41257a8") }), []);
  // the mentions command and the commands of the other two fixtures: each is held to what its generator runs and to the plan's commits
  const withSpec = (i, patch) => other({ specs: SPECS.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  assert.notDeepEqual(withSpec(2, { command: `git ls-tree -r 8de97be, then git cat-file --batch` }), []);
  assert.notDeepEqual(withSpec(2, { command: `git ls-tree -r ${BASE.short}` }), [], "the cat-file step is part of the command");
  assert.notDeepEqual(withSpec(2, { argv: [["ls-tree", "-r", "-z", FIXES[0].full], ["cat-file", "--batch"]] }), [], "the generator reads another commit");
  assert.notDeepEqual(withSpec(2, { argv: [["ls-tree", "-r", "-z", BASE.full]] }), [], "the generator runs no cat-file step");
  assert.notDeepEqual(withSpec(0, { argv: [["show", `${FIXES[1].full}:${RT}/test/test-impl-seq.sh`]] }), [], "the base fixture is read from another commit");
  assert.notDeepEqual(withSpec(1, { argv: [["log", "<commit>", "--", "<file>"]] }), [], "the hunks come from another git command");
  // the effective argv, token by token: any flag the generator spawns or drops that the recorded command does not say is refused
  const mentionsArgv = (...step0) => withSpec(2, { argv: [step0, ["cat-file", "--batch"]] });
  assert.deepEqual(mentionsArgv("ls-tree", "-r", "-z", BASE.full), [], "calibration: the real argv is accepted");
  assert.notDeepEqual(mentionsArgv("ls-tree", "-z", BASE.full), [], "the recursive flag is dropped");
  assert.notDeepEqual(mentionsArgv("ls-tree", "-r", "-z", "--full-tree", BASE.full), [], "an unrecorded flag is added");
  assert.notDeepEqual(mentionsArgv("ls-tree", "-r", BASE.full), [], "a declared plumbing flag is not run");
  assert.notDeepEqual(withSpec(2, { argv: [["ls-tree", "-r", "-z", BASE.full], ["cat-file", "--batch-check"]] }), [], "the cat-file mode changes");
  const hunksArgv = (...step0) => withSpec(1, { argv: [step0] });
  const real = SPECS[1].argv[0];
  assert.deepEqual(hunksArgv(...real), [], "calibration: the real hunks argv is accepted");
  assert.notDeepEqual(hunksArgv(...real.map((a) => (a === "--unified=3" ? "--unified=0" : a))), [], "the context width changes");
  assert.notDeepEqual(hunksArgv(...real.filter((a) => a !== "--")), [], "the path separator is dropped");
  assert.notDeepEqual(hunksArgv(...real, "--stat"), [], "an unrecorded flag is added");
  assert.notDeepEqual(withSpec(0, { argv: [["show", "--textconv", `${BASE.full}:${RT}/test/test-impl-seq.sh`]] }), [], "the base read gains a flag");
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
  // the file list of every commit against git: each listed file was changed by the commit with at least one hunk, and a list the plan does
  // not give (listing "header") is exactly the tracker's own source files (server/*.mjs, bin/*.mjs) that the commit changed
  const history = historyFixture();
  for (const fix of FIXES) {
    requireCommit(top, fix.full);
    const changed = git(top, ["show", "--no-renames", "--name-only", "--format=", fix.full]).split("\n").filter(Boolean);
    for (const file of fix.files) {
      assert.ok(changed.includes(file), `${fix.short} did not change ${file}`);
      const entry = history.entries.find((e) => e.commit === fix.full && e.file === file);
      assert.ok(entry && entry.hunks.some((h) => h.added.length + h.removed.length > 0), `${fix.short} ${file}: no changed lines recorded`);
    }
    if (fix.listing === "header") {
      const own = changed.filter((f) => new RegExp(`^${RT}/(?:server|bin)/[^/]+\\.mjs$`).test(f)).sort();
      assert.deepEqual(own, fix.files.slice().sort(), `${fix.short}: the recorded list is not the tracker source files the commit changed`);
    }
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
