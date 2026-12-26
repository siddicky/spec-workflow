import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-results-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { addResult, claimReplay, digestsOf, modelAndCode, renewClaim } = await import(path.join(SCRIPTS, "replay-results.mjs"));
const { walkModel } = await import(path.join(SCRIPTS, "guard-record.mjs"));
const { modelDirDigest } = await import(path.join(SCRIPTS, "conformance/traces.mjs"));

const guard = createReplayGuard(path.join(env.root, "repo"));
const { repo, specsDir, slug, id, modelDir, conformanceDir } = guard;
const resultsDir = path.join(conformanceDir, "results");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const modelDigest = (dir) => sha256(JSON.stringify(walkModel(dir).entries));

const commit1 = repo.head();
repo.git("commit", "-q", "--allow-empty", "-m", "A later commit");
const commit2 = repo.head();

const digestsNow = (commit = commit1) => digestsOf({ model: modelDigest(modelDir), modelDir, folder: conformanceDir, repo: repo.dir, commit });
const stateNow = (digests = digestsNow()) => modelAndCode({ specsDir, slug, id, digests });

const result = (verdict, { commit = commit1, reason = null, first_rejected = null, ...rest } = {}) =>
  ({ verdict, reason, date: "2026-12-25T12:00:00.000Z", repo: repo.dir, commit, facts: { runs: 120, first_rejected }, digests: digestsNow(), ...rest });
const agrees = (rest) => result("agrees", rest);
const disagrees = (rest) => result("disagrees", { reason: "run 4, line 3: the model cannot take Refill with {}", first_rejected: { run: 4, line: 3 }, ...rest });
const notEstablished = (rest) => result("not established", { reason: "only 99 of 120 runs are different, and 100 are needed", ...rest });

function store(...results) {
  fs.rmSync(resultsDir, { recursive: true, force: true });
  return results.map((one) => addResult(conformanceDir, one));
}
const stateAfter = (...results) => {
  store(...results);
  return stateNow();
};

test("P-5.2 an agreement holds while everything it was made from is unchanged, and else what differs is named", () => {
  const [replay] = store(agrees());
  assert.deepEqual(stateNow(), { state: "agrees", text: `agreed with the code at ${commit1.slice(0, 12)} in 120 runs (replay ${replay})`, id: replay, commit: commit1, runs: 120 });

  const files = [
    [path.join(modelDir, "Budget.tla"), "the model"],
    [path.join(conformanceDir, "driver.mjs"), "the driver"],
    [path.join(conformanceDir, "replay.json"), "the view"],
    [path.join(conformanceDir, "edit.json"), "the edit"],
  ];
  for (const [file, name] of files) {
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, Buffer.concat([original, Buffer.from(" ")]));
    const { state, text } = stateNow();
    assert.deepEqual([state, text], ["changed", `no longer current: ${name} changed since replay ${replay}`]);
    fs.writeFileSync(file, original);
    assert.equal(stateNow().state, "agrees");
  }

  for (const file of ["src/spend.mjs", "src/refill.mjs"]) {
    fs.appendFileSync(path.join(repo.dir, file), " ");
    assert.equal(stateNow().state, "agrees", "only the text at the commit counts");
    repo.git("commit", "-qam", `Change ${file}`);
    const { state, text } = stateNow(digestsNow(repo.head()));
    assert.deepEqual([state, text], ["changed", `no longer current: the code file ${file} changed since replay ${replay}`]);
    repo.git("revert", "--no-edit", "HEAD");
  }
});

test("a digest that is missing or has another form differs, on either side and on both", () => {
  const { edit, ...withoutEdit } = digestsNow();
  for (const digests of [withoutEdit, { ...withoutEdit, edit: null }, { ...withoutEdit, edit: "none" }]) {
    for (const [stored, current] of [[digests, digestsNow()], [digestsNow(), digests], [digests, digests]]) {
      store(agrees({ digests: stored }));
      const { state, text } = stateNow(current);
      assert.equal(state, "changed");
      assert.match(text, /^no longer current: the edit changed since/);
    }
  }
  const withoutCode = { ...digestsNow(), code: {} };
  store(agrees({ digests: withoutCode }));
  assert.equal(stateNow(withoutCode).state, "changed");
  assert.equal(stateNow(null).state, "changed");

  const nothing = digestsOf({ model: null, modelDir, folder: path.join(env.root, "none"), repo: repo.dir, commit: "0".repeat(40) });
  assert.deepEqual(nothing, { model: null, driver: null, view: null, edit: null, code: { "src/refill.mjs": null, "src/spend.mjs": null } });
});

test("P-5.4 a disagreement lasts until a later replay agrees on the same commit or on one outside its history", () => {
  const [replay] = store(disagrees(), notEstablished());
  assert.deepEqual([stateNow().state, stateNow().text], ["disagrees", `disagrees with the code (replay ${replay}, run 4, line 3)`]);
  assert.equal(stateAfter(disagrees({ commit: commit2 }), agrees({ commit: commit1 })).state, "disagrees");

  store(agrees());
  fs.writeFileSync(path.join(resultsDir, "29990101T000000Z-001.json"), "{");
  assert.equal(stateNow().state, "disagrees");
  assert.match(stateNow().text, /29990101T000000Z-001/);

  assert.equal(stateAfter(disagrees(), agrees()).state, "agrees");
  assert.equal(stateAfter(disagrees({ commit: commit1 }), notEstablished(), agrees({ commit: commit2 })).state, "agrees");
  assert.equal(stateAfter(agrees(), disagrees()).state, "disagrees");

  const { state, text } = stateAfter(agrees(), notEstablished());
  assert.deepEqual([state, text], ["not compared", "model not compared with the code: only 99 of 120 runs are different, and 100 are needed"]);
});

test("an agreement without a run is no agreement", () => {
  const withoutRuns = agrees({ facts: { runs: 0, first_rejected: null } });
  assert.equal(stateAfter(withoutRuns).state, "disagrees");
  assert.equal(stateAfter(disagrees(), withoutRuns).state, "disagrees");
});

test("a disagreement does not end with an agreement that lacks a digest or has one of another form", () => {
  const whole = digestsNow();
  for (const part of [{ model: undefined }, { driver: null }, { edit: "none" }, { code: {} }, { code: { ...whole.code, "src/spend.mjs": null } }]) {
    const partial = agrees({ commit: commit2, digests: { ...whole, ...part } });
    assert.equal(stateAfter(disagrees({ commit: commit2 }), partial, agrees({ commit: commit1 })).state, "disagrees", JSON.stringify(part));
  }
  assert.equal(stateAfter(disagrees({ commit: commit2 }), agrees({ commit: commit2 }), agrees({ commit: commit1 })).state, "agrees");
});

test("a disagreement does not end when the history cannot be asked", () => {
  const unknown = "1".repeat(40);
  assert.equal(stateAfter(disagrees({ commit: unknown }), agrees()).state, "disagrees");
  assert.equal(stateAfter(disagrees(), agrees({ commit: unknown })).state, "disagrees");

  store(disagrees({ commit: commit1 }), agrees({ commit: commit2 }));
  const { PATH } = process.env;
  process.env.PATH = path.join(env.root, "no-programs");
  try {
    assert.equal(stateNow().state, "disagrees");
  } finally {
    process.env.PATH = PATH;
  }

  const shallow = path.join(env.root, "shallow");
  const source = pathToFileURL(repo.dir).href;
  repo.git("config", "uploadpack.allowAnySHA1InWant", "true");
  repo.git("init", "-q", shallow);
  for (const commit of [commit1, commit2]) repo.git("-C", shallow, "fetch", "-q", "--depth", "1", source, commit);
  const cutOff = path.join(shallow, "specs");
  const folder = path.join(cutOff, "demo.conformance", "KI-1");
  addResult(folder, disagrees({ commit: commit2, repo: shallow }));
  addResult(folder, agrees({ commit: commit1, repo: shallow }));
  assert.equal(modelAndCode({ specsDir: cutOff, slug, id, digests: digestsNow() }).state, "disagrees");
});

test("what cannot be read or listed never agrees, and a guard without a replay is not compared", () => {
  fs.rmSync(resultsDir, { recursive: true, force: true });
  assert.deepEqual([stateNow().state, stateNow().text], ["not compared", "model not compared with the code"]);
  assert.equal(modelAndCode({ specsDir, slug, id: "KI-2", digests: digestsNow() }).state, "not compared");

  fs.writeFileSync(resultsDir, "");
  assert.equal(stateNow().state, "disagrees");
  fs.rmSync(resultsDir);
  fs.symlinkSync(path.join(env.root, "nowhere"), resultsDir);
  assert.equal(stateNow().state, "disagrees");
  fs.rmSync(resultsDir);

  for (const damaged of [[], { verdict: "Agrees" }, agrees({ commit: "HEAD" }), agrees({ facts: null }), agrees({ first_rejected: { run: 1, line: 1 } })]) {
    assert.equal(stateAfter(damaged).state, "disagrees", JSON.stringify(damaged));
  }
});

test("results are ordered by their ids, and a new one comes after all of them", () => {
  const ids = store(...Array.from({ length: 5 }, () => agrees()));
  assert.equal(new Set(ids).size, 5);
  assert.deepEqual(fs.readdirSync(resultsDir).sort(), ids.map((one) => `${one}.json`));

  const put = (name, content) => fs.writeFileSync(path.join(resultsDir, name), JSON.stringify(content));
  put("29990101T000000Z-1000.json", agrees());
  put("29990101T000000Z-999.json", disagrees());
  assert.equal(stateNow().state, "agrees");
  put("29990101T000000Z-1001.json.tmp", disagrees());
  assert.equal(stateNow().state, "agrees");
  assert.equal(addResult(conformanceDir, disagrees()), "29990101T000000Z-1002");
  assert.equal(stateNow().state, "disagrees");
});

const claimOf = (commit = commit1) => claimReplay(conformanceDir, { commit, repo: repo.dir, date: "2026-12-26T12:00:00.000Z" });

function assertClaimed({ state, text, openClaim }, file, said) {
  assert.equal(state, "not compared", text);
  assert.match(text, /^model not compared with the code: [^\n]*$/);
  assert.ok(text.includes(said), text);
  assert.equal(openClaim, path.basename(file));
}

test("F-021 a claim counts before an older agreement and after an open disagreement, until it is removed", () => {
  store(agrees());
  const claim = claimOf(commit2);
  assert.doesNotMatch(path.basename(claim), /\.json/);
  assert.deepEqual(JSON.parse(fs.readFileSync(claim, "utf8")), { commit: commit2, repo: repo.dir, date: "2026-12-26T12:00:00.000Z" });
  assertClaimed(stateNow(), claim, commit2.slice(0, 12));
  fs.rmSync(claim);
  assert.equal(stateNow().state, "agrees");
  assert.equal("openClaim" in stateNow(), false);

  const [replay] = store(disagrees());
  claimOf();
  assert.deepEqual([stateNow().state, stateNow().id, "openClaim" in stateNow()], ["disagrees", replay, false]);
});

test("F-021 a claim ends with a later agreement by the rule that ends a disagreement", () => {
  const endings = [
    [commit2, agrees({ commit: commit2 }), true],
    [commit1, agrees({ commit: commit2 }), true],
    [commit2, agrees({ commit: commit1 }), false],
    [commit2, agrees({ commit: commit2, digests: { ...digestsNow(), edit: null } }), false],
    [commit2, notEstablished({ commit: commit2 }), false],
  ];
  for (const [claimed, later, ends] of endings) {
    store(agrees());
    const claim = claimOf(claimed);
    addResult(conformanceDir, later);
    if (ends) assert.equal(stateNow().state, "agrees");
    else assertClaimed(stateNow(), claim, claimed.slice(0, 12));
  }
});

test("F-021 an agreement stored while the claimed replay ran does not end a claim that was renewed after it", () => {
  store();
  const claim = claimOf();
  addResult(conformanceDir, agrees());
  assert.equal(stateNow().state, "agrees");
  const renewed = renewClaim(claim);
  assertClaimed(stateNow(), renewed, commit1.slice(0, 12));
  assert.equal(fs.existsSync(claim), false);
  addResult(conformanceDir, agrees());
  assert.equal(stateNow().state, "agrees");
});

test("F-021 a claim takes no id away from a result, also when the clock is behind", () => {
  store();
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, "29990101T000000Z-007.json"), JSON.stringify(agrees()));
  claimOf();
  claimOf();
  assert.equal(addResult(conformanceDir, agrees()), "29990101T000000Z-008");
  assert.equal(stateNow().state, "agrees");
});

test("F-021 a claim that cannot be read stays open and is named", () => {
  store(agrees());
  const claim = claimOf();
  for (const damaged of ["", "null", JSON.stringify({ commit: "HEAD" })]) {
    fs.writeFileSync(claim, damaged);
    addResult(conformanceDir, agrees());
    assertClaimed(stateNow(), claim, path.basename(claim));
  }
});

test("F-021 a disagreement that takes the place of its claim while the folder is read is seen", (t) => {
  store(agrees());
  const claim = claimOf();
  const { readFileSync } = fs;
  t.mock.method(fs, "readFileSync", (file, ...rest) => {
    if (file === claim && fs.existsSync(claim)) {
      addResult(conformanceDir, disagrees());
      fs.rmSync(claim);
    }
    return readFileSync(file, ...rest);
  });
  assert.equal(stateNow().state, "disagrees");
  assert.equal(fs.existsSync(claim), false);
});

test("the recorder's own guard is read from its conformance.json", () => {
  const recorder = "plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs";
  const own = { slug: "guard-integrity", id: "KI-69" };
  const ownModel = path.join(specsDir, "guard-integrity.guards", own.id);
  const ownFolder = path.join(specsDir, "guard-integrity.conformance", own.id);
  const RULES = "---- MODULE Rules ----\n====\n";
  const CODE = "export const recorder = 1;\n";
  const items = [{ repo: "repo", path: recorder, symbol: "recorder", definition: "^export const recorder", lines: [1, 1] }];
  for (const dir of [ownModel, ownFolder, path.dirname(path.join(repo.dir, recorder))]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(ownModel, "Rules.tla"), RULES);
  fs.writeFileSync(path.join(ownModel, "Coverage.json"), JSON.stringify({ schema_version: 1, repos: { repo: { synced: commit1 } }, items }));
  fs.writeFileSync(path.join(repo.dir, recorder), CODE);
  repo.git("add", "plugins");
  repo.git("commit", "-qm", "Add a recorder");

  const stateWith = (dir) => modelAndCode({ specsDir, ...own, digests: digestsOf({ model: modelDigest(dir), modelDir: dir, folder: ownFolder, repo: repo.dir, commit: repo.head() }) });
  const report = {
    recorder: { sha256: sha256(CODE) }, model_dir_digest: modelDirDigest(ownModel), base: { traces_run: 322 },
    verdict: "conformance tested: 322 traces, 1332/1332 transitions, 0 discrepancies",
  };
  const write = (content) => fs.writeFileSync(path.join(ownFolder, "conformance.json"), JSON.stringify(content));

  assert.equal(stateWith(ownModel).state, "not compared");
  write({ ...report, verdict: "conformance not established: 1331/1332 transitions replayed" });
  assert.deepEqual([stateWith(ownModel).state, stateWith(ownModel).text], ["not compared", "model not compared with the code: conformance not established: 1331/1332 transitions replayed"]);
  write({ ...report, recorder: {} });
  assert.equal(stateWith(ownModel).state, "changed");
  write(report);
  assert.equal(stateWith(ownModel).state, "agrees", stateWith(ownModel).text);
  assert.match(stateWith(ownModel).text, /^agreed with the code .* in 322 runs/);

  const otherModel = path.join(env.root, "other-model");
  fs.cpSync(ownModel, otherModel, { recursive: true });
  fs.appendFileSync(path.join(otherModel, "Rules.tla"), " ");
  assert.match(stateWith(otherModel).text, /^no longer current: the model changed since/);

  fs.appendFileSync(path.join(ownModel, "Rules.tla"), " ");
  assert.match(stateWith(ownModel).text, /^no longer current: the model changed since/);
  fs.writeFileSync(path.join(ownModel, "Rules.tla"), RULES);

  fs.appendFileSync(path.join(repo.dir, recorder), " ");
  assert.equal(stateWith(ownModel).state, "agrees");
  repo.git("commit", "-qam", "Change the recorder");
  assert.match(stateWith(ownModel).text, /^no longer current: the code file \S+guard-record\.mjs changed since/);
});

test("the module leads to no import of the recorder", () => {
  const script = `import { registerHooks } from "node:module";
    registerHooks({ load: (url, context, next) => { console.log(url); return next(url, context); } });
    await import(process.argv[1]);`;
  const module = pathToFileURL(path.join(SCRIPTS, "replay-results.mjs")).href;
  const loaded = execFileSync(process.execPath, ["--input-type=module", "-e", script, module], { encoding: "utf8", env: cleanChildEnv() });
  assert.match(loaded, /replay-verdict\.mjs/);
  assert.doesNotMatch(loaded, /guard-record\.mjs/);
});
