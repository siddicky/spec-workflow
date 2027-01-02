import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT } from "./helpers/env.mjs";
import { evidenceByClass } from "../server/evidence-report.mjs";
import { driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";
import { walkModel } from "../../skills/spec-guard/scripts/guard-record.mjs";
import { addResult, conformanceFolder, digestsOf, modelDigest } from "../../skills/spec-guard/scripts/replay-results.mjs";

let env;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => env.cleanup());
env = setupTestEnv("rt-guard-report-binding-");

const GUARD_REPORT = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-report.mjs");
const RUN_ID = "i-00000001-aaaa-4bbb-8ccc-000000000001";
const LATER_RUN_ID = "i-00000002-aaaa-4bbb-8ccc-000000000002";
const PINNED = { mode: "local", jar_sha256: "9".repeat(64), pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" };
const PRICE = "export function price(net) {\n  return net * 2;\n}\n";
const PRICE_RANGE = { path: "src/price.mjs", symbol: "price", definition: "^export function price\\(", lines: [1, 3] };
const FILES = {"src/price.mjs": PRICE, "src/other.mjs": "export const other = 1;\n" };
const NOT_COMPARED = "; the model was not compared with the code at this commit; mutation: not run";
const AGREES = "; the model agrees with the code (7 runs); mutation: not run";

const short = (sha) => sha.slice(0, 12);
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const passLine = (verdict, sha, id = "KI-1") => `- ${id}: ${verdict}: AtMostOneCharge; bounds MaxAttempts = 2; at ${short(sha)}`;
const checked = (sha, id) => passLine("checked", sha, id);
const modelOnly = (sha, id) => passLine("checked in the model only", sha, id);
const sameCovered = (finalHead) => `; the covered code is the same as in the build (${short(finalHead)})`;
const nothingDiffers = (finalHead) => `; nothing outside .claude/specs/ differs from the build (${short(finalHead)})`;
const notChecked = (why, id = "KI-1") => `- ${id}: not checked: ${why}`;

function reportText(runId = RUN_ID) {
  return Buffer.concat([
    Buffer.from(`# spec-ralph report: demo\n\n- run: ${runId}\n\n`),
    Buffer.from([0xff, 0x0a, 0x0a]),
    Buffer.from(`${evidenceByClass().lines.join("\n")}\n`),
  ]);
}

function entryLines(file) {
  const [, section] = fs.readFileSync(file, "utf8").split("### Checked within bounded models\n");
  return section.split("\n### ")[0].split("\n").filter((line) => line.startsWith("- "));
}

function commitIn(repo, files, message = "change") {
  for (const [file, text] of Object.entries(files)) {
    write(path.join(repo.dir, file), text);
    repo.git("add", "-f", "--", file);
  }
  repo.git("commit", "-qm", message);
  return repo.head();
}

function commitThenDiscard(repo, files) {
  repo.git("checkout", "-qb", "short-lived");
  const removed = commitIn(repo, files);
  repo.git("checkout", "-q", "main");
  repo.git("branch", "-qD", "short-lived");
  repo.git("reflog", "expire", "--expire=now", "--all");
  repo.git("gc", "-q", "--prune=now");
  assert.throws(() => repo.git("cat-file", "-e", removed));
  return removed;
}

function squashMerge(repo) {
  const branch = repo.git("branch", "--show-current");
  repo.git("checkout", "-q", "main");
  repo.git("merge", "--squash", "-q", branch);
  repo.git("commit", "-qm", "squashed");
  return repo.head();
}

let builds = 0;
function makeBuild({ workspace = null } = {}) {
  const root = path.join(env.root, `build-${++builds}`);
  const members = Object.fromEntries((workspace ?? ["repo"]).map((alias) => [alias, initGitRepo(path.join(root, alias), FILES)]));
  const [repo] = Object.values(members);
  const stateRoot = workspace ? path.join(root, ".spec-ralph", "runs", "00000001") : path.join(repo.dir, ".spec-ralph");
  const specsDir = path.join(root, "specs");
  const stateDir = path.join(root, "state");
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
    root, repo, members, specsDir, stateRoot, stateDir, run,
    trackerFile: path.join(stateRoot, "tracker.json"),
    reportFile: path.join(stateRoot, "report.md"),
    copyFile: path.join(stateDir, "records", RUN_ID, "report.md"),
    childEnv: { HOME: path.join(root, "home"), XDG_STATE_HOME: path.join(root, "xdg"), REVIEW_TRACKER_STATE_DIR: stateDir },
    nodeArgs: [],
    modelDir: (id = "KI-1") => path.join(specsDir, "demo.guards", id),
    saveRun: () => write(build.trackerFile, JSON.stringify(run)),
    closeAt(finalHead) {
      run.final_head = finalHead;
      build.saveRun();
    },
    guard({ id = "KI-1", covered = true, outcome = "pass", head = repo.head(), repos, alias = "repo", synced = head, ranges = [PRICE_RANGE] } = {}) {
      const modelDir = build.modelDir(id);
      write(path.join(modelDir, "Rules.tla"), "---- MODULE Rules ----\n====\n");
      let coverage = null;
      if (covered) {
        const registry = {
          schema_version: 1,
          repos: { [alias]: { synced } },
          items: ranges.map((range) => ({ repo: alias, ...range })),
          writers: [{ repo: alias, pattern: "net\\s*\\*" }],
        };
        write(path.join(modelDir, "Coverage.json"), JSON.stringify(registry));
        const { state } = driftReport(registry, { [alias]: repo.dir }, { head: { [alias]: head } });
        coverage = { repos: state.repos, items: state.items, report: [], new_writers: [] };
      }
      const model = walkModel(modelDir).entries;
      write(path.join(specsDir, "demo.guards.evidence", id, "20261225T100000Z-001", "result.json"), JSON.stringify({
        schema_version: 1, entry: id, slug: "demo", outcome, reason: "",
        repos: repos ?? [{ alias: alias === "repo" ? null : alias, path: repo.dir, head }],
        model, model_digest: modelDigest(model), coverage,
        checker: PINNED,
        property: { rules: [{ name: "AtMostOneCharge" }] },
        bounds: ["CONSTANTS", "MaxAttempts = 2"],
        bounds_without_comments: true,
      }));
    },
    replay({ id = "KI-1", commit = repo.head() } = {}) {
      const folder = conformanceFolder(specsDir, "demo", id);
      for (const name of ["driver.mjs", "replay.json", "edit.json"]) write(path.join(folder, name), `${name}\n`);
      const modelDir = build.modelDir(id);
      const digests = digestsOf({ model: modelDigest(walkModel(modelDir).entries), modelDir, folder, repo: repo.dir, commit });
      addResult(folder, { verdict: "agrees", reason: null, commit, repo: repo.dir, facts: { runs: 7, first_rejected: null }, digests });
    },
    runScript(trackerFile = build.trackerFile) {
      const done = spawnSync(process.execPath, [...build.nodeArgs, GUARD_REPORT, specsDir, "demo", trackerFile], { encoding: "utf8", env: cleanChildEnv(build.childEnv) });
      return { exit: done.status, stdout: done.stdout, stderr: done.stderr, output: done.stdout + done.stderr };
    },
    write(trackerFile) {
      const done = build.runScript(trackerFile);
      assert.equal(done.exit, 0, done.output);
      return done;
    },
    lines(trackerFile) {
      build.write(trackerFile);
      return entryLines(build.reportFile);
    },
    reports() {
      return Object.fromEntries(fs.readdirSync(root, { recursive: true }).map(String)
        .filter((name) => path.basename(name) === "report.md" && fs.statSync(path.join(root, name)).isFile())
        .sort().map((name) => [name, fs.readFileSync(path.join(root, name))]));
    },
    assertRefused(message, trackerFile) {
      const before = build.reports();
      const done = build.runScript(trackerFile);
      assert.equal(done.exit, 2, done.output);
      assert.match(done.stderr, message);
      assert.deepEqual(build.reports(), before);
    },
  };
  write(build.reportFile, reportText());
  build.saveRun();
  return build;
}

test("P-2.3 a compared pass, a pass that was not compared and a failure are listed and counted apart", () => {
  const build = makeBuild();
  const head = build.repo.head();
  build.guard({ id: "KI-1" });
  build.replay({ id: "KI-1" });
  build.guard({ id: "KI-2" });
  build.guard({ id: "KI-3", outcome: "failed" });
  const { stdout } = build.write();
  assert.deepEqual(entryLines(build.reportFile), [
    `${checked(head, "KI-1")}${AGREES}`,
    `${modelOnly(head, "KI-2")}${NOT_COMPARED}`,
    `${notChecked("failed", "KI-3")}${NOT_COMPARED}`,
  ]);
  assert.match(stdout, /\(1 checked, 1 checked in the model only, 1 not checked\)/);
});

test("P-4.1 a pass recorded after a squash merge and an uncovered change counts for the build on the branch", () => {
  const build = makeBuild();
  const { repo } = build;
  repo.git("checkout", "-qb", "feature");
  const branchHead = commitIn(repo, { "src/price.mjs": PRICE.replace("* 2", "* 3") });
  build.closeAt(branchHead);
  squashMerge(repo);
  const later = commitIn(repo, { "src/other.mjs": "export const other = 2;\n" });
  build.guard({ head: later });
  build.replay({ commit: later });
  assert.deepEqual(build.lines(), [`${checked(later)}${sameCovered(branchHead)}${AGREES}`]);
});

test("P-4.2 a recording that names the one repo of a build without an alias counts, and two recorded repos for one do not", () => {
  const build = makeBuild();
  const head = build.repo.head();
  for (const covered of [false, true]) {
    build.guard({ covered, alias: "app", repos: [{ alias: "app", path: path.join(build.root, "gone-checkout"), head }] });
    assert.deepEqual(build.lines(), [`${modelOnly(head)}${NOT_COMPARED}`], `covered: ${covered}`);
  }
  const other = initGitRepo(path.join(build.root, "web"), FILES);
  build.guard({
    alias: "app",
    repos: [{ alias: "app", path: build.repo.dir, head }, { alias: "web", path: other.dir, head: other.head() }],
  });
  assert.deepEqual(build.lines(), [`${notChecked("no repo of the build matches web")}${NOT_COMPARED}`]);
});

test("P-4.2 repos under other aliases belong together by their real path", () => {
  const build = makeBuild({ workspace: ["api", "web"] });
  const repos = Object.entries(build.members).map(([alias, member]) => {
    const link = path.join(build.root, `link-${alias}`);
    fs.symlinkSync(member.dir, link);
    return { alias: `other-${alias}`, path: link, head: member.head() };
  });
  build.guard({ covered: false, repos: [...repos].reverse() });
  assert.deepEqual(build.lines(), [`${modelOnly(build.members.api.head())}${NOT_COMPARED}`]);
  const elsewhere = initGitRepo(path.join(build.root, "elsewhere"), FILES);
  build.guard({ covered: false, repos: [{ alias: "stray", path: elsewhere.dir, head: elsewhere.head() }] });
  assert.deepEqual(build.lines(), [`${notChecked("no repo of the build matches stray")}${NOT_COMPARED}`]);
});

test("P-4.2 the same alias decides before the path, and each repo pairs with at most one other", () => {
  const workspace = makeBuild({ workspace: ["api", "web"] });
  const { api, web } = workspace.members;
  const gonePath = (name) => path.join(workspace.root, "gone", name);
  workspace.guard({
    covered: false,
    repos: Object.entries(workspace.members).map(([alias, member]) => ({ alias, path: gonePath(alias), head: member.head() })),
  });
  assert.deepEqual(workspace.lines(), [`${modelOnly(api.head())}${NOT_COMPARED}`]);

  workspace.run.final_heads.web = commitIn(web, { "src/price.mjs": PRICE.replace("* 2", "* 3") });
  workspace.saveRun();
  workspace.guard({ alias: "api", repos: [{ alias: "api", path: web.dir, head: api.head() }] });
  assert.deepEqual(workspace.lines(), [`${modelOnly(api.head())}${NOT_COMPARED}`]);

  fs.rmSync(api.dir, { recursive: true });
  workspace.guard({ id: "KI-2", covered: false, head: web.head(), repos: [{ alias: "old-api", path: gonePath("api"), head: web.head() }] });
  assert.equal(workspace.lines()[1], `${notChecked("no repo of the build matches old-api", "KI-2")}${NOT_COMPARED}`);

  const solo = makeBuild();
  const head = solo.repo.head();
  for (const [dir, stray] of [[solo.repo.dir, "web"], [gonePath("solo"), "app"]]) {
    solo.guard({ covered: false, repos: ["app", "web"].map((alias) => ({ alias, path: dir, head })) });
    assert.deepEqual(solo.lines(), [`${notChecked(`no repo of the build matches ${stray}`)}${NOT_COMPARED}`]);
  }
  solo.guard({ alias: "app", repos: [{ alias: null, path: solo.repo.dir, head }] });
  assert.deepEqual(solo.lines(), [`${notChecked("no repo of the build matches app")}${NOT_COMPARED}`]);
});

test("P-4.3 a covered function that differs in the build's commit or a new writer there is not checked", () => {
  const build = makeBuild();
  const { repo } = build;
  const recordedAt = repo.head();
  build.guard({ head: recordedAt });
  const differs = (files, what) => {
    repo.git("checkout", "-q", recordedAt);
    build.closeAt(commitIn(repo, files));
    assert.deepEqual(build.lines(), [`${notChecked(`the covered code is not the build's: ${what}`)}${NOT_COMPARED}`]);
  };
  differs({ "src/price.mjs": PRICE.replace("* 2", "* 3") }, "price in src/price.mjs");
  differs({ "src/other.mjs": "export const other = (net) => net * 4;\n" }, "new writer in src/other.mjs:1");
  differs({ "src/price.mjs": "export const rate = 2;\n" }, "price in src/price.mjs");

  build.closeAt(recordedAt);
  const resultFile = path.join(build.specsDir, "demo.guards.evidence", "KI-1", "20261225T100000Z-001", "result.json");
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  result.coverage.items.push({ ...result.coverage.items[0], symbol: "total" });
  write(resultFile, JSON.stringify(result));
  assert.deepEqual(build.lines(), [`${notChecked("the covered code is not the build's: total in src/price.mjs")}${NOT_COMPARED}`]);
});

test("P-4.3 of two covered functions only the one that is missing in the build's commit is named, in either order", () => {
  const build = makeBuild();
  const { repo } = build;
  const fee = { path: "src/fee.mjs", symbol: "fee", definition: "^export function fee\\(", lines: [1, 3] };
  const recordedAt = commitIn(repo, { "src/fee.mjs": "export function fee() {\n  return 7;\n}\n" });
  build.closeAt(commitIn(repo, { "src/fee.mjs": "export const rate = 2;\n" }));
  for (const ranges of [[fee, PRICE_RANGE], [PRICE_RANGE, fee]]) {
    build.guard({ head: recordedAt, ranges });
    assert.deepEqual(
      build.lines(),
      [`${notChecked("the covered code is not the build's: fee in src/fee.mjs")}${NOT_COMPARED}`],
      `${ranges[0].symbol} first`,
    );
  }
});

test("P-4.3 covered code that cannot be compared is not checked, and the other entries are written", () => {
  const build = makeBuild();
  const { repo } = build;
  const synced = commitThenDiscard(repo, { "src/other.mjs": "export const other = 2;\n" });
  build.guard({ id: "KI-2" });
  build.guard({ id: "KI-1" });
  const registry = path.join(build.modelDir(), "Coverage.json");
  write(registry, fs.readFileSync(registry, "utf8").replace(repo.head(), synced));
  const resultFile = path.join(build.specsDir, "demo.guards.evidence", "KI-1", "20261225T100000Z-001", "result.json");
  const model = walkModel(build.modelDir()).entries;
  write(resultFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(resultFile, "utf8")), model, model_digest: modelDigest(model) }));
  const [damaged, healthy] = build.lines();
  assert.match(damaged, /^- KI-1: not checked: the covered code cannot be compared with the build's \(Coverage\.json repos\.repo\.synced /);
  assert.equal(healthy, `${modelOnly(repo.head(), "KI-2")}${NOT_COMPARED}`);
});

test("P-4.3 a covered function that only moved in the build's commit still counts", () => {
  const build = makeBuild();
  const { repo } = build;
  const recordedAt = repo.head();
  build.guard({ head: recordedAt });
  const movedDown = commitIn(repo, { "src/price.mjs": `export const rate = 2;\n\n${PRICE}` });
  build.closeAt(movedDown);
  assert.deepEqual(build.lines(), [`${modelOnly(recordedAt)}${sameCovered(movedDown)}${NOT_COMPARED}`]);
  repo.git("mv", "src/price.mjs", "src/cost.mjs");
  repo.git("commit", "-qm", "rename");
  build.closeAt(repo.head());
  assert.deepEqual(build.lines(), [`${modelOnly(recordedAt)}${sameCovered(repo.head())}${NOT_COMPARED}`]);
});

const CHARGE = "def charge(net):\n    pay(net)\n\n\ndef refund(net):\n    undo(net)\n";
const CHARGE_RANGE = { path: "src/charge.py", symbol: "charge", definition: "^def charge\\(", lines: [1, 2] };

test("P-4.3 lines added after the end of a covered function are not checked, and a change further down is", () => {
  const build = makeBuild();
  const { repo } = build;
  const recordedAt = commitIn(repo, { "src/charge.py": CHARGE });
  build.guard({ head: recordedAt, ranges: [PRICE_RANGE, CHARGE_RANGE] });
  const closeWith = (from, to) => {
    repo.git("checkout", "-q", recordedAt);
    const finalHead = commitIn(repo, { "src/charge.py": CHARGE.replace(from, to) });
    build.closeAt(finalHead);
    return finalHead;
  };
  for (const added of ["    pay(net)\n\n    audit(net)\n", "    pay(net)\n    audit(net)\n", "    pay(net)\n    \n"]) {
    closeWith("    pay(net)\n", added);
    assert.deepEqual(build.lines(), [`${notChecked("the covered code is not the build's: charge in src/charge.py")}${NOT_COMPARED}`], JSON.stringify(added));
  }
  const further = closeWith("undo(net)", "undo(net, now)");
  assert.deepEqual(build.lines(), [`${modelOnly(recordedAt)}${sameCovered(further)}${NOT_COMPARED}`]);
});

test("P-4.3 a covered file that cannot be read for what follows the range is not checked, with the file and the commit", () => {
  const build = makeBuild();
  const { repo } = build;
  const recordedAt = commitIn(repo, { "src/charge.py": CHARGE });
  build.guard({ head: recordedAt, ranges: [CHARGE_RANGE] });
  const finalHead = commitIn(repo, { "src/charge.py": CHARGE.replace("undo(net)", "undo(net, now)") });
  build.closeAt(finalHead);
  const bin = path.join(build.root, "bin");
  build.childEnv = { ...build.childEnv, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  for (const unreadable of [recordedAt, finalHead]) {
    write(path.join(bin, "git"), [
      "#!/bin/sh",
      `case "$*" in *"cat-file blob ${unreadable}:src/charge.py") exit 128 ;; esac`,
      `PATH='${process.env.PATH}' exec git "$@"`,
      "",
    ].join("\n"));
    fs.chmodSync(path.join(bin, "git"), 0o755);
    const why = `the covered code cannot be compared with the build's (src/charge.py cannot be read at ${short(unreadable)})`;
    assert.deepEqual(build.lines(), [`${notChecked(why)}${NOT_COMPARED}`]);
  }
});

test("P-4.3 a Coverage.json that was edited, removed or added after the recording is not checked", () => {
  const build = makeBuild();
  const changed = [`${notChecked("Coverage.json changed since the recording; record it again")}${NOT_COMPARED}`];
  const registry = path.join(build.modelDir(), "Coverage.json");
  build.guard();
  fs.appendFileSync(registry, " ");
  assert.deepEqual(build.lines(), changed);
  const edited = fs.readFileSync(registry);
  fs.rmSync(registry);
  assert.deepEqual(build.lines(), changed);
  build.guard({ covered: false });
  fs.writeFileSync(registry, edited);
  assert.deepEqual(build.lines(), changed);
});

test("P-4.4 without Coverage.json a squash merge with the same files is checked, and one more changed file is not", () => {
  const build = makeBuild();
  const { repo } = build;
  repo.git("checkout", "-qb", "feature");
  const finalHead = commitIn(repo, { "src/price.mjs": PRICE.replace("* 2", "* 3") });
  build.closeAt(finalHead);
  const squashed = squashMerge(repo);
  build.guard({ covered: false, head: squashed });
  assert.deepEqual(build.lines(), [`${modelOnly(squashed)}${nothingDiffers(finalHead)}${NOT_COMPARED}`]);
  const changed = commitIn(repo, { "src/other.mjs": "export const other = 2;\n" });
  build.guard({ covered: false, head: changed });
  assert.deepEqual(build.lines(), [`${notChecked(`passed on another commit (${short(changed)})`)}${NOT_COMPARED}`]);

  const discarded = commitThenDiscard(repo, { ".claude/specs/discarded.md": "discarded\n" });
  build.guard({ covered: false, head: discarded });
  assert.deepEqual(build.lines(), [`${notChecked(`passed on another commit (${short(discarded)})`)}${NOT_COMPARED}`]);

  const workspace = makeBuild({ workspace: ["api", "web"] });
  const { api, web } = workspace.members;
  const later = commitIn(web, { ".claude/specs/later.md": "later\n" });
  const recordAt = (apiHead, webHead) => workspace.guard({
    covered: false,
    repos: [{ alias: "api", path: api.dir, head: apiHead }, { alias: "web", path: web.dir, head: webHead }],
  });
  recordAt(api.head(), later);
  assert.deepEqual(workspace.lines(), [`${modelOnly(later)}${nothingDiffers(workspace.run.final_heads.web)}${NOT_COMPARED}`]);

  const apiLater = commitIn(api, { ".claude/specs/api-later.md": "later in api\n" });
  recordAt(apiLater, later);
  assert.deepEqual(workspace.lines(), [`${modelOnly(apiLater)}${nothingDiffers(workspace.run.final_heads.api)}${NOT_COMPARED}`]);
  const webChanged = commitIn(web, { "src/other.mjs": "export const other = 3;\n" });
  recordAt(apiLater, webChanged);
  assert.deepEqual(workspace.lines(), [`${notChecked(`passed on another commit (${short(webChanged)})`)}${NOT_COMPARED}`]);
});

test("an attempt or a build whose commit is no full sha passed on another commit", () => {
  const build = makeBuild();
  const head = build.repo.head();
  build.guard({ repos: [{ alias: null, path: build.repo.dir, head: short(head) }] });
  assert.deepEqual(build.lines(), [`${notChecked("passed on another commit (unknown)")}${NOT_COMPARED}`]);
  build.guard();
  build.closeAt(short(head));
  assert.deepEqual(build.lines(), [`${notChecked(`passed on another commit (${short(head)})`)}${NOT_COMPARED}`]);
});

test("a pass whose recorded repos cannot be read is listed as such and the entry beside it is written", () => {
  const build = makeBuild();
  const { repo } = build;
  build.guard({ id: "KI-1", repos: [{ alias: null, path: repo.dir }] });
  build.guard({ id: "KI-2", repos: [{ alias: 7, path: repo.dir, head: repo.head() }] });
  build.guard({ id: "KI-3" });
  assert.deepEqual(build.lines(), [
    `${notChecked("the attempt cannot be read", "KI-1")}${NOT_COMPARED}`,
    `${notChecked("the attempt cannot be read", "KI-2")}${NOT_COMPARED}`,
    `${modelOnly(repo.head(), "KI-3")}${NOT_COMPARED}`,
  ]);
});

test("P-4.5 a build commit that is not in the repo is said to be gone", () => {
  const build = makeBuild();
  const gone = "d".repeat(40);
  build.closeAt(gone);
  for (const covered of [false, true]) {
    build.guard({ covered });
    assert.deepEqual(build.lines(), [`${notChecked(`the build's commit ${short(gone)} is not in this repo`)}${NOT_COMPARED}`], `covered: ${covered}`);
  }
});

test("P-4.6 after the repo's folder is renamed the report beside the tracker file is written", () => {
  const build = makeBuild();
  const head = build.repo.head();
  build.guard();
  const renamed = path.join(build.root, "renamed");
  const copied = path.join(build.root, "elsewhere", "tracker.json");
  write(copied, JSON.stringify(build.run));
  fs.renameSync(build.repo.dir, renamed);
  build.assertRefused(/cannot read the report .* is not there/, copied);
  build.write(path.join(renamed, ".spec-ralph", "tracker.json"));
  assert.deepEqual(entryLines(path.join(renamed, ".spec-ralph", "report.md")), [`${modelOnly(head)}${NOT_COMPARED}`]);
});

test("P-4.6 without a rename a workspace run's file and a copy of a tracker file write the recorded report", () => {
  const workspace = makeBuild({ workspace: ["api"] });
  workspace.guard({ covered: false });
  assert.deepEqual(workspace.lines(), [`${modelOnly(workspace.repo.head())}${NOT_COMPARED}`]);

  const solo = makeBuild();
  solo.guard();
  const copied = path.join(solo.root, "elsewhere", "tracker.json");
  write(copied, JSON.stringify(solo.run));
  assert.deepEqual(solo.lines(copied), [`${modelOnly(solo.repo.head())}${NOT_COMPARED}`]);
  assert.deepEqual(fs.readdirSync(path.dirname(copied)), ["tracker.json"]);

  const movedRoot = path.join(workspace.root, "moved-run");
  fs.renameSync(workspace.stateRoot, movedRoot);
  workspace.guard({ outcome: "failed", covered: false });
  workspace.write(path.join(movedRoot, "tracker.json"));
  assert.deepEqual(entryLines(path.join(movedRoot, "report.md")), [`${notChecked("failed")}${NOT_COMPARED}`]);
  workspace.guard({ id: "KI-2", covered: false });
  workspace.write(path.join(movedRoot, "tracker.json"));
  assert.deepEqual(entryLines(path.join(movedRoot, "report.md")), [
    `${notChecked("failed")}${NOT_COMPARED}`,
    `${modelOnly(workspace.repo.head(), "KI-2")}${NOT_COMPARED}`,
  ]);
});

test("P-5.1 a later build's report.md is left alone and the tracker's copy gets the lines", () => {
  const build = makeBuild();
  const head = build.repo.head();
  build.guard();
  const entry = [`${modelOnly(head)}${NOT_COMPARED}`];
  const places = [
    [build.childEnv, build.copyFile],
    [{ ...build.childEnv, REVIEW_TRACKER_STATE_DIR: "" }, path.join(build.root, "xdg", "review-tracker", "records", RUN_ID, "report.md")],
    [{ ...build.childEnv, REVIEW_TRACKER_STATE_DIR: "", XDG_STATE_HOME: "" }, path.join(build.root, "home", ".local", "state", "review-tracker", "records", RUN_ID, "report.md")],
  ];
  for (const [childEnv, copyFile] of places) {
    build.childEnv = childEnv;
    write(copyFile, reportText());
    write(build.reportFile, reportText(LATER_RUN_ID));
    const { stdout } = build.write();
    assert.deepEqual(fs.readFileSync(build.reportFile), reportText(LATER_RUN_ID));
    assert.deepEqual(entryLines(copyFile), entry);
    assert.ok(stdout.includes(`is of run ${LATER_RUN_ID}; wrote the tracker's copy ${copyFile} (0 checked, 1 checked in the model only, 0 not checked)`), stdout);
  }
  fs.rmSync(build.reportFile);
  const [, copyFile] = places.at(-1);
  write(copyFile, reportText());
  build.write();
  assert.deepEqual(entryLines(copyFile), entry);
  assert.equal(fs.existsSync(build.reportFile), false);
});

test("P-5.1 the run's own report and the tracker's copy of it are both updated", () => {
  const build = makeBuild();
  build.guard();
  const entry = [`${modelOnly(build.repo.head())}${NOT_COMPARED}`];
  write(build.copyFile, reportText());
  assert.deepEqual(build.lines(), entry);
  assert.deepEqual(entryLines(build.copyFile), entry);

  fs.rmSync(build.copyFile);
  assert.equal(build.write().stderr, "");
  assert.equal(fs.existsSync(build.copyFile), false);

  write(build.copyFile, reportText());
  assert.match(build.write().stdout, /already up to date/);
  assert.deepEqual(entryLines(build.copyFile), entry);

  write(build.copyFile, reportText(LATER_RUN_ID));
  assert.match(build.write().stderr, /the tracker's copy .* was not updated: .*is the report of run/);
  assert.deepEqual(fs.readFileSync(build.copyFile), reportText(LATER_RUN_ID));
});

test("P-5.2 without a copy that names the run the command refuses and changes no file", () => {
  const build = makeBuild();
  build.guard();
  write(build.reportFile, reportText(LATER_RUN_ID));
  const noCopy = new RegExp(`is the report of run ${LATER_RUN_ID} of demo, not of run ${RUN_ID} of demo and the tracker has no copy of the report of run ${RUN_ID}`);
  build.assertRefused(noCopy);
  assert.equal(fs.existsSync(build.copyFile), false);
  write(build.copyFile, reportText(LATER_RUN_ID));
  build.assertRefused(noCopy);
});

test("P-6.1 a failure of the current model agrees with the code while the build's covered code is the replayed one", () => {
  const build = makeBuild();
  const { repo } = build;
  const replayedAt = repo.head();
  build.guard({ outcome: "failed" });
  build.replay();
  const agrees = [`${notChecked("failed")}${AGREES}`];
  const notCompared = [`${notChecked("failed")}${NOT_COMPARED}`];
  assert.deepEqual(build.lines(), agrees);

  build.closeAt(commitIn(repo, { "src/other.mjs": "export const other = 2;\n" }));
  assert.deepEqual(build.lines(), agrees, "the commit of the replay does not matter");

  build.closeAt(commitIn(repo, { "src/price.mjs": PRICE.replace("* 2", "* 3") }));
  assert.deepEqual(build.lines(), notCompared, "the covered function differs");

  build.closeAt(replayedAt);
  fs.appendFileSync(path.join(build.modelDir(), "Rules.tla"), "\n");
  assert.deepEqual(build.lines(), notCompared, "the model was edited");
});

test("P-6.1 a failure whose recorded repos cannot be read is compared in the repo that Coverage.json names", () => {
  const build = makeBuild();
  const { repo } = build;
  build.guard({ outcome: "failed" });
  build.replay();
  for (const repos of [[{ alias: 7, path: repo.dir, head: repo.head() }], {}]) {
    build.guard({ outcome: "failed", repos });
    assert.deepEqual(build.lines(), [`${notChecked("failed")}${AGREES}`], JSON.stringify(repos));
  }
});

function failRenameOnto(build, file) {
  const reached = path.join(build.root, "rename-reached");
  const preload = path.join(build.root, "fail-rename.mjs");
  write(preload, [
    'import fs from "node:fs";',
    "const rename = fs.renameSync;",
    "fs.renameSync = (from, to) => {",
    `  if (to !== ${JSON.stringify(fs.realpathSync(file))}) return rename(from, to);`,
    `  fs.writeFileSync(${JSON.stringify(reached)}, "");`,
    '  throw new Error("injected rename failure");',
    "};",
  ].join("\n"));
  build.nodeArgs = ["--import", pathToFileURL(preload).href];
  return () => {
    assert.ok(fs.existsSync(reached), "the injected rename was reached");
    fs.rmSync(reached);
    build.nodeArgs = [];
  };
}

test("failure sweep: a missing commit, copy or folder and a copy that cannot be written leave every report as it was", () => {
  const build = makeBuild();
  const { repo } = build;
  const head = repo.head();
  build.guard();
  write(build.copyFile, reportText());

  const removed = commitThenDiscard(repo, { "src/other.mjs": "export const other = 2;\n" });

  const control = [`${modelOnly(head)}${NOT_COMPARED}`];
  assert.deepEqual(build.lines(), control);
  assert.deepEqual(entryLines(build.copyFile), control);
  const controlBytes = fs.readFileSync(build.reportFile);
  assert.deepEqual(fs.readFileSync(build.copyFile), controlBytes);

  build.closeAt(removed);
  assert.deepEqual(build.lines(), [`${notChecked(`the build's commit ${short(removed)} is not in this repo`)}${NOT_COMPARED}`]);
  assert.deepEqual(fs.readFileSync(build.copyFile), fs.readFileSync(build.reportFile));
  build.closeAt(head);

  write(build.reportFile, reportText(LATER_RUN_ID));
  write(build.copyFile, reportText());
  const copyReached = failRenameOnto(build, build.copyFile);
  build.assertRefused(/cannot write the tracker's copy .*injected rename failure/);
  copyReached();
  assert.deepEqual(fs.readdirSync(path.dirname(build.copyFile)), ["report.md"]);
  build.write();
  assert.deepEqual(fs.readFileSync(build.copyFile), controlBytes);
  assert.deepEqual(fs.readFileSync(build.reportFile), reportText(LATER_RUN_ID));

  write(build.reportFile, reportText());
  write(build.copyFile, reportText());
  const ownReached = failRenameOnto(build, build.copyFile);
  const kept = build.write();
  ownReached();
  assert.match(kept.stderr, /the tracker's copy .* was not updated: injected rename failure/);
  assert.deepEqual(fs.readFileSync(build.reportFile), controlBytes);
  assert.deepEqual(fs.readFileSync(build.copyFile), reportText());
  assert.deepEqual(fs.readdirSync(path.dirname(build.copyFile)), ["report.md"]);

  write(build.reportFile, reportText(LATER_RUN_ID));
  fs.rmSync(build.copyFile);
  assert.equal(fs.existsSync(build.copyFile), false);
  build.assertRefused(/has no copy of the report/);

  fs.mkdirSync(build.copyFile);
  assert.throws(() => fs.writeFileSync(build.copyFile, "x"), { code: "EISDIR" });
  build.assertRefused(/cannot read the report/);

  write(build.reportFile, reportText());
  const done = build.write();
  assert.match(done.stderr, /the tracker's copy .* was not updated: .*EISDIR/);
  assert.deepEqual(entryLines(build.reportFile), control);
  assert.deepEqual(fs.readFileSync(build.reportFile), controlBytes);

  const copied = path.join(build.root, "elsewhere", "tracker.json");
  write(copied, JSON.stringify(build.run));
  fs.rmdirSync(build.copyFile);
  write(build.copyFile, reportText());
  build.write(copied);
  assert.deepEqual(fs.readFileSync(build.copyFile), controlBytes);
  fs.rmSync(repo.dir, { recursive: true });
  assert.equal(fs.existsSync(repo.dir), false);
  build.assertRefused(/is not there/, copied);
});
