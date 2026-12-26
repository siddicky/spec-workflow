import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-rule-");
after(env.cleanup);

const GUARD_RECORD = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-record.mjs");
const TLC_FIXTURE = path.join(TRACKER_ROOT, "test", "fixtures", "tlc", "checkout");
const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const RULE = "AtMostOneCharge == charges <= 1";
const WEAK_RULE = "AtMostOneCharge == charges <= 2";
const RULE_WEAKENED_AFTER_BLANK_LINE = `${RULE}\n\n  \\/ charges <= 2`;
const ruleWithColumnZeroLet = (limit) => `AtMostOneCharge == LET\nLimit == ${limit}\n                   IN charges <= Limit`;
const ruleWithFieldNamedIn = (limit) => `AtMostOneCharge == LET\nNamed == [IN |-> 0].IN\nLimit == ${limit}\n  IN charges <= Limit + Named`;
const ruleWithDefinitionInString = (limit) => `AtMostOneCharge ==\nNamed(")==") /\\ charges <= ${limit}`;
const ruleAfterCarriageReturn = (limit) =>
  `AtMostOneCharge ==\n  (charges <= 0\n\\* another allowed charge\r    \\/ charges <= ${limit})`;
const ruleAfterNamesake = (before) => (limit) => `${before}\nAtMostOneCharge == charges <= ${limit}`;
const ZERO_TOKEN = "0".repeat(64);
const RULES_FILE_CHANGED = "the text of Rules.tla changed since an attempt recorded without full hashes";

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

function run(args, childEnv) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: childEnv });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (exit) => resolve({ exit, output }));
  });
}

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
  const resultFile = (attempt) => path.join(entryDir, attempt, "result.json");
  const readModel = (file) => fs.readFileSync(path.join(modelDir, file), "utf8");
  const edit = (file, from, to) => {
    const text = readModel(file);
    assert.equal(text.split(from).length, 2, `${file} does not hold once: ${from}`);
    fs.writeFileSync(path.join(modelDir, file), text.replace(from, () => to));
  };
  let ruleText = RULE;
  return {
    readModel,
    edit,
    setRule(text) {
      edit("Rules.tla", `${ruleText}\n\n\\* A timeout`, `${text}\n\n\\* A timeout`);
      ruleText = text;
    },
    setMaxAttempts(value) {
      for (const file of ["Normal.cfg", "Broken.cfg"]) edit(file, "MaxAttempts = 2", `MaxAttempts = ${value}`);
    },
    changeCoveredCode() {
      fs.writeFileSync(path.join(repo.dir, "src", "a.mjs"), "export const alpha = 2;\n");
      repo.git("add", "src/a.mjs");
      repo.git("commit", "-qm", "Change the covered code");
    },
    restoreCoveredCode() {
      repo.git("revert", "--no-edit", "HEAD");
    },
    token: () => tokenOver(sha256(readModel("Property.md")), [["AtMostOneCharge", sha256(ruleText)]]),
    rewriteLatest(change) {
      const file = resultFile(attempts().at(-1));
      const result = JSON.parse(fs.readFileSync(file, "utf8"));
      change(result);
      fs.writeFileSync(file, JSON.stringify(result));
    },
    async record({ token, finds = "nothing" } = {}) {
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
      if (token) args.push("--approve-property", token);
      const { exit, output } = await run(args, childEnv);
      const added = attempts().filter((a) => !before.includes(a));
      assert.ok(added.length <= 1);
      const checkerFiles = ["runner.stdout", "runner.json", "tlc"];
      return {
        exit,
        output,
        started: fs.existsSync(checkerLog),
        keptCheckerOutput: added.some((a) => checkerFiles.some((f) => fs.existsSync(path.join(entryDir, a, f)))),
        result: added.length ? JSON.parse(fs.readFileSync(resultFile(added[0]), "utf8")) : null,
      };
    },
  };
}

function assertDecided(recorded, outcome = "pass") {
  assert.equal(recorded.result?.outcome, outcome, recorded.output);
  assert.equal(recorded.started, true);
}

function assertCheckerNotRun(recorded) {
  assert.equal(recorded.started, false, "the checker must not be started");
  assert.equal(recorded.keptCheckerOutput, false, "no checker output may be left");
}

function assertBlocked(recorded, reason) {
  assertCheckerNotRun(recorded);
  assert.equal(recorded.exit, 2, recorded.output);
  assert.equal(recorded.result.outcome, "blocked");
  assert.equal(recorded.result.reason, reason);
  assert.equal("property_approval" in recorded.result, false);
}

function assertRefused(recorded, token) {
  assertCheckerNotRun(recorded);
  assert.equal(recorded.exit, 3, recorded.output);
  assert.equal(recorded.result, null);
  assert.ok(recorded.output.includes(token), recorded.output);
}

const propertyChanged = (what, token) => `property changed; not approved: ${what} (approve with --approve-property ${token})`;
const assertRuleBlocked = (recorded, guard) => assertBlocked(recorded, propertyChanged("AtMostOneCharge", guard.token()));

const withoutFullHashes = (result) => {
  for (const rule of result.property.rules) delete rule.full_definition_sha256;
  delete result.property_approval;
};

const changeDescription = (guard) => guard.edit("Property.md", "at most one charge", "at most two charges");
const CHANGES = {
  "a weakened rule": ["AtMostOneCharge", (guard) => guard.setRule(WEAK_RULE)],
  "a rule weakened after a blank line": ["AtMostOneCharge", (guard) => guard.setRule(RULE_WEAKENED_AFTER_BLANK_LINE)],
  "a changed description": ["the description", changeDescription],
  "a changed description and a weakened rule": ["the description, AtMostOneCharge", (guard) => {
    changeDescription(guard);
    guard.setRule(WEAK_RULE);
  }],
};

const LAYOUTS = {
  "in a LET binding at column 0": ruleWithColumnZeroLet,
  "in a LET binding at column 0 after a record field named IN": ruleWithFieldNamedIn,
  "after a string that holds a definition sign": ruleWithDefinitionInString,
  "after a line comment that ends in a lone carriage return": ruleAfterCarriageReturn,
  "after a LET binding of the same name": ruleAfterNamesake("Other == LET\nAtMostOneCharge == 0\n  IN AtMostOneCharge"),
  "after a nested module with a rule of the same name": ruleAfterNamesake("---- MODULE Inner ----\nAtMostOneCharge == TRUE\n===="),
};

describe("the baseline of the rules", { concurrency: 4 }, () => {
  for (const covered of [true, false]) {
    const kind = covered ? "with Coverage.json" : "without Coverage.json";

    for (const [change, [what, apply]] of Object.entries(CHANGES)) {
      test(`P-10.1 after a failed first attempt ${change} is blocked (${kind})`, async () => {
        const guard = makeGuard({ covered });
        assertDecided(await guard.record({ finds: "violation" }), "failed");
        apply(guard);
        const reason = propertyChanged(what, guard.token());
        assertBlocked(await guard.record(), reason);

        const wrong = await guard.record({ token: ZERO_TOKEN });
        if (covered) assertRefused(wrong, guard.token());
        else assertBlocked(wrong, reason);
      });
    }

    for (const [place, ruleWithLimit] of Object.entries(LAYOUTS)) {
      test(`P-10.1 after a failed first attempt a rule weakened ${place} is blocked (${kind})`, async () => {
        const guard = makeGuard({ covered });
        guard.setRule(ruleWithLimit(1));
        assertDecided(await guard.record({ finds: "violation" }), "failed");
        guard.setRule(ruleWithLimit(2));
        const blocked = await guard.record();
        const [token] = blocked.result.reason.match(/[0-9a-f]{64}/) ?? [];
        assertBlocked(blocked, propertyChanged("AtMostOneCharge", token));
        const approved = await guard.record({ token });
        assertDecided(approved);
        assert.equal(approved.result.property_approval.token, token);
      });
    }

    test(`P-10.1 a copy of the rule above the module header does not hide a weakened rule (${kind})`, async () => {
      const guard = makeGuard({ covered });
      const header = "------------------------------ MODULE Rules";
      guard.edit("Rules.tla", header, `AtMostOneCharge == charges <= 0\n${header}`);
      assertDecided(await guard.record({ finds: "violation" }), "failed");
      guard.setRule(WEAK_RULE);
      assertRuleBlocked(await guard.record(), guard);
    });

    test(`P-10.1 a wrong token does not start the checker when nothing changed (${kind})`, async () => {
      const guard = makeGuard({ covered });
      const assertStopped = (wrong) => {
        if (covered) return assertRefused(wrong, guard.token());
        assertCheckerNotRun(wrong);
        assert.equal(wrong.result.outcome, "blocked");
        return assert.ok(wrong.result.reason.includes(guard.token()), wrong.output);
      };
      assertStopped(await guard.record({ token: ZERO_TOKEN }));
      assertDecided(await guard.record());
      assertStopped(await guard.record({ token: ZERO_TOKEN }));
    });

    test(`P-10.2 the token runs the recording and its rules become the baseline (${kind})`, async () => {
      const guard = makeGuard({ covered });
      assertDecided(await guard.record({ finds: "violation" }), "failed");
      guard.setRule(WEAK_RULE);
      const token = guard.token();
      assertRuleBlocked(await guard.record(), guard);

      const approved = await guard.record({ token });
      assertDecided(approved);
      assert.equal(approved.result.property_approval.token, token);
      assert.deepEqual(approved.result.property_approval.rules, [{ name: "AtMostOneCharge", definition_sha256: sha256(WEAK_RULE) }]);
      assert.equal(approved.result.property.rules[0].full_definition_sha256, sha256(WEAK_RULE));

      const again = await guard.record();
      assertDecided(again);
      assert.equal("property_approval" in again.result, false);

      guard.setRule(RULE);
      assertRuleBlocked(await guard.record(), guard);
    });

    test(`P-10.3 an attempt with only the shorter hashes is unchanged only while Rules.tla is the same file (${kind})`, async () => {
      const guard = makeGuard({ covered });
      assertDecided(await guard.record());
      guard.rewriteLatest(withoutFullHashes);
      guard.setRule(RULE_WEAKENED_AFTER_BLANK_LINE);
      assertBlocked(await guard.record(), propertyChanged(RULES_FILE_CHANGED, guard.token()));
      guard.setRule(WEAK_RULE);
      assertRuleBlocked(await guard.record(), guard);
      guard.setRule(RULE);
      assertDecided(await guard.record());
    });

    test(`P-10.3 an attempt with the full hashes and no approval needs no token for the same rules (${kind})`, async () => {
      const guard = makeGuard({ covered });
      const first = await guard.record();
      assertDecided(first);
      assert.equal("property_approval" in first.result, false);
      assert.equal(first.result.property.rules[0].full_definition_sha256, sha256(RULE));
      guard.edit("Rules.tla", "(* The promise and", "(* The rule and");
      assertDecided(await guard.record());
    });

    test(`KI-3 a comment changed since an attempt without full hashes asks once (${kind})`, async () => {
      const guard = makeGuard({ covered });
      assertDecided(await guard.record());
      guard.rewriteLatest(withoutFullHashes);
      guard.edit("Rules.tla", "(* The promise and", "(* The rule and");
      assertBlocked(await guard.record(), propertyChanged(RULES_FILE_CHANGED, guard.token()));
      assertDecided(await guard.record({ token: guard.token() }));
      guard.edit("Rules.tla", "(* The rule and", "(* The promise and");
      assertDecided(await guard.record());
    });

    test(`P-10.5 a rule decided later without an approval is the baseline, not the rule approved before (${kind})`, async () => {
      const guard = makeGuard({ covered });
      assertDecided(await guard.record({ token: guard.token() }));
      guard.setRule(WEAK_RULE);
      assertDecided(await guard.record({ token: guard.token() }));
      guard.rewriteLatest((result) => { delete result.property_approval; });

      assertDecided(await guard.record());
      guard.setRule(RULE);
      assertRuleBlocked(await guard.record(), guard);
    });

    test(`AC-10.E1 rules and bounds changed at once give one reason that names both, with one token (${kind})`, async () => {
      const guard = makeGuard({ covered });
      assertDecided(await guard.record());
      guard.setRule(WEAK_RULE);
      guard.setMaxAttempts(1);
      const token = tokenOver(guard.token(), [["MaxAttempts", "1"], ["UseKey", "TRUE"]]);
      const blocked = await guard.record();
      const { reason } = blocked.result;
      assertBlocked(blocked, reason);
      for (const part of ["property changed", "AtMostOneCharge", "bounds changed", "MaxAttempts 2 -> 1"]) assert.ok(reason.includes(part), reason);
      assert.deepEqual(reason.match(/[0-9a-f]{64}/g), [token]);

      const propertyOnly = await guard.record({ token: guard.token() });
      if (covered) assertRefused(propertyOnly, token);
      else assertBlocked(propertyOnly, reason);

      const approved = await guard.record({ token });
      assertDecided(approved);
      assert.equal(approved.result.bounds_approval.token, token);
      assert.equal(approved.result.property_approval.token, guard.token());
      assertDecided(await guard.record());
    });

    test(`AC-10.E1 an added and a removed rule are named (${kind})`, async () => {
      const guard = makeGuard({ covered });
      assertDecided(await guard.record());
      guard.edit("Rules.tla", `${RULE}\n`, `${RULE}\nAtMostTwoCharges == charges <= 2\n`);
      guard.edit("Property.md", "Rules: AtMostOneCharge", "Rules: AtMostTwoCharges");
      for (const file of ["Normal.cfg", "Broken.cfg"]) guard.edit(file, "INVARIANT AtMostOneCharge", "INVARIANT AtMostTwoCharges");
      const token = tokenOver(sha256(guard.readModel("Property.md")), [["AtMostTwoCharges", sha256("AtMostTwoCharges == charges <= 2")]]);
      assertBlocked(await guard.record(), propertyChanged("the description, AtMostOneCharge, AtMostTwoCharges", token));
    });
  }

  const NO_BASELINE = {
    "a blocked": (result) => Object.assign(result, { outcome: "blocked", reason: "NOT CHECKED" }),
    "a stale": (result) => Object.assign(result, { outcome: "stale", reason: "covered code changed" }),
    "a custom-checker": (result) => { result.checker.mode = "custom"; },
    "an unpinned": (result) => { result.checker.pinned = false; },
    "an unreadable": (result) => { delete result.outcome; },
    "a rule-less": (result) => { result.property.rules = []; },
  };
  for (const [kind, change] of Object.entries(NO_BASELINE)) {
    test(`P-10.4 ${kind} attempt with a weakened and approved rule sets no baseline`, async () => {
      const guard = makeGuard({ covered: false });
      assertDecided(await guard.record());
      guard.setRule(WEAK_RULE);
      const token = guard.token();
      assertDecided(await guard.record({ token }));
      guard.rewriteLatest(change);

      assertRuleBlocked(await guard.record(), guard);
      assertDecided(await guard.record({ token }));
    });
  }

  test("P-10.4 an approval given with a stale recording has to be given again, and a missing one comes before drift", async () => {
    const guard = makeGuard({ covered: true });
    assertDecided(await guard.record());
    guard.setRule(WEAK_RULE);
    guard.changeCoveredCode();
    const token = guard.token();
    assertRuleBlocked(await guard.record(), guard);

    const stale = await guard.record({ token });
    assertCheckerNotRun(stale);
    assert.equal(stale.result.outcome, "stale", stale.output);
    assert.equal(stale.result.property_approval.token, token);

    guard.restoreCoveredCode();
    assertRuleBlocked(await guard.record(), guard);
    assertDecided(await guard.record({ token }));
  });
});
