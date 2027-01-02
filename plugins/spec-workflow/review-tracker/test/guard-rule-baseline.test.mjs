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
const ZERO_TOKEN = "0".repeat(64);
const RULES_TEXT = "the text of Rules.tla";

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
    useCrlf() {
      fs.writeFileSync(path.join(modelDir, "Rules.tla"), readModel("Rules.tla").replaceAll("\n", "\r\n"));
    },
    replaceRulesByte(from, to) {
      const bytes = fs.readFileSync(path.join(modelDir, "Rules.tla"));
      const at = bytes.indexOf(from);
      assert.ok(at >= 0, `Rules.tla does not hold the byte ${from}`);
      bytes[at] = to;
      fs.writeFileSync(path.join(modelDir, "Rules.tla"), bytes);
    },
    writeModel: (file, text) => fs.writeFileSync(path.join(modelDir, file), text),
    rulesSha256: () => sha256(fs.readFileSync(path.join(modelDir, "Rules.tla"))),
    token(rule = "AtMostOneCharge") {
      return tokenOver(sha256(readModel("Property.md")), [[rule, this.rulesSha256()]]);
    },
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
      if (token) args.push("--approve-property", token, "--go", "Approved");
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

const propertyChanged = (what, token) => `property changed; not approved: ${what} (approve with --approve-property ${token} --go "<the operator's words>")`;
const assertRuleBlocked = (recorded, guard) => assertBlocked(recorded, propertyChanged("AtMostOneCharge", guard.token()));
const assertTextBlocked = (recorded, guard) => assertBlocked(recorded, propertyChanged(RULES_TEXT, guard.token()));

const withoutFullHashes = (result) => {
  for (const rule of result.property.rules) {
    delete rule.full_definition_sha256;
    delete rule.full_definition_covers;
  }
  delete result.property_approval;
};
const withFullHashesOfTheRuleOnly = (result) => {
  for (const rule of result.property.rules) Object.assign(rule, { full_definition_sha256: sha256(RULE), full_definition_covers: "rule" });
};
const withFullHashesOfAnotherCut = (result) => {
  for (const rule of result.property.rules) {
    rule.full_definition_sha256 = sha256("another cut of the rule");
    delete rule.full_definition_covers;
  }
};
const OLDER_RECORDS = {
  "with only the shorter hashes": withoutFullHashes,
  "with full hashes of the rule's own lines": withFullHashesOfTheRuleOnly,
  "with full hashes that do not say what they cover": withFullHashesOfAnotherCut,
};
const RECORDS_WITHOUT_RULES_SHA256 = {
  "no model files": (result) => { delete result.model; },
  "no Rules.tla among its model files": (result) => { result.model = result.model.filter((file) => file.path !== "Rules.tla"); },
  "no sha256 for Rules.tla": (result) => { delete result.model.find((file) => file.path === "Rules.tla").sha256; },
};

const changeDescription = (guard) => guard.edit("Property.md", "at most one charge", "at most two charges");
const CHANGES = {
  "a weakened rule": ["AtMostOneCharge", (guard) => guard.setRule(WEAK_RULE)],
  "a rule weakened after a blank line": [RULES_TEXT, (guard) => guard.setRule(RULE_WEAKENED_AFTER_BLANK_LINE)],
  "a changed description": ["the description", changeDescription],
  "a changed description and a weakened rule": ["the description, AtMostOneCharge", (guard) => {
    changeDescription(guard);
    guard.setRule(WEAK_RULE);
  }],
};

const ruleAfter = (before) => (limit) => `${before}\nAtMostOneCharge == charges <= ${limit}`;
const LAYOUTS = {
  "in a LET binding at column 0": (limit) => `AtMostOneCharge == LET\nLimit == ${limit}\n                   IN charges <= Limit`,
  "in a LET binding at column 0 after a record field named IN": (limit) =>
    `AtMostOneCharge == LET\nNamed == [IN |-> 0].IN\nLimit == ${limit}\n  IN charges <= Limit + Named`,
  "in a LET binding at column 0 after a membership operator without a space": (limit) =>
    `AtMostOneCharge == charges \\inLET\nLimit == ${limit}\n                 IN 0..Limit`,
  "in a LET binding at column 0 after a range operator without a space": (limit) =>
    `AtMostOneCharge == charges \\in 0..LET\nLimit == ${limit}\n                 IN Limit`,
  "in a LET inside a call at column 0": (limit) => `AtMostOneCharge == charges <=\nF(LET Limit(x) == ${limit} IN Limit(0))`,
  "in a LET inside an ELSE at column 0": (limit) =>
    `AtMostOneCharge == charges <= IF FALSE THEN 0\nELSE (LET Limit(x) == ${limit} IN Limit(0))`,
  "in a record field named LOCAL at column 0": (limit) => `AtMostOneCharge ==\n  charges <= [\nLOCAL |-> ${limit}].LOCAL`,
  "after the selection of a field named LOCAL at column 0": (limit) =>
    `AtMostOneCharge == 0 < [LOCAL |-> 1].\nLOCAL /\\ charges <= ${limit}`,
  "in a call at column 0 before another definition on its line": (limit) =>
    `AtMostOneCharge == charges <=\nF(${limit}) Other(x) == x`,
  "in a call at column 0 before the end of the module on its line": (limit) => `AtMostOneCharge == charges <=\nF(${limit}) ====`,
  "after a line comment that ends in a lone carriage return": (limit) =>
    `AtMostOneCharge ==\n  (charges <= 0\n\\* another allowed charge\r    \\/ charges <= ${limit})`,
  "after a LET binding of the same name": ruleAfter("Other == LET\nAtMostOneCharge == 0\n  IN AtMostOneCharge"),
  "after a nested module with a rule of the same name": ruleAfter("---- MODULE Inner ----\nAtMostOneCharge == TRUE\n===="),
  "after two module headers on one line and a nested rule of the same name": ruleAfter(
    "---- MODULE Inner ---- ---- MODULE Deeper ----\nUnused == TRUE\n====\nAtMostOneCharge == TRUE\n====",
  ),
  "in an INSTANCE that defines it after a LET binding of the same name": (limit) =>
    `Other == LET\nAtMostOneCharge == TRUE\n  IN AtMostOneCharge\nINSTANCE Base WITH Limit <- ${limit}`,
};

const READ_DEFINITIONS = {
  "a definition with a value": (limit) => `Limit == ${limit}\n\nAtMostOneCharge == charges <= Limit`,
  "a definition with a parameter": (limit) => `Within(n) == n <= ${limit}\n\nAtMostOneCharge == Within(charges)`,
  "a function definition": (limit) => `Limit[n \\in 0..9] == ${limit}\n\nAtMostOneCharge == charges <= Limit[0]`,
  "a definition through a second one": (limit) =>
    `Limit == ${limit}\n\nWithin(n) == n <= Limit\n\nAtMostOneCharge == Within(charges)`,
  "a definition that stands after it": (limit) => `AtMostOneCharge == charges <= Limit\n\nLimit == ${limit}`,
  "an infix operator": (limit) => `a ++ b == a <= b * ${limit}\n\nAtMostOneCharge == charges ++ 1`,
  "an infix operator in parentheses": (limit) => `a (+) b == a <= b * ${limit}\n\nAtMostOneCharge == charges \\oplus 1`,
  "an infix operator defined across two lines": (limit) => `a ++\nb == a <= b * ${limit}\n\nAtMostOneCharge == charges ++ 1`,
  "a postfix operator": (limit) => `a^# == a <= ${limit}\n\nAtMostOneCharge == charges^#`,
  "a definition named right after a membership operator": (limit) =>
    `Allowed == 0..${limit}\n\nAtMostOneCharge == charges \\inAllowed`,
  "a definition named right after a set difference": (limit) =>
    `Allowed == 0..${limit}\n\nAtMostOneCharge == {charges}\\Allowed = {}`,
  "a definition named as the subscript of an action": (limit) =>
    `Shown == charges <= ${limit}\n\nAtMostOneCharge == [][FALSE]_Shown`,
};

const PLAIN_RULES = {
  "with a value of its own": RULE,
  "with a definition in its own LET": "AtMostOneCharge ==\n  LET Limit == 1\n  IN charges <= Limit",
  "with a word that holds the name of another definition": "AtMostOneCharge == charges <= [NotWitness |-> 1].NotWitness",
  "with a field named LET": "AtMostOneCharge == charges <= [LET |-> 1].LET",
};

const HARMLESS_EDITS = {
  "a changed comment": (guard) => guard.edit("Rules.tla", "(* The promise and", "(* The rule and"),
  "a changed Witness": (guard) => guard.edit("Rules.tla", "attempts >= 2", "attempts >= 1"),
};

const MODULE_HEADER = "------------------------------ MODULE Rules";
const SURROUNDINGS = {
  "a copy of the rule above the module header": [RULES_TEXT, (guard) =>
    guard.edit("Rules.tla", MODULE_HEADER, `AtMostOneCharge == charges <= 0\n${MODULE_HEADER}`)],
  "a comment sign above the module header and a copy of the rule below the module": ["AtMostOneCharge", (guard) => {
    guard.edit("Rules.tla", MODULE_HEADER, `Notes (* on the rules\n${MODULE_HEADER}`);
    guard.edit("Rules.tla", "lateProcessed\n==", 'lateProcessed\nNote == "*)"\n====\n---- MODULE Old ----\nAtMostOneCharge == charges <= 0\n==');
  }],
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
        const token = guard.token();
        assertTextBlocked(await guard.record(), guard);
        const approved = await guard.record({ token });
        assertDecided(approved);
        assert.equal(approved.result.property_approval.token, token);
      });
    }

    test(`P-10.1 after a failed first attempt a rule weakened after a string that holds a definition sign is blocked (${kind})`, async () => {
      const guard = makeGuard({ covered });
      const ruleWithLimit = (limit) => `AtMostOneCharge ==\nNamed(")==") /\\ charges <= ${limit}`;
      guard.setRule(ruleWithLimit(1));
      assertDecided(await guard.record({ finds: "violation" }), "failed");
      guard.setRule(ruleWithLimit(2));
      const token = guard.token();
      assertTextBlocked(await guard.record(), guard);
      const approved = await guard.record({ token });
      assertDecided(approved);
      assert.equal(approved.result.property_approval.token, token);
    });

    for (const [read, rulesWithLimit] of Object.entries(READ_DEFINITIONS)) {
      test(`P-10.1 after a failed first attempt a rule that reads ${read} is blocked when that is widened (${kind})`, async () => {
        const guard = makeGuard({ covered });
        guard.setRule(rulesWithLimit(1));
        const first = await guard.record({ finds: "violation" });
        assertDecided(first, "failed");
        guard.setRule(rulesWithLimit(2));
        const token = guard.token();
        assertTextBlocked(await guard.record(), guard);
        assert.equal(first.result.property.rules[0].full_definition_covers, "file");
        const approved = await guard.record({ token });
        assertDecided(approved);
        assert.equal(approved.result.property_approval.token, token);
        assertDecided(await guard.record());
      });
    }

    test(`P-10.1 after a failed first attempt an EXTENDS that takes the limit from another module is blocked (${kind})`, async () => {
      const guard = makeGuard({ covered });
      guard.writeModel("OriginalLimit.tla", "---- MODULE OriginalLimit ----\nLimit == 1\n====\n");
      guard.writeModel("RelaxedLimit.tla", "---- MODULE RelaxedLimit ----\nLimit == 2\n====\n");
      guard.edit("Rules.tla", "EXTENDS Checkout", "EXTENDS Checkout, OriginalLimit");
      guard.setRule("AtMostOneCharge == charges <= Limit");
      assertDecided(await guard.record({ finds: "violation" }), "failed");
      guard.edit("Rules.tla", "EXTENDS Checkout, OriginalLimit", "EXTENDS Checkout, RelaxedLimit");
      const token = guard.token();
      assertTextBlocked(await guard.record(), guard);
      const approved = await guard.record({ token });
      assertDecided(approved);
      assert.equal(approved.result.property_approval.token, token);
      assertDecided(await guard.record());
    });

    for (const [edit, apply] of Object.entries(HARMLESS_EDITS)) {
      test(`P-10.3 ${edit} in Rules.tla asks once, and not again after it was approved and decided (${kind})`, async () => {
        const guard = makeGuard({ covered });
        assertDecided(await guard.record());
        apply(guard);
        const token = guard.token();
        assertTextBlocked(await guard.record(), guard);
        assertTextBlocked(await guard.record(), guard);
        const approved = await guard.record({ token });
        assertDecided(approved);
        assert.equal(approved.result.property_approval.token, token);
        const again = await guard.record();
        assertDecided(again);
        assert.equal("property_approval" in again.result, false);
      });
    }

    for (const [described, rule] of Object.entries(PLAIN_RULES)) {
      for (const eol of ["LF", "CRLF"]) {
        test(`P-10.3 an unchanged Rules.tla needs no token for a rule ${described} (${eol}, ${kind})`, async () => {
          const guard = makeGuard({ covered });
          if (rule !== RULE) guard.setRule(rule);
          if (eol === "CRLF") guard.useCrlf();
          const first = await guard.record();
          assertDecided(first);
          assert.equal("property_approval" in first.result, false);
          assert.equal(first.result.property.rules[0].full_definition_sha256, guard.rulesSha256());
          assert.equal(first.result.property.rules[0].full_definition_covers, "file");
          const again = await guard.record();
          assertDecided(again);
          assert.equal("property_approval" in again.result, false);
        });
      }
    }

    for (const [described, makeOlder] of Object.entries(OLDER_RECORDS)) {
      test(`P-10.3 an unchanged Rules.tla needs no token against an attempt ${described} (${kind})`, async () => {
        const guard = makeGuard({ covered });
        assertDecided(await guard.record());
        guard.rewriteLatest(makeOlder);
        assertDecided(await guard.record());
      });

      test(`KI-3 a comment changed since an attempt ${described} asks once (${kind})`, async () => {
        const guard = makeGuard({ covered });
        assertDecided(await guard.record());
        guard.rewriteLatest(makeOlder);
        guard.edit("Rules.tla", "(* The promise and", "(* The rule and");
        assertTextBlocked(await guard.record(), guard);
        assertDecided(await guard.record({ token: guard.token() }));
        assertDecided(await guard.record());
      });

      test(`P-10.1 a definition widened since an attempt ${described} is blocked (${kind})`, async () => {
        const guard = makeGuard({ covered });
        const rulesWithLimit = READ_DEFINITIONS["a definition with a value"];
        guard.setRule(rulesWithLimit(1));
        assertDecided(await guard.record({ finds: "violation" }), "failed");
        guard.rewriteLatest(makeOlder);
        guard.setRule(rulesWithLimit(2));
        assertTextBlocked(await guard.record(), guard);
      });
    }

    for (const [missing, remove] of Object.entries(RECORDS_WITHOUT_RULES_SHA256)) {
      test(`P-10.3 an unchanged Rules.tla asks once against an attempt that records ${missing} (${kind})`, async () => {
        const guard = makeGuard({ covered });
        assertDecided(await guard.record());
        guard.rewriteLatest(remove);
        assertTextBlocked(await guard.record(), guard);
        assertDecided(await guard.record({ token: guard.token() }));
        assertDecided(await guard.record());
      });
    }

    for (const [surrounding, [what, addTo]] of Object.entries(SURROUNDINGS)) {
      test(`P-10.1 ${surrounding} does not hide a weakened rule (${kind})`, async () => {
        const guard = makeGuard({ covered });
        addTo(guard);
        assertDecided(await guard.record({ finds: "violation" }), "failed");
        guard.setRule(WEAK_RULE);
        assertBlocked(await guard.record(), propertyChanged(what, guard.token()));
      });
    }

    test(`P-10.1 a changed byte that is not UTF-8 in a rule is blocked (${kind})`, async () => {
      const guard = makeGuard({ covered });
      guard.setRule('AtMostOneCharge == charges <= IF Mark = "?" THEN 1 ELSE 2');
      guard.replaceRulesByte(0x3f, 0xff);
      assertDecided(await guard.record({ finds: "violation" }), "failed");
      guard.replaceRulesByte(0xff, 0xfe);
      assertTextBlocked(await guard.record(), guard);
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
      assert.deepEqual(approved.result.property_approval.rules, [{ name: "AtMostOneCharge", definition_sha256: guard.rulesSha256() }]);
      assert.equal(approved.result.property.rules[0].full_definition_sha256, guard.rulesSha256());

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
      assertTextBlocked(await guard.record(), guard);
      guard.setRule(WEAK_RULE);
      assertRuleBlocked(await guard.record(), guard);
      guard.setRule(RULE);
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
      const token = guard.token("AtMostTwoCharges");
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
