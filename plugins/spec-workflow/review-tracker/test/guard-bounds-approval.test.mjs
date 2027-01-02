import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-bounds-");
after(env.cleanup);

const GUARD_RECORD = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-record.mjs");
const TLC_FIXTURE = path.join(TRACKER_ROOT, "test", "fixtures", "tlc", "checkout");
const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const RULE = "AtMostOneCharge == charges <= 1";
const ZERO_TOKEN = "0".repeat(64);

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const tokenOver = (property, pairs) => sha256(JSON.stringify({ property, rules: pairs }));

const stubBin = path.join(env.root, "stub-bin");
fs.mkdirSync(stubBin);
const stub = (name, body) => fs.writeFileSync(path.join(stubBin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
stub("sha256sum", `echo "${PINNED_JAR_SHA256}  $1"\n`);
stub("java", `if [ "$1" = "-version" ]; then echo 'openjdk version "21.0.1" 2023-10-17' >&2; exit 0; fi
echo started >> "$CHECKER_LOG"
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
[ "$CHECKER_FINDS" = violation ] && violated AtMostOneCharge
echo "Model checking completed. No error has been found."
echo "3 states generated, 2 distinct states found, 0 states left on queue."
echo "Finished in 00s at (2026-12-25 00:00:00)"
`);
const stubJar = path.join(env.root, "tla2tools.jar");
fs.writeFileSync(stubJar, "not a real jar\n");

const normalCfg = (constantsText) => `SPECIFICATION Spec\n${constantsText}INVARIANT AtMostOneCharge\n`;

let guards = 0;
function makeGuard({ covered }) {
  const root = path.join(env.root, `guard-${++guards}`);
  const repo = initGitRepo(path.join(root, "repo"), { "src/a.mjs": "export const alpha = 1;\n" });
  const specsDir = path.join(repo.dir, ".claude", "specs");
  const modelDir = path.join(specsDir, "demo.guards", "KI-1");
  const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
  const checkerLog = path.join(root, "checker.log");
  fs.cpSync(TLC_FIXTURE, modelDir, { recursive: true });
  fs.writeFileSync(path.join(specsDir, "demo.md"), "# Demo\n> Status: APPROVED by user\n");
  fs.writeFileSync(
    path.join(specsDir, "demo.known-issues.md"),
    "# Known issues\n\n| ID | Issue | Status |\n|---|---|---|\n| KI-1 | Sample issue | open |\n",
  );
  if (covered) {
    fs.writeFileSync(path.join(modelDir, "Coverage.json"), JSON.stringify({
      schema_version: 1,
      repos: { repo: { synced: repo.head() } },
      items: [{ repo: "repo", path: "src/a.mjs", symbol: "alpha", definition: "^export const alpha", lines: [1, 1] }],
    }));
  }
  const attempts = () => (fs.existsSync(entryDir) ? fs.readdirSync(entryDir).sort() : []);
  const guard = {
    entryDir,
    status: () => /\| Sample issue \| (.*) \|/.exec(fs.readFileSync(path.join(specsDir, "demo.known-issues.md"), "utf8"))[1],
    results: () => attempts().map((a) => JSON.parse(fs.readFileSync(path.join(entryDir, a, "result.json"), "utf8"))),
    stageNormal(constantsText) {
      const normal = normalCfg(constantsText);
      fs.writeFileSync(path.join(modelDir, "Normal.cfg"), normal);
      repo.git("add", "-f", path.join(modelDir, "Normal.cfg"));
      return sha256(normal);
    },
    commitNormal(constantsText) {
      const sha = guard.stageNormal(constantsText);
      repo.git("commit", "-qm", "Change the bounds");
      return sha;
    },
    loseCommittedNormal() {
      const blob = repo.git("rev-parse", "HEAD:.claude/specs/demo.guards/KI-1/Normal.cfg");
      fs.rmSync(path.join(repo.dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    },
    writeConfigs(constantsText) {
      const normal = normalCfg(constantsText);
      assert.match(normal, /UseKey\s*=\s*TRUE/);
      fs.writeFileSync(path.join(modelDir, "Normal.cfg"), normal);
      fs.writeFileSync(path.join(modelDir, "Broken.cfg"), normal.replace(/(UseKey\s*=\s*)TRUE/, "$1FALSE"));
    },
    setConstants(...lines) {
      guard.writeConfigs(`CONSTANTS\n${["UseKey = TRUE", ...lines].map((l) => `  ${l}\n`).join("")}`);
    },
    changePropertyText() {
      fs.appendFileSync(path.join(modelDir, "Property.md"), "\nA later remark.\n");
    },
    changeCoveredCode() {
      fs.writeFileSync(path.join(repo.dir, "src", "a.mjs"), "export const alpha = 2;\n");
      repo.git("add", "src/a.mjs");
      repo.git("commit", "-qm", "Change the covered code");
    },
    propertyToken: () => tokenOver(sha256(fs.readFileSync(path.join(modelDir, "Property.md"))), [
      ["AtMostOneCharge", sha256(fs.readFileSync(path.join(modelDir, "Rules.tla")))],
    ]),
    record({ token, finds = "nothing" } = {}) {
      fs.rmSync(checkerLog, { force: true });
      const before = attempts();
      const childEnv = cleanChildEnv({
        HOME: env.home,
        PATH: `${stubBin}:${process.env.PATH}`,
        TLA2TOOLS_JAR: stubJar,
        CHECKER_LOG: checkerLog,
        CHECKER_FINDS: finds,
      });
      delete childEnv.TLC_CMD;
      delete childEnv.TLC_FORCE_CONTAINER;
      const args = [GUARD_RECORD, specsDir, "demo", "KI-1", modelDir, "--commit", repo.head()];
      if (token) args.push("--approve-property", token, "--go", "Approved");
      const run = spawnSync(process.execPath, args, { encoding: "utf8", env: childEnv });
      const added = attempts().filter((a) => !before.includes(a));
      assert.ok(added.length <= 1);
      return {
        exit: run.status,
        output: run.stdout + run.stderr,
        started: fs.existsSync(checkerLog),
        result: added.length ? guard.results().at(-1) : null,
      };
    },
  };
  return guard;
}

function assertRecorded(run, outcome) {
  assert.equal(run.result?.outcome, outcome, run.output);
  assert.equal(run.started, true);
}

function assertBoundsBlocked(run, changes, token) {
  assert.equal(run.exit, 2, run.output);
  assert.equal(run.started, false, "the checker must not be started");
  assert.equal(run.result.outcome, "blocked");
  assert.equal(run.result.reason, `bounds changed; not approved: ${changes} (approve with --approve-property ${token} --go "<the operator's words>")`);
  assert.equal("bounds_approval" in run.result, false);
}

const boundsToken = (guard, constants) =>
  tokenOver(guard.propertyToken(), Object.entries(constants).sort(([a], [b]) => (a < b ? -1 : 1)));

for (const covered of [true, false]) {
  const kind = covered ? "with Coverage.json" : "without Coverage.json";

  for (const [baseline, finds] of [["pass", "nothing"], ["failed", "violation"]]) {
    test(`P-11.1 after a ${baseline} attempt, changed and added constants are blocked (${kind})`, () => {
      const guard = makeGuard({ covered });
      guard.setConstants("MaxAttempts = 2");
      assertRecorded(guard.record({ finds }), baseline);

      guard.setConstants("MaxAttempts = 1");
      const shrunk = boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" });
      assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", shrunk);
      assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", shrunk);
      assert.doesNotMatch(guard.status(), /^guarded /);

      guard.setConstants("MaxAttempts = 2", "Extra = 1");
      const added = boundsToken(guard, { Extra: "1", MaxAttempts: "2", UseKey: "TRUE" });
      assertBoundsBlocked(guard.record(), "Extra (absent) -> 1", added);

      guard.setConstants("MaxAttempts = 1", "Extra = 1");
      const both = boundsToken(guard, { Extra: "1", MaxAttempts: "1", UseKey: "TRUE" });
      assertBoundsBlocked(guard.record(), "Extra (absent) -> 1, MaxAttempts 2 -> 1", both);
    });

    test(`P-11.1 after a ${baseline} attempt that had it, a removed constant is blocked (${kind})`, () => {
      const guard = makeGuard({ covered });
      guard.setConstants("MaxAttempts = 2", "Extra = 1");
      assertRecorded(guard.record({ finds }), baseline);
      guard.setConstants("MaxAttempts = 2");
      assertBoundsBlocked(guard.record(), "Extra 1 -> (absent)", boundsToken(guard, { MaxAttempts: "2", UseKey: "TRUE" }));
    });
  }

  test(`P-11.2 the token runs the recording and its constants become the baseline (${kind})`, () => {
    const guard = makeGuard({ covered });
    guard.setConstants("MaxAttempts = 2");
    assertRecorded(guard.record(), "pass");

    guard.setConstants("MaxAttempts = 1");
    const token = boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" });
    const approved = guard.record({ token });
    assertRecorded(approved, "pass");
    const { approved_at, ...approval } = approved.result.bounds_approval;
    assert.deepEqual(approval, { token, constants: { MaxAttempts: "1", UseKey: "TRUE" } });
    assert.match(approved_at, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(approved.result.property_approval.token, guard.propertyToken());

    const reversal = boundsToken(guard, { MaxAttempts: "2", UseKey: "TRUE" });
    guard.setConstants("MaxAttempts = 2");
    assertBoundsBlocked(guard.record(), "MaxAttempts 1 -> 2", reversal);

    guard.setConstants("MaxAttempts = 1");
    const again = guard.record();
    assertRecorded(again, "pass");
    assert.equal("bounds_approval" in again.result, false);

    guard.setConstants("MaxAttempts = 2");
    assertBoundsBlocked(guard.record(), "MaxAttempts 1 -> 2", reversal);
  });

  test(`P-11.4 a token for other constants does not start the checker (${kind})`, () => {
    const guard = makeGuard({ covered });
    guard.setConstants("MaxAttempts = 2");
    assertRecorded(guard.record(), "pass");

    guard.setConstants("MaxAttempts = 1");
    const shrinkToken = boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" });
    assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", shrinkToken);

    guard.setConstants("MaxAttempts = 3");
    const needed = boundsToken(guard, { MaxAttempts: "3", UseKey: "TRUE" });
    assert.equal(new Set([shrinkToken, needed, guard.propertyToken()]).size, 3);
    for (const token of [shrinkToken, ZERO_TOKEN, guard.propertyToken()]) {
      const run = guard.record({ token });
      assert.equal(run.started, false);
      assert.match(run.output, new RegExp(needed));
      if (covered) {
        assert.equal(run.exit, 3, run.output);
        assert.equal(run.result, null);
      } else assertBoundsBlocked(run, "MaxAttempts 2 -> 3", needed);
    }
    assert.ok(guard.results().every((r) => !("bounds_approval" in r)));
  });
}

for (const [baseline, finds] of [["pass", "nothing"], ["failed", "violation"]]) {
  test(`P-11.1 after a ${baseline} attempt, changed constants are blocked with their token when the covered code changed too`, () => {
    const guard = makeGuard({ covered: true });
    guard.setConstants("MaxAttempts = 2");
    assertRecorded(guard.record({ finds }), baseline);

    guard.changeCoveredCode();
    const driftOnly = guard.record();
    assert.equal(driftOnly.exit, 4, driftOnly.output);
    assert.equal(driftOnly.result.outcome, "stale");

    guard.setConstants("MaxAttempts = 1");
    const token = boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" });
    assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", token);

    const approved = guard.record({ token });
    assert.equal(approved.result.outcome, "stale", approved.output);
    assert.equal(approved.started, false);
  });
}

const COMMENTED_HEADERS = {
  "a comment that ends on the header": "(* notes\nCONSTRAINT *) CONSTANTS\n",
  "a comment that ends on the header after a second opener": "(* notes\nCONSTRAINT Old (* MaxAttempts = 9 *) *) CONSTANTS\n",
  "a comment that holds a whole CONSTANTS section": "(*\nCONSTANTS\n  MaxAttempts = 9\n  Extra = 1\n*)\nCONSTANTS\n",
};
for (const [layout, header] of Object.entries(COMMENTED_HEADERS)) {
  const withHeader = (maxAttempts) => `${header}  UseKey = TRUE\n  MaxAttempts = ${maxAttempts}\n`;

  test(`P-11.1 ${layout} does not hide a changed constant`, () => {
    const guard = makeGuard({ covered: false });
    guard.writeConfigs(withHeader(2));
    assertRecorded(guard.record(), "pass");
    guard.writeConfigs(withHeader(3));
    assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 3", boundsToken(guard, { MaxAttempts: "3", UseKey: "TRUE" }));
  });

  test(`P-11.3 ${layout} is no change of the constants`, () => {
    const guard = makeGuard({ covered: false });
    guard.setConstants("MaxAttempts = 2");
    assertRecorded(guard.record(), "pass");
    guard.writeConfigs(withHeader(2));
    assertRecorded(guard.record(), "pass");
    guard.setConstants("MaxAttempts = 2");
    assertRecorded(guard.record(), "pass");
  });
}

const HIDDEN_CHANGES = {
  "behind a nested comment that holds the old value": (maxAttempts) =>
    `CONSTANTS\n  UseKey = TRUE\n  MaxAttempts = ${maxAttempts}\nCHECK_DEADLOCK TRUE\n(* (* *)\nCONSTANT MaxAttempts = 2\nCHECK_DEADLOCK *)\n`,
  "after a line comment that ends in a lone carriage return": (maxAttempts) =>
    `\\* bounds\rCONSTANTS\r  UseKey = TRUE\r  MaxAttempts = ${maxAttempts}\r`,
  "under a CONSTANTS keyword that follows the value of the directive before it": (maxAttempts) =>
    `CHECK_DEADLOCK\nTRUE CONSTANTS\n  UseKey = TRUE\n  MaxAttempts = ${maxAttempts}\n`,
};
for (const [place, constantsText] of Object.entries(HIDDEN_CHANGES)) {
  test(`P-11.1 a constant changed ${place} is blocked`, () => {
    const guard = makeGuard({ covered: false });
    guard.writeConfigs(constantsText(2));
    assertRecorded(guard.record(), "pass");
    guard.writeConfigs(constantsText(1));
    assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" }));
  });
}

test("P-11.2 the token also approves a property changed at the same time, under the property's own token", () => {
  const guard = makeGuard({ covered: true });
  guard.setConstants("MaxAttempts = 2");
  assertRecorded(guard.record(), "pass");
  guard.setConstants("MaxAttempts = 1");
  const beforePropertyChange = boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" });
  guard.changePropertyText();
  const token = boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" });
  const blocked = guard.record();
  assert.equal(blocked.exit, 2, blocked.output);
  assert.equal(blocked.started, false, "the checker must not be started");
  assert.equal(blocked.result.outcome, "blocked");
  assert.equal(
    blocked.result.reason,
    `property changed; not approved: the description; bounds changed; not approved: MaxAttempts 2 -> 1 (approve with --approve-property ${token} --go "<the operator's words>")`,
  );
  assert.equal("bounds_approval" in blocked.result, false);
  assert.equal(guard.record({ token: beforePropertyChange }).exit, 3);

  const approved = guard.record({ token });
  assertRecorded(approved, "pass");
  assert.equal(approved.result.bounds_approval.token, token);
  assert.equal(approved.result.property_approval.token, guard.propertyToken());
  assertRecorded(guard.record(), "pass");
});

test("P-11.2 a property changed alone keeps its own reason and token", () => {
  const guard = makeGuard({ covered: true });
  guard.setConstants("MaxAttempts = 2");
  assertRecorded(guard.record(), "pass");
  guard.changePropertyText();
  const blocked = guard.record();
  assert.equal(blocked.started, false);
  assert.equal(blocked.result.reason, `property changed; not approved: the description (approve with --approve-property ${guard.propertyToken()} --go "<the operator's words>")`);
  const approved = guard.record({ token: guard.propertyToken() });
  assertRecorded(approved, "pass");
  assert.equal("bounds_approval" in approved.result, false);
});

function writeEarlierAttempt(guard, overrides = {}) {
  const attempt = "20261215T025039Z-001";
  const head = "144cb99f46de8201fc7c3b0e0b13315a5844dc0e";
  fs.mkdirSync(path.join(guard.entryDir, attempt), { recursive: true });
  fs.writeFileSync(path.join(guard.entryDir, attempt, "result.json"), JSON.stringify({
    schema_version: 1,
    entry: "KI-1",
    slug: "demo",
    attempt,
    date: "2026-12-14",
    outcome: "pass",
    reason: "",
    fix_slug: "demo-ki-1",
    bound_by: "build",
    repos: [{ alias: null, path: "/repo", build_head: head, head, specs_changes: [], dirty_outside_specs: false }],
    model: [],
    model_digest: "98e6e6560302e12fa75e63ff76578ba38ee8093171cc52f5a58e8aaa38463795",
    configs: {},
    coverage: null,
    checker: { mode: "local", jar_sha256: PINNED_JAR_SHA256, pinned: true, tla2tools: "1.7.4", runtime: "openjdk version \"27.0.1.1\" 2026-11-17" },
    property: { sha256: "0".repeat(64), sentence: "A rule.", rules: [] },
    rule_text: [`AtMostOneCharge: ${RULE}`],
    bounds: ["CONSTANTS", "NF = 4", "MaxSeq = 5", "Sizes = {1, 2}", "UseKey = TRUE"],
    negative_controls: [{ rule: "AtMostOneCharge", config: "Broken.cfg", constant: "UseKey" }],
    witness: "P-1.1: witness reached in the normal bounds: NewFinding",
    trace: null,
    runner: { status: 0, signal: null },
    evidence_runs: ["normal", "witness", "broken"],
    ...overrides,
  }));
}

const olderAttempt = (guard, bounds, constantsText) =>
  writeEarlierAttempt(guard, { bounds, configs: { "Normal.cfg": guard.commitNormal(constantsText) } });

const KI_2_BOUNDS = ["CONSTANTS", "NF = 4", "MaxSeq = 5", "Sizes = {1, 2}", "UseKey = TRUE"];
const KI_2_CONSTANTS = "CONSTANTS\n  NF = 4\n  MaxSeq = 5\n  Sizes = {1, 2}\n  UseKey = TRUE\n";

test("P-11.3 the same constants in another order and layout as an older attempt are not blocked", () => {
  const guard = makeGuard({ covered: false });
  olderAttempt(guard, KI_2_BOUNDS, KI_2_CONSTANTS);
  guard.writeConfigs("CONSTANT   UseKey=TRUE\nCONSTANTS\n\\* the sizes\n\tSizes = { 1,2 }\n\n  MaxSeq   =   5\nCONSTANT NF = 4\n");
  assertRecorded(guard.record(), "pass");
});

test("P-11.3 an older attempt's constants are still the baseline", () => {
  const guard = makeGuard({ covered: false });
  olderAttempt(guard, KI_2_BOUNDS, KI_2_CONSTANTS);
  guard.setConstants("NF = 3", "MaxSeq = 5", "Sizes = {1, 2}");
  assertBoundsBlocked(guard.record(), "NF 4 -> 3", boundsToken(guard, { MaxSeq: "5", NF: "3", Sizes: "{1,2}", UseKey: "TRUE" }));
});

for (const [place, arrange] of [
  ["behind later commits of it", (guard) => {
    const sha = guard.commitNormal(KI_2_CONSTANTS);
    guard.commitNormal("CONSTANTS\n  NF = 3\n  UseKey = TRUE\n");
    guard.commitNormal("CONSTANTS\n  NF = 2\n  UseKey = TRUE\n");
    return sha;
  }],
  ["in the index", (guard) => guard.stageNormal(KI_2_CONSTANTS)],
]) {
  test(`P-11.3 an older attempt's Normal.cfg is found ${place}`, () => {
    const guard = makeGuard({ covered: false });
    writeEarlierAttempt(guard, { bounds: KI_2_BOUNDS, configs: { "Normal.cfg": arrange(guard) } });
    guard.setConstants("MaxSeq = 5", "NF = 3", "Sizes = {1, 2}");
    assertBoundsBlocked(guard.record(), "NF 4 -> 3", boundsToken(guard, { MaxSeq: "5", NF: "3", Sizes: "{1,2}", UseKey: "TRUE" }));
    guard.setConstants("MaxSeq = 5", "NF = 4", "Sizes = {1, 2}");
    assertRecorded(guard.record(), "pass");
  });
}

test("P-11.3 a Normal.cfg unchanged since an older attempt is not blocked when git does not have it", () => {
  const guard = makeGuard({ covered: false });
  guard.writeConfigs(KI_2_CONSTANTS);
  writeEarlierAttempt(guard, { bounds: KI_2_BOUNDS, configs: { "Normal.cfg": sha256(normalCfg(KI_2_CONSTANTS)) } });
  assertRecorded(guard.record(), "pass");
});

test("P-11.3 an older attempt recorded with the end of a comment on its header keeps its constants", () => {
  const guard = makeGuard({ covered: false });
  const bounds = ["CONSTRAINT *) CONSTANTS", "MaxAttempts = 2", 'Mode = "a *) b"', "UseKey = TRUE"];
  olderAttempt(guard, bounds, `(* notes\n${bounds.join("\n")}\n`);
  guard.setConstants("MaxAttempts = 1", 'Mode = "a *) b"');
  const shrunk = boundsToken(guard, { MaxAttempts: "1", Mode: '"a *) b"', UseKey: "TRUE" });
  assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", shrunk);
  guard.setConstants("MaxAttempts = 2", 'Mode = "a *) b"');
  assertRecorded(guard.record(), "pass");
});

for (const [layout, opener, bounds] of [
  ["the end of a nested comment on its header", "(* notes\n", ["CONSTRAINT Old (* MaxAttempts = 9 *) *) CONSTANTS", "MaxAttempts = 2", "UseKey = TRUE"]],
  ["the ends of two comments on its header", "(* notes (* more\n", ["CONSTRAINT *) MaxAttempts = 9 *) CONSTANTS", "MaxAttempts = 2", "UseKey = TRUE"]],
  ["lone carriage returns in its lines", "", ["CONSTANTS\r  \\* the bounds\r  MaxAttempts = 2\r  UseKey = TRUE"]],
]) {
  test(`P-11.3 an older attempt recorded with ${layout} keeps its constants`, () => {
    const guard = makeGuard({ covered: false });
    olderAttempt(guard, bounds, `${opener}${bounds.join("\n")}\n`);
    guard.setConstants("MaxAttempts = 1");
    assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", boundsToken(guard, { MaxAttempts: "1", UseKey: "TRUE" }));
    guard.setConstants("MaxAttempts = 2");
    assertRecorded(guard.record(), "pass");
  });
}

for (const [layout, bounds, unchanged] of [
  ["a line comment mark", ["\\* retired settings *) CONSTANTS MaxAttempts = 2", "UseKey = TRUE"], ["MaxAttempts = 2"]],
  ["a quote", ['notes " Extra = 9 *) CONSTANTS Mode = "standard"', "UseKey = TRUE", "MaxAttempts = 2"], ["MaxAttempts = 2", 'Mode = "standard"']],
]) {
  test(`P-11.3 unchanged constants run after an older attempt whose first line starts in a comment that holds ${layout}`, () => {
    const guard = makeGuard({ covered: false });
    olderAttempt(guard, bounds, `(*\n${bounds.join("\n")}\n`);
    guard.setConstants(...unchanged);
    assertRecorded(guard.record(), "pass");
  });
}

test("P-11.1 a constant removed since an older attempt whose first line starts in a comment that holds a line comment mark is blocked", () => {
  const guard = makeGuard({ covered: false });
  const bounds = ["\\* retired settings *) CONSTANTS Extra = 1", "UseKey = TRUE", "MaxAttempts = 2"];
  olderAttempt(guard, bounds, `(*\n${bounds.join("\n")}\n`);
  guard.setConstants("MaxAttempts = 2");
  assertBoundsBlocked(guard.record(), "Extra 1 -> (absent)", boundsToken(guard, { MaxAttempts: "2", UseKey: "TRUE" }));
});

const COMMON_BOUNDS = ["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 2"];
const COMMON_CONSTANTS = `${COMMON_BOUNDS.join("\n")}\n`;

for (const [change, tail, bounds, added, summary] of [
  ["removed after a lone carriage return", "\\* bounds\rExtra = 1\n", COMMON_BOUNDS, false, "Extra 1 -> (absent)"],
  ["removed after a nested comment that closes on a second CONSTANTS header", "CHECK_DEADLOCK TRUE\n(* outer (* inner *)\nnotes\n*) CONSTANTS Extra = 1\n", COMMON_BOUNDS, false, "Extra 1 -> (absent)"],
  ["added that stood only in a comment", "CHECK_DEADLOCK TRUE\n(* (* *)\nCONSTANT Extra = 1\nCHECK_DEADLOCK *)\n", [...COMMON_BOUNDS, "CONSTANT Extra = 1"], true, "Extra (absent) -> 1"],
]) {
  test(`P-11.1 a constant ${change} since an older attempt is blocked`, () => {
    const guard = makeGuard({ covered: false });
    olderAttempt(guard, bounds, `${COMMON_CONSTANTS}${tail}`);
    guard.setConstants("MaxAttempts = 2", ...(added ? ["Extra = 1"] : []));
    const constants = { MaxAttempts: "2", UseKey: "TRUE", ...(added ? { Extra: "1" } : {}) };
    assertBoundsBlocked(guard.record(), summary, boundsToken(guard, constants));
  });
}

function assertBlockedUntilApproved(guard) {
  const notFound = "the Normal.cfg of attempt 20261215T025039Z-001 was not found; the constants are now MaxAttempts = 2, UseKey = TRUE";
  guard.setConstants("MaxAttempts = 2");
  const token = boundsToken(guard, { MaxAttempts: "2", UseKey: "TRUE" });
  assertBoundsBlocked(guard.record(), notFound, token);
  assertBoundsBlocked(guard.record({ token: ZERO_TOKEN }), notFound, token);
  assertRecorded(guard.record({ token }), "pass");
  assertRecorded(guard.record(), "pass");
}

const AMBIGUOUS_LINE = "MaxAttempts = 2 \\* was *) Extra = 1";
for (const [doubt, line] of [
  ["that holds other constants when it starts in a comment", AMBIGUOUS_LINE],
  ["whose string may be the end of a comment", 'Mode = "a *) Extra = 1 (* b"'],
  ["that holds other constants when it starts in a nested comment", "old *) Extra = 1 \\* older *) MaxAttempts = 2"],
  ["that no checker accepts in either reading", "*)"],
]) {
  test(`P-11.1 an older attempt's line ${doubt} is blocked until the constants are approved`, () => {
    const guard = makeGuard({ covered: false });
    writeEarlierAttempt(guard, { bounds: ["CONSTANTS", "UseKey = TRUE", line] });
    assertBlockedUntilApproved(guard);
  });
}

test("P-11.1 an older attempt that recorded two values of a constant is blocked until the constants are approved", () => {
  const guard = makeGuard({ covered: false });
  writeEarlierAttempt(guard, { bounds: ["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 1", "CONSTANT MaxAttempts = 2"] });
  assertBlockedUntilApproved(guard);
});

for (const [why, arrange] of [
  ["that git does not have", (guard) => {
    guard.commitNormal("CONSTANTS\n  UseKey = TRUE\n  MaxAttempts = 3\n");
    return { "Normal.cfg": sha256(normalCfg(COMMON_CONSTANTS)) };
  }],
  ["whose object git has lost", (guard) => {
    const sha = guard.commitNormal(COMMON_CONSTANTS);
    guard.loseCommittedNormal();
    return { "Normal.cfg": sha };
  }],
  ["whose sha256 it did not record", (guard) => {
    guard.commitNormal(COMMON_CONSTANTS);
    return {};
  }],
]) {
  test(`P-11.1 an older attempt with a Normal.cfg ${why} is blocked until the constants are approved, though its lines are the same`, () => {
    const guard = makeGuard({ covered: false });
    writeEarlierAttempt(guard, { bounds: COMMON_BOUNDS, configs: arrange(guard) });
    assertBlockedUntilApproved(guard);
  });
}

test("P-11.3 a line of an older attempt is read as it stands in its Normal.cfg, in the code or in a comment", () => {
  const bounds = ["CONSTANTS", "UseKey = TRUE", AMBIGUOUS_LINE];
  const inCode = makeGuard({ covered: false });
  olderAttempt(inCode, bounds, `${bounds.join("\n")}\n`);
  inCode.setConstants("MaxAttempts = 2");
  assertRecorded(inCode.record(), "pass");

  const inComment = makeGuard({ covered: false });
  olderAttempt(inComment, bounds, `CONSTANTS\nUseKey = TRUE\n(*\n${AMBIGUOUS_LINE}\n`);
  inComment.setConstants("MaxAttempts = 2");
  assertBoundsBlocked(inComment.record(), "Extra 1 -> (absent), MaxAttempts (absent) -> 2", boundsToken(inComment, { MaxAttempts: "2", UseKey: "TRUE" }));
});

test("P-11.3 a string constant that holds comment marks is no doubt about an attempt recorded without comments", () => {
  const guard = makeGuard({ covered: false });
  guard.setConstants('Mode = "a *) Extra = 1 (* b"', "MaxAttempts = 2");
  assertRecorded(guard.record(), "pass");
  assertRecorded(guard.record(), "pass");
});

for (const [why, overrides] of [
  ["custom mode", { checker: { mode: "custom", jar_sha256: null, pinned: true } }],
  ["an unpinned checker", { checker: { mode: "local", jar_sha256: "a".repeat(64), pinned: false } }],
  ["a blocked outcome", { outcome: "blocked", reason: "NOT CHECKED" }],
  ["no recorded bounds", { bounds: undefined }],
]) {
  test(`P-11.3 an earlier attempt with ${why} is no baseline`, () => {
    const guard = makeGuard({ covered: false });
    writeEarlierAttempt(guard, overrides);
    guard.setConstants("MaxAttempts = 1");
    assertRecorded(guard.record(), "pass");
  });
}

test("P-11.1 spaces and comment openers inside a string constant belong to its value", () => {
  const guard = makeGuard({ covered: false });
  guard.setConstants('Mode = "a (* b"', "MaxAttempts = 2");
  assertRecorded(guard.record(), "pass");
  guard.setConstants('Mode = "a (* b"', "MaxAttempts = 1");
  const shrunk = boundsToken(guard, { MaxAttempts: "1", Mode: '"a (* b"', UseKey: "TRUE" });
  assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", shrunk);
  guard.setConstants('Mode = "a (*  b"', "MaxAttempts = 2");
  const respaced = boundsToken(guard, { MaxAttempts: "2", Mode: '"a (*  b"', UseKey: "TRUE" });
  assertBoundsBlocked(guard.record(), 'Mode "a (* b" -> "a (*  b"', respaced);
});

const UNLINTED_HEADER = "CHECK_DEADLOCK\nTRUE CONSTANTS\nUseKey = TRUE\n";

for (const [place, neighbour, name, value] of [
  ["a string", 'Mode = "standard"', "Mode", '"standard"'],
  ["a set", "Sizes = {1}", "Sizes", "{1}"],
]) {
  test(`P-11.1 a constant changed right next to ${place} is blocked under its own name`, () => {
    const guard = makeGuard({ covered: false });
    guard.writeConfigs(`${UNLINTED_HEADER}${neighbour}MaxAttempts = 2\n`);
    assertRecorded(guard.record(), "pass");
    guard.writeConfigs(`${UNLINTED_HEADER}${neighbour}MaxAttempts = 1\n`);
    const token = boundsToken(guard, { MaxAttempts: "1", [name]: value, UseKey: "TRUE" });
    assertBoundsBlocked(guard.record(), "MaxAttempts 2 -> 1", token);
  });
}

function assertUnreadable(run, text) {
  assert.equal(run.exit, 2, run.output);
  assert.equal(run.started, false, "the checker must not be started");
  assert.equal(run.result.outcome, "blocked");
  assert.ok(run.result.reason.startsWith(`the constants of Normal.cfg cannot be read: ${text}; `), run.result.reason);
  assert.match(run.result.reason, /one plain Name = value per line/);
  assert.doesNotMatch(run.output, /--approve-property|[0-9a-f]{64}/);
  assert.equal("bounds_approval" in run.result, false);
  assert.equal("property_approval" in run.result, false);
}

test("P-11.1 a substitution under a CONSTANTS keyword that follows another value is blocked on the first recording", () => {
  const guard = makeGuard({ covered: false });
  for (const limit of ["Limit2", "Limit1"]) {
    guard.writeConfigs(`${UNLINTED_HEADER}MaxAttempts <- ${limit}\n`);
    assertUnreadable(guard.record(), `MaxAttempts <- ${limit}`);
  }
});

test("P-11.4 no token approves constants that cannot be read", () => {
  for (const covered of [true, false]) {
    const guard = makeGuard({ covered });
    guard.setConstants("MaxAttempts = 2");
    assertRecorded(guard.record(), "pass");
    guard.writeConfigs(`${UNLINTED_HEADER}MaxAttempts <- Limit1\n`);
    for (const token of [guard.propertyToken(), boundsToken(guard, { UseKey: "TRUE" }), ZERO_TOKEN]) {
      assertUnreadable(guard.record({ token }), "MaxAttempts <- Limit1");
    }
  }
});

test("P-11.1 constants that cannot be read are blocked when the covered code changed too", () => {
  const guard = makeGuard({ covered: true });
  guard.changeCoveredCode();
  guard.writeConfigs(`${UNLINTED_HEADER}MaxAttempts <- Limit1\n`);
  assertUnreadable(guard.record(), "MaxAttempts <- Limit1");
});

test("P-11.1 an older attempt whose constants cannot be read is blocked until the constants are approved", () => {
  const guard = makeGuard({ covered: false });
  olderAttempt(guard, COMMON_BOUNDS, `${UNLINTED_HEADER}MaxAttempts <- Limit2\n`);
  guard.setConstants("MaxAttempts = 2");
  const token = boundsToken(guard, { MaxAttempts: "2", UseKey: "TRUE" });
  const unknown = "the constants of attempt 20261215T025039Z-001 cannot be read; the constants are now MaxAttempts = 2, UseKey = TRUE";
  assertBoundsBlocked(guard.record(), unknown, token);
  assertRecorded(guard.record({ token }), "pass");
});

const ODD_TEXTS_READ = [
  ['Mode = "a = b"Sizes={ 1 , "x y" }MaxAttempts=2', { MaxAttempts: "2", Mode: '"a = b"', Sizes: '{1,"x y"}' }],
  ["MaxAttempts = -2 Extra = Large", { Extra: "Large", MaxAttempts: "-2" }],
  ["Sizes = {}\n\n\tMaxAttempts\t=\t2", { MaxAttempts: "2", Sizes: "{}" }],
  ['Mode = "CONSTANT Extra = 1"\nCONSTANT MaxAttempts = 2', { MaxAttempts: "2", Mode: '"CONSTANT Extra = 1"' }],
  ["MaxAttempts = 2(* was 3 *)Extra = 1", { Extra: "1", MaxAttempts: "2" }],
  ["MaxAttempts = 2 TYPE Extra = 1", { MaxAttempts: "2" }],
  ["MaxAttempts = 2 TYPE_CONSTRAINT Extra = 1", { MaxAttempts: "2" }],
];
const ODD_TEXTS_UNREAD = [
  ["MaxAttempts <- [Checkout]Limit2"],
  ["MaxAttempts <-[Checkout] Limit2"],
  ["[Checkout] MaxAttempts = 2"],
  ["MaxAttempts = 1 + 1", "+ 1"],
  ["MaxAttempts = 1..2"],
  ["MaxAttempts = 2Extra = 1"],
  ["MaxAttempts = 2, Extra = 1"],
  ["MaxAttempts == 2"],
  ["MaxAttempts = 2\nMaxAttempts = 1", "MaxAttempts = 1 (MaxAttempts is bound twice)"],
  ["MaxAttempts = 2\nCONSTANT UseKey = FALSE", "UseKey = FALSE (UseKey is bound twice)"],
  ["MaxAttempts"],
  ["MaxAttempts =\n2", "MaxAttempts ="],
  ["MaxAttempts = CONSTANT Extra = 1", "MaxAttempts ="],
  ["MaxAttempts\u00a0= 2"],
  ["WF_Extra = 1"],
  ["MaxAttempts = SF_Extra"],
  ["Sizes = {1 2}"],
  ["Sizes = {1, {2}}"],
  ["Sizes = {1, 2"],
  ['Mode = "standard\nMaxAttempts = 2\nOther = "x"', 'Mode = "standard'],
  ['Mode = "a\\"MaxAttempts = 2"'],
  ['Mode = "{1}"'],
  ['Mode = "\ufffd"'],
];
test("P-11.1 every token of an odd constants text is read exactly or blocks the attempt", () => {
  for (const [text, constants] of ODD_TEXTS_READ) {
    const guard = makeGuard({ covered: false });
    writeEarlierAttempt(guard);
    guard.writeConfigs(`${UNLINTED_HEADER}${text}\n`);
    const all = { ...constants, UseKey: "TRUE" };
    const now = Object.entries(all).map(([name, value]) => `${name} = ${value}`).join(", ");
    const summary = `the Normal.cfg of attempt 20261215T025039Z-001 was not found; the constants are now ${now}`;
    assertBoundsBlocked(guard.record(), summary, boundsToken(guard, all));
  }
  for (const [text, named = text] of ODD_TEXTS_UNREAD) {
    const guard = makeGuard({ covered: false });
    guard.writeConfigs(`${UNLINTED_HEADER}${text}\n`);
    assertUnreadable(guard.record(), named);
  }
});
