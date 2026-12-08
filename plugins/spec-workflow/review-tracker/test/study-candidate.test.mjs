// Pins P-3.2, P-3.3, P-3.5, P-3.6: the candidate check (bin/study-candidate.mjs).
// Each pin is one top-level test(); loops over cases live inside the single body.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "study-candidate-")));
const stateDir = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const { assignStudyV2 } = await import("../bin/study-roster.mjs");
const { checkCandidate } = await import("../bin/study-candidate.mjs");

const hex = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const ARMS = ["seeded-baseline", "property-based", "agent-generators"];
const DESCRIPTIONS = { "seeded-baseline": "Hand written fixed sequences", "property-based": "Generated cases with shrinking", "agent-generators": "Generators tuned by the agent itself" };
const STUDY_ID = "pilot-study-1";

// ---- fixture repo ----
const repo = path.join(tmpRoot, "candidate");
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "commit.gpgsign=false", ...args], { env: gitEnv, encoding: "utf8" }).trim();
fs.mkdirSync(repo);
git(repo, "init", "-q");
// Commits `files` (path -> text, null deletes) on top of `parent` (a commit id, or null for the first commit).
function commit(parent, files) {
  if (parent) git(repo, "checkout", "-q", "--detach", parent);
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(repo, rel);
    if (text === null) { fs.rmSync(file, { force: true }); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "fixture");
  return git(repo, "rev-parse", "HEAD");
}

const HELD_1 = "export const mutants = ['held-one'];\n";
const HELD_2 = "export const mutants = ['held-two'];\n";
const TUNING = "tuning mutant list 7\n";
const heldOut = [
  { id: "H1", role: "held_out", sha256: hex(HELD_1), path: "mutants/held-1.mjs" },
  { id: "H2", role: "held_out", sha256: hex(HELD_2), path: "mutants/held-2.mjs" },
  { id: "T1", role: "tuning", sha256: hex(TUNING) },
];

const C0 = commit(null, { "README.md": "clean candidate\n", "src/a.mjs": "export const a = 1;\n" });
const C1 = commit(C0, {
  "mutants/held-1.mjs": HELD_1,
  "data/renamed-tuning.txt": TUNING,
  "src/notes.mjs": "// notes\n// more notes\n// tuned for agent-generators\nexport const n = 1;\n",
});
const C2 = commit(C0, { "vendor/copy.txt": HELD_2 });
const C3 = commit(C1, { "mutants/held-1.mjs": null, "data/renamed-tuning.txt": null, "src/notes.mjs": null });

// ---- study fixture (assigned for real; base_sha is patched in memory per case) ----
const protocolDoc = path.join(tmpRoot, "protocol.md");
fs.writeFileSync(protocolDoc, "evaluation protocol document\n");
const taskFile = (name, text) => { const f = path.join(tmpRoot, name); fs.writeFileSync(f, text); return f; };
const arms = ARMS.map((arm_id) => ({ arm_id, description: DESCRIPTIONS[arm_id], workflow: { models: { executor_model: `m-${arm_id}` }, budgets: { wave_cap: 8 } } }));
const protocol = {
  study_id: STUDY_ID, hypothesis: "arms differ", primary_metric: "verified delivery", evaluation_protocol: "eval-v1",
  evaluation_protocol_file: protocolDoc, evaluation_window_days: 14, missing_measurement_policy: "count as failure", harness_version: "h-1",
  arms, seed: "00".repeat(32), held_out: heldOut,
};
const tasks = [1, 2, 3].map((i) => ({ task_id: `t${i}`, block_id: "b1", base_sha: C0, task_file: taskFile(`t${i}.md`, `task ${i} text\n`) }));
let n = 0;
const fresh = () => path.join(tmpRoot, `studydir-${++n}`);
const studyDir = fresh();
const study = assignStudyV2(protocol, tasks, studyDir);
const readStudy = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "study.json"), "utf8"));

// The same study with episode `index` pointed at `base` (checkCandidate reads the record it is given).
function episodeAt(base, index = 0, record = study) {
  const copy = structuredClone(record);
  copy.episodes[index].task_revision.base_sha = base;
  return { study: copy, id: copy.episodes[index].episode_id };
}
const archiveRoot = path.join(stateDir, "experiments");
const check = (base, over = {}) => {
  const { study: s, id } = episodeAt(base, over.index ?? 0, over.study);
  return checkCandidate(s, over.studyDir ?? studyDir, id, over.repo ?? repo, over.archiveRoot ?? archiveRoot);
};
const kinds = (r) => r.problems.map((p) => p.kind).sort();

test("P-3.2 a candidate commit with a held-out file, a tuning blob and an arm id is reported without leaking either", () => {
  const result = check(C1);
  assert.equal(result.ok, false);
  const pathProblem = result.problems.find((p) => p.kind === "held_out_path");
  assert.deepEqual(pathProblem, { kind: "held_out_path", id: "H1", path: "mutants/held-1.mjs", source: "tree" });
  // the tuning blob sits at an undeclared path; it is found by content
  assert.deepEqual(result.problems.find((p) => p.kind === "held_out_content" && p.id === "T1"), { kind: "held_out_content", id: "T1", path: "data/renamed-tuning.txt", source: "tree" });
  assert.deepEqual(result.problems.filter((p) => p.kind === "study_metadata"), [{ kind: "study_metadata", path: "src/notes.mjs", line: 3, source: "tree" }]);
  assert.deepEqual([...new Set(kinds(result))], ["held_out_content", "held_out_path", "study_metadata"]);
  const text = JSON.stringify(result);
  for (const secret of [...ARMS, STUDY_ID, HELD_1, HELD_2, TUNING, "held-one", "tuning mutant list"]) assert.ok(!text.includes(secret), `result leaks ${secret}`);

  // One file that holds only one kind of study metadata gives exactly one problem naming that file and line.
  const otherEvaluator = study.episodes[1].evaluator_id;
  const cases = [
    ["only-study-id.txt", `line one\n${STUDY_ID}\n`, 2],
    ["only-description.txt", `a\nb\nc\nd ${DESCRIPTIONS["property-based"]} d\n`, 4],
    ["only-evaluator.txt", `${otherEvaluator}\n`, 1],
  ];
  for (const [name, content, line] of cases) {
    const c = commit(C0, { [name]: content });
    const r = check(c);
    assert.deepEqual(r.problems, [{ kind: "study_metadata", path: name, line, source: "tree" }], name);
    assert.equal(r.ok, false);
    assert.ok(!JSON.stringify(r).includes(otherEvaluator), name);
  }
});

test("P-3.3 a clean commit passes even with the held-out file uncommitted; deleted files are still found at their base_sha", () => {
  git(repo, "checkout", "-q", "--detach", C0);
  fs.mkdirSync(path.join(repo, "mutants"), { recursive: true });
  fs.writeFileSync(path.join(repo, "mutants/held-1.mjs"), HELD_1);
  try {
    assert.deepEqual(check(C0), { ok: true, problems: [] });
    // the same files were deleted by a later commit; the tree at C1 still holds them
    const afterDelete = check(C1);
    assert.equal(afterDelete.ok, false);
    assert.deepEqual([...new Set(kinds(afterDelete))], ["held_out_content", "held_out_path", "study_metadata"]);
    // and a base_sha after the deletion is clean even though the history holds them
    assert.deepEqual(check(C3), { ok: true, problems: [] });
  } finally {
    fs.rmSync(path.join(repo, "mutants"), { recursive: true, force: true });
  }
});

test("P-3.5 a renamed copy of a held-out blob at an undeclared path is reported with its held-out id", () => {
  const result = check(C2);
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, [{ kind: "held_out_content", id: "H2", path: "vendor/copy.txt", source: "tree" }]);
  assert.ok(!JSON.stringify(result).includes("held-two"));
});

test("P-3.6 a study directory inside the candidate repo is reported; outside the repo the same commit is ok", () => {
  assert.deepEqual(check(C0), { ok: true, problems: [] });
  const inside = path.join(repo, "studies", "s1");
  const insideStudy = assignStudyV2(protocol, tasks, inside);
  try {
    const { study: s, id } = episodeAt(C0, 0, insideStudy);
    const result = checkCandidate(s, inside, id, repo, archiveRoot);
    assert.equal(result.ok, false);
    const problem = result.problems.find((p) => p.kind === "study_files_in_candidate");
    assert.deepEqual(problem, { kind: "study_files_in_candidate", path: inside, source: "manifest" });
    assert.ok(result.problems.every((p) => p.kind === "study_files_in_candidate" && p.source === "manifest"));
    assert.ok(result.problems.some((p) => p.path === path.join(inside, `${id}.experiment.json`)));
  } finally {
    fs.rmSync(path.join(repo, "studies"), { recursive: true, force: true });
  }
  assert.deepEqual(check(C0), { ok: true, problems: [] });
});

// ---- supplementary checks (outside the pin namespace) ----
test("candidate check: archive root inside the repo, also through a symlink, is reported", () => {
  const inRepo = path.join(repo, "archives");
  const direct = check(C0, { archiveRoot: inRepo });
  assert.deepEqual(direct.problems.map((p) => [p.kind, p.source]), [["study_files_in_candidate", "manifest"]]);
  const { id } = episodeAt(C0);
  assert.equal(direct.problems[0].path, path.join(inRepo, ".episodes-v2", id));
  const link = path.join(tmpRoot, "link-to-repo");
  fs.symlinkSync(repo, link);
  const viaLink = check(C0, { archiveRoot: path.join(link, "archives") });
  assert.deepEqual(viaLink.problems.map((p) => p.kind), ["study_files_in_candidate"]);
  // a sibling directory that merely shares the repo path as a prefix is not inside it
  assert.deepEqual(check(C0, { archiveRoot: `${repo}-archives` }), { ok: true, problems: [] });
});

test("candidate check: task text metadata is reported as task_text, an edited or missing task file as task_text_changed", () => {
  const dir = fresh();
  const leaky = [
    { task_id: "u1", block_id: "b1", base_sha: C0, task_file: taskFile("u1.md", `intro\nuse ${STUDY_ID} here\n`) },
    { task_id: "u2", block_id: "b1", base_sha: C0, task_file: taskFile("u2.md", "plain task\n") },
    { task_id: "u3", block_id: "b1", base_sha: C0, task_file: taskFile("u3.md", "another plain task\n") },
  ];
  const s = assignStudyV2(protocol, leaky, dir);
  const at = (taskId) => s.episodes.findIndex((e) => e.task_id === taskId);

  const leak = check(C0, { study: s, studyDir: dir, index: at("u1") });
  assert.equal(leak.ok, false);
  assert.deepEqual(leak.problems, [{ kind: "study_metadata", path: leaky[0].task_file, line: 2, source: "task_text" }]);

  const clean = check(C0, { study: s, studyDir: dir, index: at("u2") });
  assert.deepEqual(clean, { ok: true, problems: [] });

  fs.appendFileSync(leaky[1].task_file, "x");
  const changed = check(C0, { study: s, studyDir: dir, index: at("u2") });
  assert.equal(changed.ok, false);
  assert.deepEqual(changed.problems, [{ kind: "task_text_changed", path: leaky[1].task_file, source: "task_text" }]);

  // a changed file is still scanned
  fs.appendFileSync(leaky[1].task_file, `\n${ARMS[0]}\n`);
  const both = check(C0, { study: s, studyDir: dir, index: at("u2") });
  assert.deepEqual(kinds(both), ["study_metadata", "task_text_changed"]);
  assert.equal(both.ok, false);

  fs.rmSync(leaky[2].task_file);
  const gone = check(C0, { study: s, studyDir: dir, index: at("u3") });
  assert.deepEqual(gone.problems, [{ kind: "task_text_changed", path: leaky[2].task_file, source: "task_text" }]);
});

test("candidate check: metadata on several lines is reported per line; held-out id is kept per entry", () => {
  const c = commit(C0, { "multi.txt": `${STUDY_ID.toUpperCase()} and ${ARMS[1]}\nnothing\n${ARMS[2].toUpperCase()}\n` });
  const r = check(c);
  assert.deepEqual(r.problems, [
    { kind: "study_metadata", path: "multi.txt", line: 1, source: "tree" },
    { kind: "study_metadata", path: "multi.txt", line: 3, source: "tree" },
  ]);
});

test("candidate check: an unknown episode or base_sha is refused, not reported as clean", () => {
  assert.throws(() => checkCandidate(study, studyDir, "no-such-episode", repo, archiveRoot), /not in this study/);
  assert.throws(() => check("0".repeat(40)), /not a commit/);
});
