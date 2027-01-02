import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";
import { evidenceByClass } from "../server/evidence-report.mjs";

const env = setupTestEnv("rt-guard-report-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts");
const GUARD_REPORT = path.join(SCRIPTS, "guard-report.mjs");
const GUARD_RECORD = path.join(SCRIPTS, "guard-record.mjs");
const TLC_FIXTURE = path.join(TRACKER_ROOT, "test", "fixtures", "tlc", "checkout");
const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const RUN_ID = "i-00000001-aaaa-4bbb-8ccc-000000000001";
const LATER_RUN_ID = "i-00000002-aaaa-4bbb-8ccc-000000000002";
const FIRST_ATTEMPT = "20261225T100000Z-001";
const TITLE = "### Checked within bounded models";
const LABEL = "Label: Checked within bounds";
const UNKNOWN_COMMIT = "d".repeat(40);
const NOT_COMPARED = "; the model was not compared with the code at this commit; mutation: not run";

const PINNED = { mode: "local", jar_sha256: PINNED_JAR_SHA256, pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" };
const CUSTOM = { mode: "custom", jar_sha256: null, pinned: false, tla2tools: null, runtime: null };

const short = (sha) => sha.slice(0, 12);
const fileNames = (dir) => fs.readdirSync(dir).sort();

const EVIDENCE = evidenceByClass({
  obligations: [{ id: "AC-1.E1", status: "satisfied", evidence_class: "machine", revision: 1 }],
  assumptions: [{ id: "A-1", status: "unverified", claim: "naïve clock – ✓", affects: ["AC-1.E1"] }],
}).lines;

function reportText({ slug = "demo", runId = RUN_ID } = {}) {
  return [
    `# spec-ralph report: ${slug}`, "",
    "## Proof", "", "Not shown locally:", "", "none", "",
    `- run: ${runId}`, `- plan: /plans/${slug}.plan.md`, "- outcome: **complete**", "",
    "## Waves", "", "| wave | picked |", "|---|---|", "| 1 | T-1 |", "",
    ...EVIDENCE, "",
    "## Contract changes", "", "| id | target |", "|---|---|", "| C-1 | AC-1 |",
  ].join("\n") + "\n";
}

let builds = 0;
function makeBuild({ workspace = null } = {}) {
  const root = path.join(env.root, `build-${++builds}`);
  const members = Object.fromEntries((workspace ?? ["repo"]).map((alias) => [
    alias,
    initGitRepo(path.join(root, alias), { "src/a.mjs": `export const name = "${alias}";\nexport const b = 2;\n` }),
  ]));
  const [repo] = Object.values(members);
  const stateRoot = workspace ? path.join(root, ".spec-ralph", "runs", "00000001") : path.join(repo.dir, ".spec-ralph");
  const specsDir = path.join(root, "specs");
  const evidenceDir = path.join(specsDir, "demo.guards.evidence");
  const trackerFile = path.join(stateRoot, "tracker.json");
  const reportFile = path.join(stateRoot, "report.md");
  fs.mkdirSync(stateRoot, { recursive: true });
  fs.mkdirSync(specsDir);
  fs.writeFileSync(reportFile, reportText());

  const eachMember = (value) => Object.fromEntries(Object.entries(members).map(([alias, member]) => [alias, value(member)]));
  const run = {
    run_id: RUN_ID,
    slug: "demo",
    status: "closed",
    outcome: "complete",
    ...(workspace
      ? { layout: 3, state_root: stateRoot, repos: eachMember((m) => ({ path: m.dir })), final_heads: eachMember((m) => m.head()) }
      : { layout: 2, repo: repo.dir, final_head: repo.head() }),
  };

  const build = {
    repo, members, specsDir, evidenceDir, stateRoot, trackerFile, reportFile, run,
    callerEnv: {},
    saveRun: (doc = run) => fs.writeFileSync(trackerFile, JSON.stringify(doc)),
    commit(files, member = repo) {
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(member.dir, file)), { recursive: true });
        fs.writeFileSync(path.join(member.dir, file), text);
        member.git("add", "--", file);
      }
      member.git("commit", "-qm", "change");
      return member.head();
    },
    attempt({ id = "KI-2", name = FIRST_ATTEMPT, head = run.final_head, raw, ...overrides } = {}) {
      const dir = path.join(evidenceDir, id, name);
      fs.mkdirSync(dir, { recursive: true });
      const result = {
        schema_version: 1, entry: id, slug: "demo", attempt: name, outcome: "pass", reason: "", bound_by: "build",
        repos: [{ alias: null, path: repo.dir, build_head: head, head, specs_changes: [], dirty_outside_specs: false }],
        checker: PINNED,
        property: { sha256: "0".repeat(64), sentence: "One charge.", rules: [{ name: "AtMostOneCharge", definition: "AtMostOneCharge == charges <= 1" }] },
        rule_text: ["AtMostOneCharge: AtMostOneCharge == charges <= 1"],
        bounds: ["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 2"],
        bounds_without_comments: true,
        ...overrides,
      };
      fs.writeFileSync(path.join(dir, "result.json"), raw ?? JSON.stringify(result));
    },
    report: () => fs.readFileSync(reportFile, "utf8"),
    runScript(args = [specsDir, "demo", trackerFile]) {
      const done = spawnSync(process.execPath, [GUARD_REPORT, ...args], { encoding: "utf8", env: cleanChildEnv(build.callerEnv) });
      return { exit: done.status, output: done.stdout + done.stderr };
    },
    write() {
      const done = build.runScript();
      assert.equal(done.exit, 0, done.output);
    },
    entries() {
      const lines = build.report().split("\n");
      const start = lines.indexOf(TITLE);
      assert.notEqual(start, -1);
      const end = lines.findIndex((line, i) => i > start && /^#{2,3} /.test(line));
      assert.deepEqual([lines[start + 1], lines[start + 2], lines[end - 1]], [LABEL, "", ""]);
      return lines.slice(start + 3, end - 1).map((line) => {
        assert.ok(line.endsWith(NOT_COMPARED), line);
        return line.slice(0, -NOT_COMPARED.length);
      });
    },
    entryFor(attempt) {
      fs.rmSync(evidenceDir, { recursive: true, force: true });
      build.attempt(attempt);
      build.write();
      const entries = build.entries();
      assert.equal(entries.length, 1);
      return entries[0];
    },
    assertRefused(message, args) {
      const reportBytes = () => (fs.existsSync(reportFile) ? fs.readFileSync(reportFile) : null);
      const before = { report: reportBytes(), names: fileNames(stateRoot) };
      const done = build.runScript(args);
      assert.equal(done.exit, 2, done.output);
      assert.match(done.output, message);
      assert.deepEqual({ report: reportBytes(), names: fileNames(stateRoot) }, before);
    },
  };
  build.saveRun();
  return build;
}

const onlySpecsDiffer = (finalHead) => `; nothing outside .claude/specs/ differs from the build (${short(finalHead)})`;
const noRepoMatches = "- KI-2: not checked: no repo of the build matches other";
const notInRepo = (sha) => `- KI-2: not checked: the build's commit ${short(sha)} is not in this repo`;
const anotherCommit = (head) => `- KI-2: not checked: passed on another commit (${short(head)})`;
const checkedAt = (head) => `- KI-2: checked in the model only: AtMostOneCharge; bounds UseKey = TRUE, MaxAttempts = 2; at ${short(head)}`;

test("P-14.1 a pass by a pinned checker at the build's final head is listed as checked", () => {
  const build = makeBuild();
  assert.equal(build.entryFor(), checkedAt(build.run.final_head));
});

test("P-14.1 a pass one commit later that changes only .claude/specs/x.md is listed as checked", () => {
  const build = makeBuild();
  const head = build.commit({ ".claude/specs/x.md": "later\n" });
  assert.equal(build.entryFor({ head }), checkedAt(head) + onlySpecsDiffer(build.run.final_head));
});

test("P-14.1 a pass recorded by guard-record.mjs against the build's tracker file is listed as checked", () => {
  const build = makeBuild();
  const model = path.join(build.specsDir, "demo.guards", "KI-2");
  fs.cpSync(TLC_FIXTURE, model, { recursive: true });
  const configFor = (useKey) => `SPECIFICATION Spec\nCONSTANTS\n  UseKey = ${useKey}\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge\n`;
  fs.writeFileSync(path.join(model, "Normal.cfg"), configFor("TRUE"));
  fs.writeFileSync(path.join(model, "Broken.cfg"), configFor("FALSE"));
  fs.writeFileSync(path.join(build.specsDir, "demo.known-issues.md"), "| ID | Issue | Status |\n|---|---|---|\n| KI-2 | Sample | open |\n");
  fs.appendFileSync(path.join(build.repo.dir, ".git", "info", "exclude"), ".spec-ralph/\n");

  const bin = path.join(env.root, "stub-bin");
  fs.mkdirSync(bin);
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
  stub("sha256sum", `echo "${PINNED_JAR_SHA256}  $1"\n`);
  stub("java", `if [ "$1" = "-version" ]; then echo 'openjdk version "21.0.1" 2023-10-17' >&2; exit 0; fi
violated() {
  echo "Error: Invariant $1 is violated."
  echo "Error: The behavior up to this point is:"
  echo "State 1: <Initial predicate>"
  echo "/\\\\ charges = 0"
  echo ""
  echo "3 states generated, 2 distinct states found, 1 states left on queue."
  echo "Finished in 00s at (2026-12-25 00:00:00)"
  exit 12
}
case " $* " in
  *" Witness.cfg "*) violated NotWitness ;;
  *" Broken.cfg "*) violated AtMostOneCharge ;;
esac
echo "Model checking completed. No error has been found."
echo "3 states generated, 2 distinct states found, 0 states left on queue."
echo "Finished in 00s at (2026-12-25 00:00:00)"
`);
  const jar = path.join(bin, "tla2tools.jar");
  fs.writeFileSync(jar, "stub\n");
  const recorderEnv = cleanChildEnv({ PATH: `${bin}:${process.env.PATH}`, TLA2TOOLS_JAR: jar });
  delete recorderEnv.TLC_CMD;
  delete recorderEnv.TLC_FORCE_CONTAINER;
  const recorded = spawnSync(process.execPath, [GUARD_RECORD, build.specsDir, "demo", "KI-2", model, build.trackerFile], { encoding: "utf8", env: recorderEnv });
  assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);

  build.write();
  assert.deepEqual(build.entries(), [checkedAt(build.run.final_head)]);
});

test("P-14.1 a workspace pass is checked only when every repo of the build is at its own final head", () => {
  const build = makeBuild({ workspace: ["api", "web"] });
  const { api, web } = build.run.final_heads;
  assert.notEqual(api, web);
  const at = (heads) => ({ repos: Object.entries(heads).map(([alias, head]) => ({ alias, path: build.members[alias]?.dir ?? "/none", head })) });
  assert.equal(build.entryFor(at({ web, api })), checkedAt(api));

  const webLater = build.commit({ "src/a.mjs": "export const a = 3;\n" }, build.members.web);
  assert.equal(build.entryFor(at({ api, web: webLater })), anotherCommit(webLater));
  assert.equal(build.entryFor(at({ api: web, web: api })), anotherCommit(web));
  assert.equal(build.entryFor(at({ api })), "- KI-2: not checked: passed on another commit (unknown)");
  assert.equal(build.entryFor(at({ api, web, other: api })), noRepoMatches);
  assert.equal(build.entryFor({ repos: [] }), "- KI-2: not checked: passed on another commit (unknown)");
});

test("P-14.2 a failed, a blocked and a stale latest attempt read not checked with their word", () => {
  const build = makeBuild();
  assert.equal(build.entryFor({ outcome: "failed", reason: "P-2.1: VIOLATED" }), "- KI-2: not checked: failed");
  assert.equal(build.entryFor({ outcome: "blocked", reason: "no Java runtime" }), "- KI-2: not checked: blocked (no Java runtime)");
  assert.equal(build.entryFor({ outcome: "stale", reason: "covered code changed: src/a.mjs" }), "- KI-2: not checked: stale (covered code changed: src/a.mjs)");
});

test("P-14.2 a pass from a custom or an unpinned checker is not checked", () => {
  const build = makeBuild();
  for (const checker of [CUSTOM, { ...PINNED, mode: "custom" }, { ...PINNED, pinned: false }]) {
    assert.equal(build.entryFor({ checker }), "- KI-2: not checked: blocked (unpinned checker)");
  }
});

test("P-14.2 a pass without the mark of this release's recordings is not checked", () => {
  const build = makeBuild();
  const recordedBefore = "- KI-2: not checked: recorded before this release; record it again";
  for (const mark of [undefined, false, "true"]) {
    const attempt = { bounds_without_comments: mark };
    assert.equal(build.entryFor(attempt), recordedBefore);
    assert.equal(build.entryFor({ ...attempt, head: UNKNOWN_COMMIT }), recordedBefore);
    assert.equal(build.entryFor({ ...attempt, checker: CUSTOM }), "- KI-2: not checked: blocked (unpinned checker)");
    assert.equal(build.entryFor({ ...attempt, bounds: [] }), "- KI-2: not checked: the attempt cannot be read");
  }
});

test("P-14.2 a pass on a later commit that changes or only moves a source file is a pass on another commit", () => {
  const build = makeBuild();
  const { repo } = build;
  const changed = build.commit({ "src/a.mjs": "export const a = 2;\n", ".claude/specs/x.md": "x\n" });
  assert.equal(build.entryFor({ head: changed }), anotherCommit(changed));

  repo.git("checkout", "-q", build.run.final_head);
  fs.mkdirSync(path.join(repo.dir, ".claude", "specs"), { recursive: true });
  repo.git("config", "diff.renames", "true");
  repo.git("mv", "src/a.mjs", ".claude/specs/a.mjs");
  repo.git("commit", "-qm", "move the source into the specs");
  const moved = repo.head();
  assert.equal(repo.git("diff", "--name-only", build.run.final_head, moved), ".claude/specs/a.mjs");
  assert.equal(build.entryFor({ head: moved }), anotherCommit(moved));
});

test("P-14.2 a pass on a later commit that moves an ignored submodule is a pass on another commit", () => {
  const build = makeBuild();
  const { git, head } = build.repo;
  const pointSubmoduleAt = (sha) => {
    git("update-index", "--add", "--cacheinfo", `160000,${sha},vendor/lib`);
    git("commit", "-qm", "point the submodule");
    return head();
  };
  build.commit({ ".gitmodules": '[submodule "lib"]\n\tpath = vendor/lib\n\turl = ./lib\n\tignore = all\n' });
  build.run.final_head = pointSubmoduleAt("a".repeat(40));
  build.saveRun();
  const moved = pointSubmoduleAt("b".repeat(40));
  assert.equal(git("diff", "--name-only", build.run.final_head, moved), "");
  assert.equal(build.entryFor({ head: moved }), anotherCommit(moved));
});

test("P-14.2 a pass on the parent or on a sibling of the final head counts when only specs differ", () => {
  const build = makeBuild();
  const parent = build.repo.head();
  const finalHead = build.commit({ ".claude/specs/x.md": "final\n" });
  build.run.final_head = finalHead;
  build.saveRun();
  build.repo.git("checkout", "-q", parent);
  const sibling = build.commit({ ".claude/specs/y.md": "sibling\n" });
  assert.equal(build.entryFor({ head: parent }), checkedAt(parent) + onlySpecsDiffer(finalHead));
  assert.equal(build.entryFor({ head: sibling }), checkedAt(sibling) + onlySpecsDiffer(finalHead));
  assert.equal(build.entryFor({ head: finalHead }), checkedAt(finalHead));
});

test("P-14.2 a caller's GIT_DIR of another repository does not decide which commits are the build's", () => {
  const build = makeBuild();
  const finalHead = build.run.final_head;
  const changed = build.commit({ "src/a.mjs": "export const a = 2;\n" });
  const other = initGitRepo(path.join(env.root, "caller-repo"), { "src/other.mjs": "export const other = 1;\n" });
  assert.throws(() => other.git("cat-file", "-e", finalHead));
  build.callerEnv = { GIT_DIR: path.join(other.dir, ".git") };
  assert.equal(build.entryFor({ head: finalHead }), checkedAt(finalHead));
  assert.equal(build.entryFor({ head: changed }), anotherCommit(changed));
});

test("P-14.2 a commit git does not know and any git error count as another commit", () => {
  const build = makeBuild();
  const head = build.run.final_head;
  const setFinalHead = (sha) => {
    build.run.final_head = sha;
    build.saveRun();
  };
  assert.equal(build.entryFor({ head: UNKNOWN_COMMIT }), anotherCommit(UNKNOWN_COMMIT));
  assert.equal(build.entryFor({ head: "HEAD" }), "- KI-2: not checked: passed on another commit (unknown)");
  setFinalHead(UNKNOWN_COMMIT);
  assert.equal(build.entryFor({ head: UNKNOWN_COMMIT }), notInRepo(UNKNOWN_COMMIT));
  setFinalHead(null);
  assert.equal(build.entryFor({ head }), anotherCommit(head));
  setFinalHead(head);
  assert.equal(build.entryFor({ head }), checkedAt(head));
  fs.rmSync(path.join(build.repo.dir, ".git"), { recursive: true });
  assert.equal(build.entryFor({ head }), notInRepo(head));
});

test("P-14.2 an attempt whose result.json is not JSON, is missing or belongs to another spec cannot be read", () => {
  const build = makeBuild();
  const unreadable = "- KI-2: not checked: the attempt cannot be read";
  for (const attempt of [{ raw: "{ not json" }, { raw: "null" }, { outcome: "approved" }, { slug: "other" }, { entry: "KI-3" }]) {
    assert.equal(build.entryFor(attempt), unreadable);
  }
  build.entryFor();
  fs.rmSync(path.join(build.evidenceDir, "KI-2", FIRST_ATTEMPT, "result.json"));
  build.write();
  assert.deepEqual(build.entries(), [unreadable]);
});

test("P-14.2 an older pass behind a latest failure does not appear, and entries are listed in number order", () => {
  const build = makeBuild();
  build.attempt({ name: "20261225T100000Z-999" });
  build.attempt({ name: "20261225T100000Z-1000", outcome: "failed" });
  build.attempt({ id: "KI-10" });
  build.attempt({ id: "KI-1", outcome: "blocked", reason: "no Java runtime" });
  build.write();
  assert.deepEqual(build.entries(), [
    "- KI-1: not checked: blocked (no Java runtime)",
    "- KI-2: not checked: failed",
    checkedAt(build.run.final_head).replace("KI-2", "KI-10"),
  ]);
});

test("P-14.3 a second run leaves the file as it is", () => {
  const build = makeBuild();
  build.attempt();
  build.write();
  const state = () => {
    const { ino, mtimeMs } = fs.statSync(build.reportFile);
    return { ino, mtimeMs, bytes: fs.readFileSync(build.reportFile), names: fileNames(build.stateRoot) };
  };
  const first = state();
  assert.deepEqual(first.names, ["report.md", "tracker.json"]);
  build.write();
  assert.deepEqual(state(), first);
});

test("P-14.3 everything outside the section is byte for byte the same", () => {
  const build = makeBuild();
  build.attempt();
  const [head, tail] = reportText().split(`${TITLE}\n`);
  const invalidUtf8 = Buffer.from([0xff, 0xfe, 0x0d, 0x0a, 0x0a]);
  const before = Buffer.concat([Buffer.from(head), invalidUtf8, Buffer.from(`${TITLE}\n`)]);
  const following = Buffer.concat([Buffer.from(tail.slice(tail.indexOf("### "))), invalidUtf8, Buffer.from("  no newline at the end")]);
  fs.writeFileSync(build.reportFile, Buffer.concat([before, Buffer.from("\nnone\n\n"), following]));
  build.write();
  const section = Buffer.from(`${LABEL}\n\n${checkedAt(build.run.final_head)}${NOT_COMPARED}\n\n`);
  assert.deepEqual(fs.readFileSync(build.reportFile), Buffer.concat([before, section, following]));
});

test("P-14.3 a report without the title, with two or with it outside Evidence by class is refused", () => {
  const build = makeBuild();
  build.attempt();
  const whole = reportText();
  const without = whole.replace(`${TITLE}\n`, "");
  const missing = /has no "Checked within bounded models" section inside "Evidence by class"/;
  const reports = [
    [without, missing],
    [`${without}\n${TITLE}\n\nnone\n`, missing],
    [without.replace("## Waves\n", `${TITLE}\n\n## Waves\n`), missing],
    [whole.replace(`${TITLE}\n`, `${TITLE}\n\n${TITLE}\n`), /has 2 "Checked within bounded models" sections/],
  ];
  for (const [text, message] of reports) {
    fs.writeFileSync(build.reportFile, text);
    build.assertRefused(message);
  }
});

test("P-14.3 a report whose title or run line names another build is refused with the run it found", () => {
  const build = makeBuild();
  build.attempt();
  for (const found of [{ slug: "later", runId: LATER_RUN_ID }, { slug: "demo", runId: LATER_RUN_ID }, { slug: "later", runId: RUN_ID }]) {
    fs.writeFileSync(build.reportFile, reportText(found));
    build.assertRefused(new RegExp(`is the report of run ${found.runId} of ${found.slug}, not of run ${RUN_ID} of demo`));
  }
  fs.rmSync(build.reportFile);
  build.assertRefused(/cannot read the report/);
});

test("P-14.3 a build that did not close complete is refused, and the last run of the slug decides", () => {
  const build = makeBuild();
  build.attempt();
  const { run, specsDir, trackerFile } = build;
  const trackers = [
    [{ ...run, status: "open", outcome: null }, /the build of demo is open, not closed complete/],
    [{ ...run, outcome: "wave_cap" }, /closed with outcome wave_cap/],
    [{ runs: [run, { ...run, run_id: LATER_RUN_ID, outcome: "aborted" }] }, /closed with outcome aborted/],
    [{ ...run, slug: "other" }, /has no build of demo/],
  ];
  for (const [doc, message] of trackers) {
    build.saveRun(doc);
    build.assertRefused(message);
  }
  fs.writeFileSync(trackerFile, "{");
  build.assertRefused(/is not JSON/);
  build.assertRefused(/cannot read the tracker file/, [specsDir, "demo", `${trackerFile}.none`]);
  build.assertRefused(/usage: guard-report\.mjs/, [specsDir, "demo"]);
  build.assertRefused(/not a slug/, [specsDir, "../demo", trackerFile]);
});

test("P-14.3 text of an attempt with line breaks and ## Proof in it adds no heading", () => {
  const build = makeBuild();
  const headings = () => build.report().split(/[\r\n\u2028\u2029\u0085]/).filter((line) => /^\s*#/.test(line));
  const before = headings();
  const checked = build.entryFor({
    property: { rules: [{ name: "Rule\n## Proof\r\n### Not established" }] },
    bounds: ["CONSTANTS Max = 2\n## Proof", "Keys = {a,", "b}"],
  });
  assert.equal(checked, `- KI-2: checked in the model only: Rule ## Proof ### Not established; bounds Max = 2 ## Proof, Keys = {a, b}; at ${short(build.run.final_head)}`);
  assert.deepEqual(headings(), before);
  assert.equal(build.entryFor({ outcome: "blocked", reason: "why\n\n## Proof\u2028### X" }), "- KI-2: not checked: blocked (why ## Proof ### X)");
  assert.deepEqual(headings(), before);
});

test("P-14.3 a spec with no recorded attempt keeps the section written at the close", () => {
  const build = makeBuild();
  const before = build.report();
  build.write();
  assert.equal(build.report(), before);
});

test("P-14.1 a checked line shows the text inside a quoted constant as recorded", () => {
  const build = makeBuild();
  const at = `at ${short(build.run.final_head)}`;
  assert.equal(
    build.entryFor({ bounds: ["CONSTANTS", 'Name  =   "A  B"', "MaxAttempts =  2"] }),
    `- KI-2: checked in the model only: AtMostOneCharge; bounds Name = "A  B", MaxAttempts = 2; ${at}`,
  );
  assert.equal(
    build.entryFor({ bounds: ['CONSTANTS Names  = {"a \\"  b",', '"\t c  "}', "Max  = 2"] }),
    `- KI-2: checked in the model only: AtMostOneCharge; bounds Names = {"a \\"  b", "\t c  "}, Max = 2; ${at}`,
  );
});

test("P-14.3 a line break inside a quoted constant is not shown as another value and adds no heading", () => {
  const build = makeBuild();
  for (const lineBreak of ["\n", "\r", "\u2028"]) {
    assert.equal(build.entryFor({ bounds: ["CONSTANTS", `Name = "A${lineBreak}## Proof"`] }), "- KI-2: not checked: the attempt cannot be read");
  }
});

test("P-14.1 a pass by the pinned checker in a container is listed as checked", () => {
  const build = makeBuild();
  assert.equal(build.entryFor({ checker: { ...PINNED, mode: "container" } }), checkedAt(build.run.final_head));
});

test("P-14.2 a pass with a missing or damaged field cannot be read, and the other entries are still written", () => {
  const build = makeBuild();
  const head = build.run.final_head;
  const unprintable = { toString: null };
  const damaged = [
    { checker: null },
    { checker: { pinned: true } },
    { checker: { ...PINNED, mode: "remote" } },
    { checker: { ...PINNED, mode: unprintable } },
    { checker: { ...PINNED, pinned: "yes" } },
    { property: null },
    { property: { rules: [] } },
    { property: { rules: [{ name: "AtMostOneCharge" }, {}] } },
    { property: { rules: [{ name: unprintable }] } },
    { bounds: null },
    { bounds: [] },
    { bounds: "MaxAttempts = 2" },
    { bounds: ["CONSTANTS", unprintable] },
    { bounds: ["CONSTANTS", 2] },
    { bounds: ["CONSTANTS", " "] },
    { repos: null },
    { repos: [null] },
    { repos: [{ alias: null, path: build.repo.dir }] },
    { repos: [{ alias: null, path: build.repo.dir, head: unprintable }] },
    { repos: [{ alias: unprintable, path: build.repo.dir, head }] },
  ];
  build.attempt({ id: "KI-3" });
  for (const fields of damaged) {
    build.attempt(fields);
    build.write();
    assert.deepEqual(build.entries(), [
      "- KI-2: not checked: the attempt cannot be read",
      checkedAt(head).replace("KI-2", "KI-3"),
    ], JSON.stringify(fields));
  }
});

test("P-14.2 a pass on another commit names the sha of the repo that failed, or unknown", () => {
  const build = makeBuild({ workspace: ["api", "web"] });
  const { api, web } = build.run.final_heads;
  const entryWith = (repos) => build.entryFor({ repos: repos.map(([alias, head]) => ({ alias, path: "/none", head })) });
  const unknown = "- KI-2: not checked: passed on another commit (unknown)";
  assert.equal(entryWith([["api", api], ["web", "HEAD"]]), unknown);
  assert.equal(entryWith([["api", api], ["web", short(web)]]), unknown);
  assert.equal(entryWith([["web", web]]), unknown);
  assert.equal(entryWith([["api", api], ["web", UNKNOWN_COMMIT]]), anotherCommit(UNKNOWN_COMMIT));
  assert.equal(entryWith([["api", api], ["web", web], ["other", UNKNOWN_COMMIT]]), noRepoMatches);
  assert.equal(entryWith([["api", api], ["web", web], ["other", "HEAD"]]), noRepoMatches);
});

test("P-14.3 a heading inside a fenced code block neither counts as a section nor ends one", () => {
  const build = makeBuild();
  build.attempt();
  const [head, tail] = reportText().split(`${TITLE}\n`);
  const following = tail.slice(tail.indexOf("### "));
  const section = `${TITLE}\n${LABEL}\n\n${checkedAt(build.run.final_head)}${NOT_COMPARED}\n\n`;
  const fences = [
    ["```md", "```"],
    ["~~~", "~~~~  "],
    ["````", "````", "```\n"],
    ["~~~", "~~~", "```\n"],
  ];
  for (const [open, close, inner = ""] of fences) {
    const example = `${open}\n${inner}${TITLE}\n\n## Proof\n${close}\n\n`;
    fs.writeFileSync(build.reportFile, `${head}${example}${TITLE}\n\n${example}none\n\n${following}${example}`);
    build.write();
    assert.equal(build.report(), `${head}${example}${section}${following}${example}`);
  }
});

test("P-14.3 a fence that is never closed hides no heading, so nothing after the section is removed", () => {
  const build = makeBuild();
  build.attempt();
  const [head, tail] = reportText().split(`${TITLE}\n`);
  const following = tail.slice(tail.indexOf("### "));
  fs.writeFileSync(build.reportFile, `${head}${TITLE}\n\n\`\`\`\nnone\n\n${following}`);
  build.write();
  assert.equal(build.report(), `${head}${TITLE}\n${LABEL}\n\n${checkedAt(build.run.final_head)}${NOT_COMPARED}\n\n${following}`);
});
