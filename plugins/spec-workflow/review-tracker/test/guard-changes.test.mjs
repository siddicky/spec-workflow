import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-changes-");
after(env.cleanup);

const GUARD_CHANGES = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-changes.mjs");
const [FIRST, SECOND, THIRD, FOURTH, FIFTH] = [1, 2, 3, 4, 5].map((day) => `2026120${day}T000000Z-001`);
const OLDER_HASHES = "Rules.tla changed and the older hashes end at a blank line";
const NOT_COVERED = "Rules.tla changed and the recorded hashes do not cover every definition a rule reads";

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const tokenOver = (description, rules) => sha256(JSON.stringify({
  property: sha256(description),
  rules: Object.entries(rules).map(([name, text]) => [name, sha256(text)]).sort(([a], [b]) => (a < b ? -1 : 1)),
}));

const firstParagraph = (text) => text.split("\n\n")[0];
const HASHES = {
  covering: (text) => ({ definition_sha256: sha256(firstParagraph(text)), full_definition_sha256: sha256(text), full_definition_covers: "rule" }),
  full: (text) => ({ definition_sha256: sha256(firstParagraph(text)), full_definition_sha256: sha256(text) }),
  short: (text) => ({ definition_sha256: sha256(firstParagraph(text)) }),
  onlyFull: (text) => ({ full_definition_sha256: sha256(text), full_definition_covers: "rule" }),
  none: () => ({}),
};

const RULE_A = { Limit: "Limit == charges <= 1" };
const RULE_B = { Limit: "Limit == charges <= 2" };
const DESCRIPTION = "A payment is charged at most once.";
const OTHER_DESCRIPTION = "A payment is charged at most twice.";
const OWN = {};

function attempt({
  rules = RULE_A, description = DESCRIPTION, hashes = "covering", rulesFile = JSON.stringify(rules),
  outcome = "pass", checker = { pinned: true, mode: "local" }, approves = null,
} = {}) {
  return {
    schema_version: 1,
    outcome,
    checker,
    model: [{ path: "Normal.cfg", sha256: sha256("cfg") }, { path: "Rules.tla", sha256: sha256(rulesFile) }],
    property: {
      sha256: sha256(description),
      rules: Object.entries(rules).map(([name, text]) => ({ name, ...HASHES[hashes](text) })),
    },
    ...(approves ? { property_approval: { token: tokenOver(approves.description ?? description, approves.rules ?? rules) } } : {}),
  };
}

const withRules = (rules) => ({ ...attempt(), property: { sha256: sha256(DESCRIPTION), rules } });

let folders = 0;
function makeSpecs(guards) {
  const specsDir = path.join(env.root, `specs-${++folders}`);
  fs.mkdirSync(specsDir);
  for (const [guard, attempts] of Object.entries(guards)) {
    const [slug, id] = guard.split(" ");
    for (const [name, result] of Object.entries(attempts)) {
      const dir = path.join(specsDir, `${slug}.guards.evidence`, id, name);
      fs.mkdirSync(dir, { recursive: true });
      if (result === null) continue;
      fs.writeFileSync(path.join(dir, "result.json"), typeof result === "string" ? result : JSON.stringify(result));
    }
  }
  return specsDir;
}

function run(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [GUARD_CHANGES, ...args], {
    encoding: "utf8",
    env: cleanChildEnv({ HOME: env.home }),
  });
  return { status, stderr, lines: stdout.split("\n").filter(Boolean) };
}

function assertListed(specsDir, lines) {
  assert.deepEqual(run(specsDir), { status: lines.length ? 1 : 0, stderr: "", lines });
}
const assertPair = (earlier, later, lines) => assertListed(makeSpecs({ "demo KI-1": { [FIRST]: earlier, [SECOND]: later } }), lines);
const changed = (what, from = FIRST, to = SECOND) => `demo KI-1: ${from} -> ${to}: changed ${what}`;
const notCompared = (why, name = SECOND) => `demo KI-1 ${name}: cannot be compared: ${why}`;

describe("pairs with changed rules", () => {
  test("P-11.1 only the pair with a changed rule and no approval is listed, across two slugs", () => {
    assertListed(makeSpecs({
      "alpha KI-1": { [FIRST]: attempt(), [SECOND]: attempt() },
      "alpha KI-2": { [FIRST]: attempt(), [SECOND]: attempt({ rules: RULE_B, approves: OWN }) },
      "alpha KI-10": { [FIRST]: attempt({ outcome: "failed" }), [SECOND]: attempt({ rules: RULE_B }) },
      "beta KI-3": { [FIRST]: attempt(), [SECOND]: attempt({ rules: RULE_B, outcome: "failed" }) },
    }), [
      `alpha KI-10: ${FIRST} -> ${SECOND}: changed Limit`,
      `beta KI-3: ${FIRST} -> ${SECOND}: changed Limit`,
    ]);
  });

  for (const approved of [true, false]) {
    test(`P-11.1 attempts that no pinned checker decided are passed over (the last one ${approved ? "approved" : "not approved"})`, () => {
      const specsDir = makeSpecs({
        "demo KI-1": {
          [FIRST]: attempt(),
          [SECOND]: attempt({ rules: RULE_B, outcome: "blocked", approves: OWN }),
          [THIRD]: attempt({ rules: RULE_B, outcome: "stale", approves: OWN }),
          [FOURTH]: attempt({ rules: RULE_B, checker: { pinned: true, mode: "custom" }, approves: OWN }),
          [FIFTH]: attempt({ rules: RULE_B, approves: approved ? OWN : null }),
        },
      });
      assertListed(specsDir, approved ? [] : [changed("Limit", FIRST, FIFTH)]);
    });
  }

  test("P-11.1 the known case, a failed attempt followed by a pass with another rule and description, is listed", () => {
    const outcomeRule = { OneOutcome: "OneOutcome == Cardinality(outcomes) <= 1" };
    assertListed(makeSpecs({
      "messages-v2-ppm KI-11": {
        "20261214T085805Z-001": attempt({
          rules: { NothingStranded: "NothingStranded == stranded = {}", ...outcomeRule }, hashes: "short", outcome: "failed",
        }),
        "20261214T145519Z-001": attempt({
          rules: { NothingStranded: "NothingStranded == stranded \\subseteq late", ...outcomeRule }, hashes: "short", description: OTHER_DESCRIPTION,
        }),
      },
    }), ["messages-v2-ppm KI-11: 20261214T085805Z-001 -> 20261214T145519Z-001: changed the description, NothingStranded"]);
  });

  test("P-11.1 a rule that only one of the two attempts has is named", () => {
    const both = { ...RULE_A, Second: "Second == TRUE" };
    assertPair(attempt(), attempt({ rules: both }), [changed("Second")]);
    assertPair(attempt({ rules: both }), attempt(), [changed("Second")]);
  });

  test("P-11.1 a rule changed after a blank line is listed when both attempts have the full hashes", () => {
    const longer = { Limit: `${RULE_A.Limit}\n\n  \\/ charges <= 2` };
    assertPair(attempt(), attempt({ rules: longer }), [changed("Limit")]);
  });

  test("P-11.1 a rule is listed when it is changed and when it is changed back", () => {
    assertListed(makeSpecs({ "demo KI-1": { [FIRST]: attempt(), [SECOND]: attempt({ rules: RULE_B }), [THIRD]: attempt() } }), [
      changed("Limit"),
      changed("Limit", SECOND, THIRD),
    ]);
  });

  test("P-11.1 a full hash of another cut is no change when Rules.tla is the same file", () => {
    const later = attempt();
    later.property.rules[0].full_definition_sha256 = sha256("the whole file");
    later.property.rules[0].full_definition_covers = "file";
    assertPair(attempt({ hashes: "full" }), later, []);
  });

  test("P-11.1 a rule name with a line break stays on one line", () => {
    assertPair(attempt(), attempt({ rules: { ...RULE_A, "Two\nlines": "x" } }), [changed("Two lines")]);
  });
});

describe("a changed description", () => {
  test("P-11.4 it is listed without an approval of the later rules and description together", () => {
    const otherDescription = (approves) => ({ [FIRST]: attempt(), [SECOND]: attempt({ description: OTHER_DESCRIPTION, approves }) });
    const approvesAnotherRule = { rules: { Limit: "Limit == charges <= 3" } };
    assertListed(makeSpecs({
      "demo KI-1": otherDescription(null),
      "demo KI-2": otherDescription({ description: DESCRIPTION }),
      "demo KI-3": otherDescription(OWN),
      "demo KI-4": { [FIRST]: attempt(), [SECOND]: attempt({ rules: RULE_B, approves: approvesAnotherRule }) },
    }), [
      changed("the description"),
      `demo KI-2: ${FIRST} -> ${SECOND}: changed the description`,
      `demo KI-4: ${FIRST} -> ${SECOND}: changed Limit`,
    ]);
  });
});

describe("attempts that cannot be compared", () => {
  const [ruleEntry] = attempt().property.rules;
  const [otherRuleEntry] = attempt({ rules: RULE_B }).property.rules;
  const UNREADABLE = {
    "text that is not JSON": ["{", "result.json is not an attempt record"],
    "an array for a record": ["[]", "result.json is not an attempt record"],
    "null for a record": ["null", "result.json is not an attempt record"],
    "an unknown outcome": [{ ...attempt(), outcome: "fine" }, "result.json is not an attempt record"],
    "no result.json": [null, "result.json is missing"],
    "no hashes": [attempt({ hashes: "none" }), "rule Limit has no hash"],
    "no rules": [attempt({ rules: {} }), "it has no rules"],
    "rules that are not a list": [withRules("Limit"), "it has no rules"],
    "no property": [{ ...attempt(), property: null }, "it has no sha256 of the description"],
    "a rule without a name": [withRules([{ definition_sha256: sha256("x") }]), "a rule has no name"],
    "a rule that is null": [withRules([null]), "a rule has no name"],
    "the same rule twice": [withRules([ruleEntry, otherRuleEntry]), "it has rule Limit twice"],
    "a hash that is a number": [withRules([{ name: "Limit", definition_sha256: 7 }]), "a hash of rule Limit is not text"],
    "an unknown cover": [
      withRules([{ ...ruleEntry, full_definition_covers: "some" }]),
      "full_definition_covers of rule Limit is neither rule nor file",
    ],
    "no checker": [{ ...attempt(), checker: null }, "it does not say whether its checker was pinned"],
  };
  for (const [what, [result, why]] of Object.entries(UNREADABLE)) {
    test(`P-11.2 an attempt with ${what} is listed and the pair around it is compared`, () => {
      const around = (last) => makeSpecs({ "demo KI-1": { [FIRST]: attempt(), [SECOND]: result, [THIRD]: last } });
      assertListed(around(attempt({ rules: RULE_B })), [notCompared(why), changed("Limit", FIRST, THIRD)]);
      assertListed(around(attempt()), [notCompared(why)]);
    });
  }

  test("P-11.2 a result.json that cannot be read is listed with the error", () => {
    const specsDir = makeSpecs({ "demo KI-1": { [FIRST]: attempt(), [SECOND]: null } });
    fs.mkdirSync(path.join(specsDir, "demo.guards.evidence", "KI-1", SECOND, "result.json"));
    assertListed(specsDir, [notCompared("result.json cannot be read: EISDIR")]);
  });

  test("P-11.2 a single attempt that cannot be read is listed", () => {
    assertListed(makeSpecs({ "demo KI-1": { [FIRST]: "{" } }), [notCompared("result.json is not an attempt record", FIRST)]);
  });

  test("P-11.2 a folder with a result whose name is not an attempt id is listed", () => {
    assertListed(makeSpecs({ "demo KI-1": { [FIRST]: attempt(), "second-try": attempt({ rules: RULE_B }) } }), [
      notCompared("the folder name is not an attempt id", "second-try"),
    ]);
  });

  test("P-11.2 folders that cannot be listed are listed, and other files are passed over", () => {
    const specsDir = makeSpecs({ "demo KI-1": { [FIRST]: attempt() } });
    const evidenceDir = path.join(specsDir, "demo.guards.evidence");
    fs.symlinkSync("gone", path.join(evidenceDir, "KI-2"));
    fs.writeFileSync(path.join(evidenceDir, "KI-3"), "");
    fs.writeFileSync(path.join(evidenceDir, "notes.txt"), "");
    fs.writeFileSync(path.join(specsDir, "demo.md"), "# Demo\n");
    fs.symlinkSync("other.guards.evidence", path.join(specsDir, "other.guards.evidence"));
    assertListed(specsDir, [
      "demo KI-2: cannot be compared: the folder cannot be listed: ENOENT",
      "demo KI-3: cannot be compared: the folder cannot be listed: ENOTDIR",
      "other: cannot be compared: the folder cannot be listed: ELOOP",
    ]);
  });

  test("P-11.2 a pair with no hash in common is listed, and so is its changed description", () => {
    const noHashInCommon = notCompared(`no hash in common with ${FIRST} for Limit`);
    assertPair(attempt({ hashes: "short" }), attempt({ hashes: "onlyFull" }), [noHashInCommon]);
    assertPair(attempt({ hashes: "short" }), attempt({ hashes: "onlyFull", description: OTHER_DESCRIPTION }), [
      changed("the description"),
      noHashInCommon,
    ]);
  });

  for (const [earlier, later] of [["short", "short"], ["short", "covering"], ["covering", "short"]]) {
    test(`P-11.2 equal shorter hashes decide only with the same Rules.tla or an approval (${earlier}, then ${later})`, () => {
      const before = attempt({ hashes: earlier, rulesFile: "one" });
      assertPair(before, attempt({ hashes: later, rulesFile: "two" }), [notCompared(OLDER_HASHES)]);
      assertPair(before, attempt({ hashes: later, rulesFile: "one" }), []);
      assertPair(before, attempt({ hashes: later, rulesFile: "two", approves: OWN }), []);
      assertPair(before, attempt({ hashes: later, rulesFile: "two", approves: { rules: RULE_B } }), [notCompared(OLDER_HASHES)]);
    });
  }

  test("P-11.2 an approval of the shorter hash does not stand for a rule with a full one", () => {
    const longer = { Limit: `${RULE_A.Limit}\n\n  \\/ charges <= 2` };
    assertPair(attempt({ hashes: "short" }), attempt({ rules: longer, approves: { rules: RULE_A } }), [notCompared(OLDER_HASHES)]);
  });

  for (const [earlier, later] of [["full", "full"], ["full", "covering"], ["covering", "full"]]) {
    test(`P-11.2 equal full hashes of an attempt that does not say what they cover do not decide (${earlier}, then ${later})`, () => {
      const before = attempt({ hashes: earlier, rulesFile: "one" });
      assertPair(before, attempt({ hashes: later, rulesFile: "two" }), [notCompared(NOT_COVERED)]);
      assertPair(before, attempt({ hashes: later, rulesFile: "one" }), []);
      assertPair(before, attempt({ hashes: later, rulesFile: "two", approves: OWN }), []);
    });
  }

  test("P-11.2 equal full hashes that do not say what they cover are listed when a record does not name Rules.tla", () => {
    assertPair(attempt({ hashes: "full" }), { ...attempt({ hashes: "full" }), model: null }, [
      notCompared("the sha256 of Rules.tla is not in both records and the recorded hashes do not cover every definition a rule reads"),
    ]);
  });

  test("P-11.2 equal full hashes that cover what a rule reads decide also when Rules.tla changed", () => {
    assertPair(attempt({ rulesFile: "one" }), attempt({ rulesFile: "two" }), []);
  });
});

function contentsOf(root) {
  return fs.readdirSync(root, { recursive: true }).sort().map((name) => {
    const file = path.join(root, name);
    return [name, fs.statSync(file).isFile() ? fs.readFileSync(file, "base64") : "folder"];
  });
}

describe("the command", () => {
  for (const readOnly of [false, true]) {
    test(`P-11.3 every file is the same after a run${readOnly ? " on a read-only folder" : ""}`, () => {
      const specsDir = makeSpecs({
        "demo KI-1": { [FIRST]: attempt(), [SECOND]: "{", [THIRD]: attempt({ rules: RULE_B }) },
        "demo KI-2": { [FIRST]: attempt() },
      });
      const before = contentsOf(specsDir);
      const dirs = [specsDir, ...before.filter(([, content]) => content === "folder").map(([name]) => path.join(specsDir, name))];
      const setMode = (mode) => dirs.forEach((dir) => fs.chmodSync(dir, mode));
      if (readOnly) setMode(0o555);
      try {
        assertListed(specsDir, [notCompared("result.json is not an attempt record"), changed("Limit", FIRST, THIRD)]);
        assert.deepEqual(contentsOf(specsDir), before);
      } finally {
        setMode(0o755);
      }
    });
  }

  test("P-11.1 a folder without guards has nothing to list", () => {
    assertListed(makeSpecs({}), []);
  });

  test("P-11.1 a usage error exits 2", () => {
    const specsDir = makeSpecs({});
    for (const args of [[], [specsDir, "more"], [path.join(specsDir, "absent")], [GUARD_CHANGES]]) {
      const { status, lines, stderr } = run(...args);
      assert.equal(status, 2);
      assert.deepEqual(lines, []);
      assert.match(stderr, /usage: guard-changes\.mjs <specs dir>/);
    }
  });
});
