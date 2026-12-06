import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import testRunner from "node:test";
import assert from "node:assert/strict";

import { readCoverage, coverageState } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

// the mirrors helper below is exported to guard-first-target-mirror-validation.test.mjs;
// importing this file must not re-run the pins, so they register only when the
// runner loaded this file as the entry. realpath on both sides: temp copies can
// live behind a symlink (/tmp), and node records import.meta.url through it.
const entryOf = (p) => {
  try {
    return p === undefined ? null : realpathSync(path.resolve(p));
  } catch {
    return null;
  }
};
const asEntry = entryOf(process.argv[1]) === entryOf(fileURLToPath(import.meta.url));
const test = asEntry ? testRunner : () => {};

// the fs-only pins must hold without git history, so root comes from this
// file's own location (test/ is five levels below the repo root), not from git
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..", "..");
const guardDir = path.join(root, ".claude", "specs", "guard-integrity.guards", "KI-69");
const kiFile = path.join(root, ".claude", "specs", "guard-integrity.known-issues.md");
export const recorderPath = ["plugins", "spec-workflow", "skills", "spec-guard", "scripts", "guard-record.mjs"].join("/");
const modelRelPath = [".claude", "specs", "guard-integrity.guards", "KI-69", "Publication.tla"].join("/");
const guardFiles = ["Publication.tla", "Rules.tla", "Normal.cfg", "Broken.cfg", "Property.md", "Coverage.json", "Review.md"];
const actions = [
  "TakeLock",
  "DemoteStatus",
  "WriteAheadSection",
  "CreateAttempt",
  "PersistResult",
  "PublishSection",
  "PublishStatus",
  "ReleaseLock",
  "Crash",
  "Reclaim",
  "Done",
];
const coveredSymbols = [
  "writeAtomic",
  "acquireLock",
  "reclaimStale",
  "releaseLock",
  "nextStatus",
  "renderSection",
  "putSection",
  "writeAhead",
  "publishAttempts",
  "publishResult",
  "main",
];
const provenanceTestFiles = [
  "guard-record-approval-token.test.mjs",
  "guard-record-model-snapshot.test.mjs",
  "guard-record-property-baseline.test.mjs",
  "guard-record-dispositions.test.mjs",
  "guard-record-evidence-classes.test.mjs",
  "guard-record-replay.test.mjs",
  "spec-guard-lifecycle-docs.test.mjs",
];

const git = (...args) => {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
};
const showAt = (rev, relPath) => git("show", `${rev}:${relPath}`);
const collapse = (s) => s.replace(/\s+/g, " ").trim();

// top-level operator definitions of a TLA+ module: name -> its text up to the
// next definition or the module's ==== end
function tlaDefs(text) {
  const out = new Map();
  const lines = text.split("\n");
  let name = null;
  const buf = [];
  for (const line of lines) {
    if (/^====/.test(line)) break;
    const m = /^([A-Za-z][A-Za-z0-9_]*)(\([^)]*\))? ==/.exec(line);
    if (m) {
      if (name !== null) out.set(name, buf.join("\n"));
      name = m[1];
      buf.length = 0;
      buf.push(line);
    } else if (name !== null) {
      buf.push(line);
    }
  }
  if (name !== null) out.set(name, buf.join("\n"));
  return out;
}

// one finding per defect; empty means every definition that Next uses carries
// its own well-formed mirrors citation in its own block. Citations are never
// collected across the file: that would let one action's valid line cover
// another action's malformed or missing one.
export function actionMirrorFindings(pubText, bodyLines) {
  const defs = tlaDefs(pubText);
  const next = defs.get("Next");
  if (!next) return ["Publication.tla does not define Next"];
  const problems = [];
  const used = [...defs.keys()].filter((n) => n !== "Next" && new RegExp(`\\b${n}\\b`).test(next));
  for (const name of used) {
    const block = defs.get(name);
    const found = [...block.matchAll(/\\\* mirrors: ([^\s:]+):(\d+) "([^"]+)"/g)];
    if (found.length === 0) {
      problems.push(block.includes("mirrors") ? `${name} carries a malformed mirrors comment` : `${name} carries no mirrors comment`);
      continue;
    }
    for (const [, mirrorPath, lineNo, anchor] of found) {
      if (mirrorPath !== recorderPath) problems.push(`${name}: mirrors path ${mirrorPath} is not the recorder`);
      const line = bodyLines[Number(lineNo) - 1];
      if (line === undefined) problems.push(`${name}: the recorder has no line ${lineNo} at the bound commit`);
      else if (!line.includes(anchor)) problems.push(`${name}: recorder line ${lineNo} does not contain the anchor ${anchor}`);
    }
  }
  return problems;
}

function boundCommit() {
  const pub = fs.readFileSync(path.join(guardDir, "Publication.tla"), "utf8");
  const m = /^\\\* bound: ([0-9a-f]{40})\s*$/.exec(pub.split("\n")[0]);
  assert.ok(m, "Publication.tla line 1 is not a \\* bound: line");
  return m[1];
}

test("P-8.1 known-issues row KI-69", () => {
  const rows = fs.readFileSync(kiFile, "utf8").split("\n").filter((l) => /^\s*\|\s*KI-69\s*\|/.test(l));
  assert.equal(rows.length, 1, `expected exactly one KI-69 row, found ${rows.length}`);
  const cells = rows[0].split("|").map((c) => c.trim());
  const expected = [
    "KI-69",
    "S06 first target (guard-lifecycle AC-12)",
    "Two recorders of one entry interleave, or one is killed between persisting result.json and publishing the section and Status",
    'A guarded Status or a "Current result: pass" section over a latest attempt that is not a credited pass',
    "Record a blocked recheck; fix the publication order",
  ];
  assert.deepEqual(cells.slice(1, 6), expected);
});

test("P-8.2 model files, configs, Spec and the single witnessed write", () => {
  for (const f of guardFiles) {
    assert.ok(fs.statSync(path.join(guardDir, f)).isFile(), `${f} is missing from the model directory`);
  }

  const prop = fs.readFileSync(path.join(guardDir, "Property.md"), "utf8");
  assert.match(prop, /^Bounds:/m);
  assert.match(prop, /^Assumptions:/m);
  assert.match(prop, /^Not modeled:/m);
  assert.match(prop, /^Rules:\s*NoMasquerade\s*$/m);

  const normal = fs.readFileSync(path.join(guardDir, "Normal.cfg"), "utf8").split("\n");
  const broken = fs.readFileSync(path.join(guardDir, "Broken.cfg"), "utf8").split("\n");
  assert.equal(normal[0], "SPECIFICATION Spec");
  assert.equal(broken[0], "SPECIFICATION Spec");
  assert.ok(normal.some((l) => /^INVARIANT\s+NoMasquerade\s*$/.test(l.trim())), "Normal.cfg does not list INVARIANT NoMasquerade");
  const writeAheadLine = (ls, value) => ls.some((l) => new RegExp(["WriteAhead", "\\s*=\\s*", value].join("")).test(l));
  assert.ok(writeAheadLine(normal, "TRUE"), "Normal.cfg does not set the guard constant to TRUE");
  const outcomesLine = normal.find((l) => /\bOutcomes\b/.test(l));
  assert.ok(outcomesLine && outcomesLine.includes('"stale"'), "Outcomes in Normal.cfg does not include the stale value");

  assert.equal(normal.length, broken.length, "Broken.cfg has a different line count than Normal.cfg");
  const differing = [];
  for (let i = 0; i < normal.length; i += 1) if (normal[i] !== broken[i]) differing.push(i);
  assert.equal(differing.length, 1, `Broken.cfg differs from Normal.cfg in ${differing.length} lines`);
  assert.match(normal[differing[0]], /WriteAhead\s*=\s*TRUE/);
  assert.match(broken[differing[0]], /WriteAhead\s*=\s*FALSE/);

  const pub = fs.readFileSync(path.join(guardDir, "Publication.tla"), "utf8");
  const defs = tlaDefs(pub);
  assert.equal(collapse(defs.get("Spec")), "Spec == Init /\\ [][Next]_vars");

  const writingWitnessed = [...defs.entries()].filter(([, block]) => block.includes("witnessed'"));
  assert.equal(writingWitnessed.length, 1, "witnessed' is assigned in more than one definition");
  assert.equal(writingWitnessed[0][0], "PublishStatus", "witnessed' is not assigned by PublishStatus");
  assert.ok(writingWitnessed[0][1].includes("crashedPersisted"), "the witnessed write does not require the other recorder's persisted crash");

  const rules = fs.readFileSync(path.join(guardDir, "Rules.tla"), "utf8");
  assert.equal(collapse(tlaDefs(rules).get("Witness")), "Witness == witnessed");
});

test("P-8.3 registry validates at the bound commit with exact ranges", () => {
  const bound = boundCommit();
  const read = readCoverage(guardDir);
  assert.ok(!read.absent, "Coverage.json is absent");
  assert.ok(!read.reason, `readCoverage: ${read.reason ?? "ok"}`);
  const coverage = read.coverage;

  assert.equal(coverage.repos.repo.synced, bound, "repos.repo.synced is not the bound commit");
  assert.equal(coverage.items.length, coveredSymbols.length);
  assert.deepEqual(coverage.items.map((i) => i.symbol).sort(), [...coveredSymbols].sort());
  for (const item of coverage.items) {
    assert.equal(item.repo, "repo");
    assert.equal(item.path, recorderPath);
  }

  const state = coverageState(coverage, { repo: root }, { head: { repo: bound } });
  assert.ok(!state.reason, `coverageState: ${state.reason}`);
  for (const item of state.items) {
    assert.equal(item.drift, null, `${item.symbol} reports drift ${item.drift} at the bound commit`);
  }

  const bodyLines = showAt(bound, recorderPath).split("\n");
  for (const item of coverage.items) {
    const defRe = new RegExp(item.definition);
    const at = bodyLines.findIndex((l) => defRe.test(l));
    assert.ok(at >= 0, `${item.symbol}: definition not found in the file at the bound commit`);
    let close = -1;
    for (let j = at + 1; j < bodyLines.length; j += 1) {
      if (bodyLines[j] === "}") {
        close = j;
        break;
      }
    }
    assert.ok(close > at, `${item.symbol}: no closing brace after the definition`);
    assert.deepEqual(item.lines, [at + 1, close + 1], `${item.symbol}: lines are not [definition, closing brace]`);
  }

  // the writer targets, assembled from parts so no line of this file names one
  const targets = [["writeAtomic", "(", "kiFile"], ["writeAtomic", "(", "guardsFile"]].map((parts) => parts.join(""));
  for (const target of targets) {
    assert.ok(
      coverage.writers.some((w) => new RegExp(w.pattern).test(target)),
      `writers has no pattern matching the ${target.replace(/\(/, "")} write`,
    );
  }
  for (const writer of coverage.writers) {
    const re = new RegExp(writer.pattern);
    assert.ok(bodyLines.some((l) => re.test(l)), `writer pattern (${writer.label ?? "unlabeled"}) matches no line at the bound commit`);
  }
});

test("P-8.4 mirrors citations hold at the bound commit", () => {
  const bound = boundCommit();
  const pub = fs.readFileSync(path.join(guardDir, "Publication.tla"), "utf8");
  const bodyLines = showAt(bound, recorderPath).split("\n");
  const problems = actionMirrorFindings(pub, bodyLines);
  assert.equal(problems.length, 0, problems.join("; "));
});

test("P-8.5 review notes present", () => {
  const review = fs.readFileSync(path.join(guardDir, "Review.md"), "utf8");
  assert.match(review, /^Not modeled:/m);
  assert.match(review, /^Bounds:/m);
});

test("P-8.6 provenance base derived from git history", () => {
  const bound = boundCommit();
  const modelCommit = git("log", "-1", "--format=%H", "--", modelRelPath).trim();
  assert.match(modelCommit, /^[0-9a-f]{40}$/, "the model has no commit yet");
  const chain = git("rev-list", "--first-parent", `${modelCommit}^`).split("\n").filter(Boolean);
  const step8Paths = [
    ".claude/specs/guard-integrity.guards/",
    ".claude/specs/guard-integrity.known-issues.md",
    ".claude/specs/guard-lifecycle-2.known-issues.md",
    ".claude/specs/guard-lifecycle-2.plan.md",
    "plugins/spec-workflow/review-tracker/test/guard-first-target.test.mjs",
  ];
  const inStep8 = (f) => step8Paths.some((p) => (p.endsWith("/") ? f.startsWith(p) : f === p));
  let base = null;
  for (const commit of chain) {
    const d = spawnSync("git", ["diff", "--name-only", `${commit}^`, commit], { cwd: root, encoding: "utf8" });
    const files = d.status === 0 ? d.stdout.split("\n").filter(Boolean) : null;
    if (files === null || !files.every(inStep8)) {
      base = commit;
      break;
    }
  }
  assert.equal(base, bound, `first non-step-8 commit on the first-parent chain is ${base}, not the bound commit`);
  for (const f of provenanceTestFiles) {
    const r = spawnSync("git", ["cat-file", "-e", `${bound}:plugins/spec-workflow/review-tracker/test/${f}`], { cwd: root });
    assert.equal(r.status, 0, `${f} does not exist at the bound commit`);
  }
  const recorderAtBound = showAt(bound, recorderPath);
  assert.ok(recorderAtBound.includes("after-model-snapshot"));
  assert.ok(recorderAtBound.includes("counterexample replay:"));
});

test("P-8.7 Next references every action; rule definitions exact", () => {
  const pub = fs.readFileSync(path.join(guardDir, "Publication.tla"), "utf8");
  const defs = tlaDefs(pub);
  const next = defs.get("Next");
  assert.ok(next, "Publication.tla does not define Next");
  for (const name of actions) {
    assert.match(next, new RegExp(`\\b${name}\\b`), `Next does not reference ${name}`);
    const block = defs.get(name);
    assert.ok(block, `${name} is not defined in Publication.tla`);
    assert.match(block, /\\\* mirrors:/, `${name} carries no mirrors comment`);
  }
  const expectedLatest = 'Len(attempts) > 0 /\\ attempts[Len(attempts)].outcome = "pass" /\\ attempts[Len(attempts)].persisted';
  const latestBlock = collapse(defs.get("LatestIsPersistedPass"));
  assert.ok(latestBlock.startsWith("LatestIsPersistedPass == "), "LatestIsPersistedPass is not a single-line operator definition");
  assert.equal(latestBlock.slice("LatestIsPersistedPass == ".length), expectedLatest);

  const rules = fs.readFileSync(path.join(guardDir, "Rules.tla"), "utf8");
  const rulesDefs = tlaDefs(rules);
  const expectedRule = 'NoMasquerade == (status = "guarded" \\/ section = "pass") => LatestIsPersistedPass';
  assert.equal(collapse(rulesDefs.get("NoMasquerade")), expectedRule);
});
