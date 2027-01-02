import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-changes-");
after(env.cleanup);

const GUARD_CHANGES = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-changes.mjs");
const [FIRST, SECOND, THIRD, FOURTH, FIFTH] = [1, 2, 3, 4, 5].map((day) => `2026120${day}T000000Z-001`);
const OLDER_HASHES = "Rules.tla changed and the older hashes end at a blank line";
const NOT_COVERED = "Rules.tla changed and the recorded hashes do not cover every definition a rule reads";
const OWN_LINES_ONLY = "Rules.tla changed and the approval covers only the rules' own lines";

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const tokenOver = (description, rules) => sha256(JSON.stringify({
  property: sha256(description),
  rules: Object.entries(rules).map(([name, text]) => [name, sha256(text)]).sort(([a], [b]) => (a < b ? -1 : 1)),
}));

const approvalOf = (description, rules) => ({
  token: tokenOver(description, rules),
  property_sha256: sha256(description),
  rules: Object.entries(rules).map(([name, text]) => ({ name, definition_sha256: sha256(text) })),
  approved_at: "2026-12-01",
});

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
const PINNED = { pinned: true, mode: "local" };
const NEVER_RAN = { pinned: false, mode: null };

function attempt({
  rules = RULE_A, description = DESCRIPTION, hashes = "covering", rulesFile = JSON.stringify(rules),
  outcome = "pass", checker = outcome === "stale" ? NEVER_RAN : PINNED, approves = null,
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
    ...(approves ? { property_approval: approvalOf(approves.description ?? description, approves.rules ?? rules) } : {}),
  };
}

function coveringTheFile(rulesFile, options = {}) {
  const result = attempt({ rulesFile, ...options });
  const overTheFile = { full_definition_sha256: sha256(rulesFile), full_definition_covers: "file" };
  for (const rule of result.property.rules) Object.assign(rule, overTheFile);
  return result;
}

const approvedOverTheFile = (rulesFile, { rules = RULE_A, ...options } = {}) => coveringTheFile(rulesFile, {
  rules, approves: { rules: Object.fromEntries(Object.keys(rules).map((name) => [name, rulesFile])) }, ...options,
});

const withoutCovers = (result) => {
  for (const rule of result.property.rules) delete rule.full_definition_covers;
  return result;
};
const withMoreRules = (result, more) => ({ ...result, property: { ...result.property, rules: [...result.property.rules, ...more] } });
const withApproval = (result, change) => ({ ...result, property_approval: change(result.property_approval) });
const withModelFile = (result, file) => ({ ...result, model: [...result.model, file] });
const refused = (...model) => ({ ...attempt({ outcome: "blocked", checker: NEVER_RAN }), property: null, model });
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

const run = (...args) => runNode([GUARD_CHANGES, ...args]);
function runNode(args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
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
const contradicted = (names) => notCompared(`Rules.tla is the same file as in ${FIRST} and the hashes of ${names} differ`);

describe("pairs with changed rules", () => {
  test("P-11.1 only the pair with a changed rule and no approval is listed, across two slugs", () => {
    assertListed(makeSpecs({
      "alpha KI-1": { [FIRST]: attempt(), [SECOND]: attempt() },
      "alpha KI-2": { [FIRST]: attempt(), [SECOND]: approvedOverTheFile("two", { rules: RULE_B }) },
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
          [FIFTH]: approved ? approvedOverTheFile("two", { rules: RULE_B }) : attempt({ rules: RULE_B }),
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
    assertPair(attempt({ hashes: "full", rulesFile: "one" }), coveringTheFile("one"), []);
    assertPair(attempt({ rulesFile: "one" }), coveringTheFile("one"), []);
  });

  test("P-11.1 a full hash of another cut does not say which rule changed when Rules.tla is another file", () => {
    const pairs = [
      [attempt({ hashes: "full", rulesFile: "one" }), coveringTheFile("two")],
      [attempt({ rulesFile: "one" }), coveringTheFile("two")],
      [coveringTheFile("one"), attempt({ rulesFile: "two" })],
    ];
    for (const [earlier, later] of pairs) assertPair(earlier, later, [notCompared(NOT_COVERED)]);
  });

  test("P-11.1 a changed Rules.tla is listed when both attempts have full hashes over it, unless the later one is approved", () => {
    const later = (options) => coveringTheFile("two", options);
    const approves = { rules: { Limit: "two" } };
    assertPair(coveringTheFile("one"), later(), [changed("the text of Rules.tla")]);
    assertPair(withoutCovers(coveringTheFile("one")), withoutCovers(later()), [changed("the text of Rules.tla")]);
    assertPair(coveringTheFile("one"), later({ description: OTHER_DESCRIPTION }), [changed("the description, the text of Rules.tla")]);
    assertPair(coveringTheFile("one"), later({ rules: RULE_B }), [changed("Limit")]);
    assertPair(coveringTheFile("one"), later({ approves }), []);
    assertPair(coveringTheFile("one"), later({ approves: OWN }), [changed("the text of Rules.tla")]);
    assertPair(coveringTheFile("one"), coveringTheFile("one"), []);
  });

  for (const hashes of ["full", "covering"]) {
    test(`P-11.1 full hashes of the same cut that differ are a change, whatever the shorter hashes say (${hashes})`, () => {
      const longer = { Limit: `${RULE_A.Limit}\n\n  \\/ charges <= 2` };
      const before = attempt({ hashes, rulesFile: "one" });
      const after = attempt({ hashes, rules: longer, rulesFile: "two" });
      assertPair(before, after, [changed("Limit")]);
      const older = attempt({ hashes: "short", rules: { Safe: "Safe == TRUE" } }).property.rules;
      assertPair(withMoreRules(before, older), withMoreRules(after, older), [changed("Limit")]);
    });
  }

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

  test("P-11.4 an approval of another description or rule that holds only its token does not hide the change", () => {
    const onlyToken = (options) => withApproval(attempt(options), ({ token }) => ({ token }));
    assertPair(attempt(), onlyToken({ description: OTHER_DESCRIPTION, approves: { description: DESCRIPTION } }), [changed("the description")]);
    assertPair(attempt(), onlyToken({ rules: RULE_B, approves: { rules: { Limit: "Limit == charges <= 3" } } }), [changed("Limit")]);
  });

  for (const part of ["token", "property_sha256", "rules", "approved_at"]) {
    test(`P-11.4 an approval without its ${part} does not count`, () => {
      const without = (result) => withApproval(result, ({ [part]: _, ...rest }) => rest);
      assertPair(attempt(), without(attempt({ rules: RULE_B, description: OTHER_DESCRIPTION, approves: OWN })), [changed("the description, Limit")]);
      assertPair(attempt(), without(attempt({ approves: OWN })), []);
    });
  }

  test("P-11.4 a changed description is listed on one line with whatever else the pair shows", () => {
    const short = (rulesFile, options) => attempt({ hashes: "short", rulesFile, ...options });
    const described = { description: OTHER_DESCRIPTION };
    assertPair(short("one"), short("two", described), [changed("the description, the text of Rules.tla")]);
    assertPair(attempt({ rulesFile: "one" }), attempt({ rulesFile: "two", ...described }), [changed("the description, the text of Rules.tla")]);
    assertPair(short("one"), short("two", { ...described, approves: OWN }), []);
    assertPair(short("one"), short("one", { ...described, rules: RULE_B }), [changed("the description, Limit")]);
    assertPair(short("one"), short("one", { ...described, rules: RULE_B, approves: OWN }), [contradicted("Limit")]);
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
    "a rule hash that is not a sha256": [
      withRules([{ ...ruleEntry, definition_sha256: "not-a-sha256" }]), "a hash of rule Limit is not a sha256",
    ],
    "a full rule hash that is not a sha256": [
      withRules([{ ...ruleEntry, full_definition_sha256: sha256("x").slice(1) }]), "a hash of rule Limit is not a sha256",
    ],
    "a rule hash that is null": [withRules([{ ...ruleEntry, definition_sha256: null }]), "a hash of rule Limit is not text"],
    "a cover without a full hash": [
      withRules([{ name: "Limit", definition_sha256: sha256("x"), full_definition_covers: "rule" }]),
      "rule Limit has full_definition_covers but no full hash",
    ],
    "a full hash of a file that is not its Rules.tla": [
      withRules([{ ...ruleEntry, full_definition_covers: "file" }]), "the full hash of rule Limit is not the one of its Rules.tla",
    ],
    "a full hash of a file and no model": [
      { ...coveringTheFile("one"), model: null }, "its model is not a list of files",
    ],
    "a description hash that is not a sha256": [
      { ...attempt(), property: { sha256: "not-a-sha256", rules: [ruleEntry] } }, "it has no sha256 of the description",
    ],
    "a file hash that is not a sha256": [
      { ...attempt(), model: [{ path: "Rules.tla", sha256: "not-a-sha256" }] }, "the hash of Rules.tla is not a sha256",
    ],
    "a hash of another model file that is null": [
      { ...attempt(), model: [...attempt().model, { path: "Broken.cfg", sha256: null }] }, "the hash of Broken.cfg is not a sha256",
    ],
    "no model": [{ ...attempt({ approves: OWN }), model: undefined }, "its model is not a list of files"],
    "a model that is null": [{ ...attempt({ hashes: "full", approves: OWN }), model: null }, "its model is not a list of files"],
    "a model that is not a list": [{ ...attempt(), model: {} }, "its model is not a list of files"],
    "a model file that is null": [{ ...attempt(), model: [null] }, "a file of its model has no path"],
    "a model without Rules.tla": [{ ...attempt(), model: [] }, "its model does not name Rules.tla once"],
    "a model with Rules.tla twice": [
      { ...attempt(), model: [...attempt().model, ...attempt().model] }, "its model does not name Rules.tla once",
    ],
    "a checker mode that is not text": [
      attempt({ rules: RULE_B, approves: OWN, checker: { pinned: true, mode: { name: "local" } } }), "the mode of its checker is not text",
    ],
    "a checker mode that is null": [
      attempt({ rules: RULE_B, approves: OWN, checker: { pinned: true, mode: null } }), "the mode of its checker is not text",
    ],
    "no checker mode": [attempt({ rules: RULE_B, approves: OWN, checker: { pinned: true } }), "the mode of its checker is not text"],
    "an unpinned checker without a mode": [attempt({ checker: { pinned: false, mode: null } }), "the mode of its checker is not text"],
    "a checker that was neither pinned nor custom": [
      attempt({ rules: RULE_B, approves: OWN, checker: { pinned: false, mode: "local" } }), "its result is from a checker that was not pinned",
    ],
    "a full hash and no shorter one": [attempt({ hashes: "onlyFull", approves: OWN }), "rule Limit has no shorter hash"],
    "a full hash that is null": [withRules([{ ...ruleEntry, full_definition_sha256: null }]), "a hash of rule Limit is not text"],
    "a cover that is null": [
      withRules([{ ...ruleEntry, full_definition_covers: null }]), "full_definition_covers of rule Limit is neither rule nor file",
    ],
    "a pinned that is not a boolean": [
      attempt({ checker: { pinned: "yes", mode: "local" } }), "it does not say whether its checker was pinned",
    ],
    "the outcome blocked and rules that are not a list": [{ ...withRules({}), outcome: "blocked" }, "it has no rules"],
    "the outcome stale and rules that are not a list": [{ ...withRules({}), outcome: "stale", checker: NEVER_RAN }, "it has no rules"],
    "the outcome blocked and a property that is text": [
      { ...attempt({ outcome: "blocked" }), property: "Limit" }, "it has no sha256 of the description",
    ],
    "the outcome blocked and no property": [
      { ...attempt({ outcome: "blocked" }), property: undefined }, "it has no sha256 of the description",
    ],
    "the outcome blocked, a null property and no checker": [
      { ...attempt({ outcome: "blocked" }), property: null, checker: undefined }, "it does not say whether its checker was pinned",
    ],
    "the outcome blocked, a null property and a checker mode that is not text": [
      { ...attempt({ outcome: "blocked" }), property: null, checker: { pinned: false, mode: 1 } }, "the mode of its checker is not text",
    ],
    "the outcome stale, a null property and no model": [
      { ...attempt({ outcome: "stale" }), property: null, model: undefined }, "its model is not a list of files",
    ],
    "the outcome stale, a null property and a file hash that is not a sha256": [
      { ...attempt({ outcome: "stale" }), property: null, model: [{ path: "Rules.tla", sha256: "x" }] },
      "the hash of Rules.tla is not a sha256",
    ],
    "the outcome stale and a file hash that is not a sha256": [
      { ...attempt({ outcome: "stale" }), model: [{ path: "Rules.tla", sha256: "x" }] }, "the hash of Rules.tla is not a sha256",
    ],
    "a custom checker and a rule hash that is not a sha256": [
      { ...withRules([{ name: "Limit", definition_sha256: "x" }]), checker: { pinned: true, mode: "custom" } },
      "a hash of rule Limit is not a sha256",
    ],
    "no checker": [{ ...attempt(), checker: null }, "it does not say whether its checker was pinned"],
    "an unknown checker mode": [attempt({ checker: { pinned: true, mode: "remote" } }), "its checker has the unknown mode remote"],
    "the outcome blocked and a pinned checker without a mode": [
      attempt({ outcome: "blocked", checker: { pinned: true, mode: null } }), "the mode of its checker is not text",
    ],
    "the outcome stale and a checker that ran": [
      attempt({ outcome: "stale", checker: PINNED }), "it names a checker and could not have run one",
    ],
    "the outcome blocked, a null property and a checker that ran": [
      { ...refused(), checker: PINNED }, "it names a checker and could not have run one",
    ],
    "the outcome stale and a null property": [
      { ...attempt({ outcome: "stale" }), property: null }, "it has no sha256 of the description",
    ],
    "the outcome pass and a null property": [{ ...attempt(), property: null }, "it has no sha256 of the description"],
    "the outcome blocked, a null property and an approval": [
      { ...refused(), property_approval: approvalOf(DESCRIPTION, RULE_A) }, "it has an approval and no property",
    ],
    "the outcome blocked, a null property and a null file hash with no mark": [
      refused({ path: "Rules.tla", sha256: null }), "nothing says why Rules.tla has no hash",
    ],
    "the outcome blocked, a null property and no hash of a file": [
      refused({ path: "Rules.tla", unreadable: "EACCES" }), "the hash of Rules.tla is not a sha256",
    ],
    "the outcome blocked, a null property and a null mark": [
      refused({ path: "Rules.tla", sha256: null, unreadable: null }), "the read error of Rules.tla is not text",
    ],
    "the outcome blocked, a null property and the same file twice": [
      refused({ path: "a", sha256: sha256("a") }, { path: "a", sha256: sha256("b") }), "its model names a twice",
    ],
    "a file that has a hash and a read error": [
      withModelFile(attempt(), { path: "body.tla", sha256: sha256("b"), unreadable: "EACCES" }), "body.tla has a read error and was read",
    ],
    "a link that is null": [
      withModelFile(attempt(), { path: "body.tla", sha256: sha256("b"), link: null }), "the link of body.tla is not text",
    ],
    "a link without a hash beside a property": [
      withModelFile(attempt(), { path: "body.tla", sha256: null, link: "gone" }), "the hash of body.tla is not a sha256",
    ],
    "a Property.md of another description": [
      withModelFile(attempt(), { path: "Property.md", sha256: sha256(OTHER_DESCRIPTION) }),
      "the hash of the description is not the one of its Property.md",
    ],
  };
  const APPROVALS = {
    "that is null": [() => null, "its approval is not a record"],
    "that is a list": [() => [], "its approval is not a record"],
    "with a null token": [(a) => ({ ...a, token: null }), "the token of its approval is not a sha256"],
    "with a null description": [(a) => ({ ...a, property_sha256: null }), "the hash of the description in its approval is not a sha256"],
    "with rules that are not a list": [(a) => ({ ...a, rules: {} }), "the rules of its approval are not a list"],
    "with a rule that is null": [(a) => ({ ...a, rules: [null] }), "a rule of its approval has no name or no sha256"],
    "with a rule without a hash": [(a) => ({ ...a, rules: [{ name: "Limit" }] }), "a rule of its approval has no name or no sha256"],
    "with a null date": [(a) => ({ ...a, approved_at: null }), "the date of its approval is not a date"],
    "with a day that does not exist": [(a) => ({ ...a, approved_at: "2026-02-31" }), "the date of its approval is not a date"],
    "with the description of another token": [
      (a) => ({ ...a, property_sha256: sha256(OTHER_DESCRIPTION) }), "the parts of its approval do not agree",
    ],
    "with the rules of another token": [
      (a) => ({ ...a, rules: approvalOf(DESCRIPTION, RULE_A).rules }), "the parts of its approval do not agree",
    ],
    "with the token of other parts": [(a) => ({ ...a, token: sha256("other") }), "the parts of its approval do not agree"],
    "with its own token, another description and no date": [
      ({ token }) => ({ token, property_sha256: sha256(OTHER_DESCRIPTION) }), "the parts of its approval do not agree",
    ],
  };
  for (const outcome of ["pass", "blocked", "stale"]) {
    for (const [what, [change, why]] of Object.entries(APPROVALS)) {
      UNREADABLE[`the outcome ${outcome} and an approval ${what}`] = [
        withApproval(attempt({ outcome, rules: RULE_B, approves: OWN }), change), why,
      ];
    }
  }
  for (const [what, [result, why]] of Object.entries(UNREADABLE)) {
    test(`P-11.2 an attempt with ${what} is listed and the pair around it is compared`, () => {
      const around = (last) => ({ [FIRST]: attempt(), [SECOND]: result, [THIRD]: last });
      assertListed(makeSpecs({ "demo KI-1": around(attempt({ rules: RULE_B })), "demo KI-2": around(attempt()) }), [
        notCompared(why),
        changed("Limit", FIRST, THIRD),
        `demo KI-2 ${SECOND}: cannot be compared: ${why}`,
      ]);
    });
  }

  test("P-11.2 an approval of other rules is listed when its pair has no change, and the pair around it is compared", () => {
    const others = (options) => attempt({ approves: { rules: { Limit: "Limit == charges <= 3" } }, ...options });
    const why = "its approval is of other rules or another description";
    const around = (middle) => makeSpecs({ "demo KI-1": { [FIRST]: attempt(), [SECOND]: middle, [THIRD]: attempt({ rules: RULE_B }) } });
    assertListed(around(others()), [notCompared(why), changed("Limit", FIRST, THIRD)]);
    assertListed(around(others({ outcome: "stale" })), [notCompared(why), changed("Limit", FIRST, THIRD)]);
    assertListed(around(others({ rules: RULE_B })), [changed("Limit")]);
  });

  test("P-11.2 blocked attempts of the shapes a recording leaves before the checker ran are not listed", () => {
    const unreadModel = [{ path: "Rules.tla", sha256: null, unreadable: "EACCES" }];
    assertListed(makeSpecs({
      "demo KI-1": {
        [FIRST]: attempt(),
        [SECOND]: { ...attempt({ outcome: "blocked", checker: NEVER_RAN }), model: unreadModel, property: null },
        [THIRD]: attempt({ outcome: "blocked", checker: NEVER_RAN, rules: RULE_B }),
        [FOURTH]: attempt({ outcome: "blocked", checker: NEVER_RAN, rules: {} }),
        [FIFTH]: attempt(),
      },
      "demo KI-2": {
        [FIRST]: refused(),
        [SECOND]: refused({ path: "Rules.tla", sha256: null, link: "gone" }),
        [THIRD]: refused({ path: ".", sha256: null, unreadable: "EACCES" }),
        [FOURTH]: attempt({ outcome: "stale", rules: {} }),
        [FIFTH]: withModelFile(attempt(), { path: "body.tla", sha256: sha256("b"), link: "shared.tla" }),
      },
    }), []);
  });

  test("P-11.2 a result of a custom checker, which is never pinned, is not listed", () => {
    assertPair(attempt(), attempt({ rules: RULE_B, checker: { pinned: false, mode: "custom" } }), []);
  });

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

  for (const left of ["runner.json", "runner.stdout", "runner.stderr", "tlc"]) {
    test(`P-11.2 a folder without a result that holds ${left} is listed when its name is not an attempt id`, () => {
      const specsDir = makeSpecs({ "demo KI-1": { [FIRST]: attempt(), "second-try": null, notes: null } });
      const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
      fs.writeFileSync(path.join(entryDir, "notes", "notes.txt"), "");
      if (left === "tlc") fs.mkdirSync(path.join(entryDir, "second-try", left));
      else fs.writeFileSync(path.join(entryDir, "second-try", left), "{}");
      assertListed(specsDir, [notCompared("the folder name is not an attempt id", "second-try")]);
    });
  }

  const INTERRUPTED = {
    "gone before it is listed": ["ENOENT", 0, ["demo KI-1: cannot be compared: the folder cannot be listed: ENOENT"]],
    "closed before it is listed": ["EACCES", 0, ["demo KI-1: cannot be compared: the folder cannot be listed: EACCES"]],
    "gone after it is listed": ["ENOENT", 1, [FIRST, SECOND].map((name) => notCompared("result.json is missing", name))],
    "closed after it is listed": ["EACCES", 1, [FIRST, SECOND].map((name) => notCompared("result.json cannot be read: EACCES", name))],
  };
  for (const [when, [code, listings, lines]] of Object.entries(INTERRUPTED)) {
    test(`P-11.2 a guard whose folder is ${when} is listed and the next guard is compared`, () => {
      const pair = { [FIRST]: attempt(), [SECOND]: attempt({ rules: RULE_B }) };
      const specsDir = makeSpecs({ "demo KI-1": pair, "demo KI-2": pair });
      const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
      const preload = `
        import fs from "node:fs";
        const { readdirSync, readFileSync } = fs;
        const fail = () => { throw Object.assign(new Error("${code}"), { code: "${code}" }); };
        let listings = ${listings};
        fs.readdirSync = (dir, ...args) => (dir === ${JSON.stringify(entryDir)} && listings-- <= 0 ? fail() : readdirSync(dir, ...args));
        fs.readFileSync = (file, ...args) =>
          (String(file).startsWith(${JSON.stringify(entryDir + path.sep)}) ? fail() : readFileSync(file, ...args));
      `;
      const args = ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, GUARD_CHANGES, specsDir];
      assert.deepEqual(runNode(args), {
        status: 1, stderr: "", lines: [...lines, `demo KI-2: ${FIRST} -> ${SECOND}: changed Limit`],
      });
    });
  }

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

  test("P-11.2 a pair with no hash in common is listed by the attempt that has no shorter hash", () => {
    const noShorterHash = (name) => notCompared("rule Limit has no shorter hash", name);
    assertPair(attempt({ hashes: "short" }), attempt({ hashes: "onlyFull" }), [noShorterHash(SECOND)]);
    assertPair(attempt({ hashes: "onlyFull" }), attempt({ hashes: "short" }), [noShorterHash(FIRST)]);
  });

  test("P-11.2 an attempt with a shorter hash for some of its rules only is not compared", () => {
    const safe = attempt({ hashes: "short", rules: { Safe: "Safe == TRUE" } }).property.rules;
    const mixed = withMoreRules(attempt({ hashes: "onlyFull" }), safe);
    assertPair(mixed, mixed, [FIRST, SECOND].map((name) => notCompared("rule Limit has no shorter hash", name)));
  });

  for (const approved of [false, true]) {
    test(`P-11.2 hashes of one kind that differ for the same Rules.tla are listed (${approved ? "approved" : "not approved"})`, () => {
      const approves = approved ? OWN : null;
      const longer = { Limit: `${RULE_A.Limit}\n\n  \\/ charges <= 2` };
      for (const hashes of ["full", "covering"]) {
        const later = attempt({ hashes, rules: longer, rulesFile: "one", approves });
        assertPair(attempt({ hashes, rulesFile: "one" }), later, [contradicted("Limit")]);
      }
      const otherShorter = attempt({ hashes: "short", rules: RULE_B, rulesFile: "one", approves });
      assertPair(attempt({ hashes: "short", rulesFile: "one" }), otherShorter, [contradicted("Limit")]);
      const approvesFile = approved ? { rules: { Limit: "one" } } : null;
      assertPair(coveringTheFile("one"), coveringTheFile("one", { rules: RULE_B, approves: approvesFile }), [contradicted("Limit")]);
    });
  }

  test("P-11.2 an attempt with full hashes for some of its rules only has no valid approval", () => {
    const safe = { Safe: "Safe == TRUE" };
    const [safeEntry] = attempt({ hashes: "short", rules: safe }).property.rules;
    const later = (approves) => withMoreRules(attempt({ rulesFile: "two", approves }), [safeEntry]);
    const earlier = withMoreRules(attempt({ rulesFile: "one" }), [safeEntry]);
    assertPair(earlier, later({ rules: { ...RULE_A, ...safe } }), [notCompared(OLDER_HASHES)]);
    assertPair(earlier, later({ rules: RULE_A }), [notCompared(OLDER_HASHES)]);
  });

  for (const [earlier, later] of [["short", "short"], ["short", "covering"], ["covering", "short"]]) {
    test(`P-11.2 equal shorter hashes decide only with the same Rules.tla or an approval (${earlier}, then ${later})`, () => {
      const before = attempt({ hashes: earlier, rulesFile: "one" });
      assertPair(before, attempt({ hashes: later, rulesFile: "two" }), [notCompared(OLDER_HASHES)]);
      assertPair(before, attempt({ hashes: later, rulesFile: "one" }), []);
      const isShortPair = earlier === "short" && later === "short";
      assertPair(before, attempt({ hashes: later, rulesFile: "two", approves: OWN }), isShortPair ? [] : [notCompared(OWN_LINES_ONLY)]);
      assertPair(before, approvedOverTheFile("two"), []);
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
      assertPair(before, attempt({ hashes: later, rulesFile: "two", approves: OWN }), [notCompared(OWN_LINES_ONLY)]);
      const overTheFile = approvedOverTheFile("two");
      assertPair(before, later === "full" ? withoutCovers(overTheFile) : overTheFile, []);
    });
  }

  test("P-11.2 equal full hashes of the rules' own lines do not decide when Rules.tla changed", () => {
    assertPair(attempt({ rulesFile: "one" }), attempt({ rulesFile: "two" }), [notCompared(NOT_COVERED)]);
    assertPair(attempt({ rulesFile: "one" }), approvedOverTheFile("two"), []);
  });

  test("P-11.2 an older attempt followed by one with full hashes over Rules.tla is listed unless the file or an approval decides", () => {
    const older = attempt({ hashes: "short", rulesFile: "one" });
    assertPair(older, coveringTheFile("two"), [notCompared(OLDER_HASHES)]);
    assertPair(older, coveringTheFile("two", { approves: OWN }), [notCompared(OLDER_HASHES)]);
    assertPair(older, coveringTheFile("two", { approves: { rules: { Limit: "two" } } }), []);
    assertPair(older, coveringTheFile("one"), []);
  });
});

describe("an approval over the rules' own lines", () => {
  for (const hashes of ["full", "covering"]) {
    const before = () => attempt({ hashes, rulesFile: "one" });
    const approved = (options) => attempt({ hashes, approves: OWN, ...options });

    test(`P-11.2 it does not settle a pair whose Rules.tla changed, whatever it approves (${hashes})`, () => {
      for (const change of [{}, { rules: RULE_B }, { description: OTHER_DESCRIPTION }]) {
        assertPair(before(), approved({ rulesFile: "two", ...change }), [notCompared(OWN_LINES_ONLY)]);
      }
    });

    test(`P-11.2 it settles a pair with the same Rules.tla (${hashes})`, () => {
      assertPair(before(), approved({ rulesFile: "one" }), []);
      assertPair(before(), approved({ rulesFile: "one", description: OTHER_DESCRIPTION }), []);
    });
  }
});

const GUARD_RECORD = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-record.mjs");
const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const STUB_JAVA = `if [ "$1" = "-version" ]; then
  [ "$CHECKER_FINDS" = nothing-to-run ] && exit 1
  echo 'openjdk version "21.0.1" 2023-10-17' >&2; exit 0
fi
violated() {
  printf '%s\\n' "Error: Invariant $1 is violated." "Error: The behavior up to this point is:" "State 1: <Initial predicate>" \\
    "/\\\\ charges = 0" "" "3 states generated, 2 distinct states found, 1 states left on queue." "Finished in 00s at (2026-12-25 00:00:00)"
  exit 12
}
case " $* " in
  *" Witness.cfg "*) violated NotWitness ;;
  *" Broken.cfg "*) violated AtMostOneCharge ;;
esac
[ "$CHECKER_FINDS" = violation ] && violated AtMostOneCharge
printf '%s\\n' "Model checking completed. No error has been found." \\
  "3 states generated, 2 distinct states found, 0 states left on queue." "Finished in 00s at (2026-12-25 00:00:00)"
`;

function makeRecorder() {
  const root = path.join(env.root, "recorder");
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
  stub("sha256sum", `echo "${PINNED_JAR_SHA256}  $1"\n`);
  stub("docker", "exit 1\n");
  stub("java", STUB_JAVA);
  const jar = path.join(root, "tla2tools.jar");
  fs.writeFileSync(jar, "not a real jar\n");

  const repo = initGitRepo(path.join(root, "repo"), { "src/a.mjs": "export const alpha = 1;\n" });
  const specsDir = path.join(repo.dir, ".claude", "specs");
  const modelDir = path.join(specsDir, "demo.guards", "KI-1");
  const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
  fs.cpSync(path.join(TRACKER_ROOT, "test", "fixtures", "tlc", "checkout"), modelDir, { recursive: true });
  fs.writeFileSync(path.join(specsDir, "demo.md"), "# Demo\n> Status: APPROVED by user\n");
  fs.writeFileSync(
    path.join(specsDir, "demo.known-issues.md"),
    "# Known issues\n\n| ID | Issue | Status |\n|---|---|---|\n| KI-1 | Sample issue | open |\n",
  );
  fs.writeFileSync(path.join(modelDir, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: repo.head() } },
    items: [{ repo: "repo", path: "src/a.mjs", symbol: "alpha", definition: "^export const alpha", lines: [1, 1] }],
  }));

  const attempts = () => (fs.existsSync(entryDir) ? fs.readdirSync(entryDir).sort() : []);
  const resultFile = (name) => path.join(entryDir, name, "result.json");
  const read = (name) => JSON.parse(fs.readFileSync(resultFile(name), "utf8"));
  return {
    repo, specsDir, modelDir, attempts, read,
    rewrite: (name, change) => fs.writeFileSync(resultFile(name), JSON.stringify(change(read(name)))),
    record({ finds = "nothing", token = null, custom = null } = {}) {
      const childEnv = cleanChildEnv({ HOME: env.home, PATH: `${bin}:${process.env.PATH}`, TLA2TOOLS_JAR: jar, CHECKER_FINDS: finds });
      delete childEnv.TLC_CMD;
      delete childEnv.TLC_FORCE_CONTAINER;
      if (custom) childEnv.TLC_CMD = custom;
      const args = [GUARD_RECORD, specsDir, "demo", "KI-1", modelDir, "--commit", repo.head()];
      const { stdout, stderr } = spawnSync(process.execPath, [...args, ...(token ? ["--approve-property", token, "--go", "Approved"] : [])], {
        encoding: "utf8", env: childEnv,
      });
      assert.ok(attempts().length > 0, stdout + stderr);
      return read(attempts().at(-1));
    },
  };
}

describe("attempts that guard-record.mjs wrote", () => {
  test("P-11.1 an attempt of every kind it can record is read, and only the change whose approval is taken away is listed", () => {
    const { repo, specsDir, modelDir, attempts, read, rewrite, record } = makeRecorder();
    const inModel = (name) => path.join(modelDir, name);
    const setAlpha = (value) => {
      fs.writeFileSync(path.join(repo.dir, "src", "a.mjs"), `export const alpha = ${value};\n`);
      repo.git("commit", "-qam", `Set alpha to ${value}`);
    };
    const shapeOf = ({ outcome, checker, property, model, property_approval: approval }) => [
      outcome, checker.mode, checker.pinned, property !== null, model.some((file) => file.sha256 === null), approval !== undefined,
    ];
    const shapes = [];
    const add = (options) => {
      const result = record(options);
      shapes.push(shapeOf(result));
      return result;
    };

    add();
    const rulesText = fs.readFileSync(inModel("Rules.tla"), "utf8");
    fs.writeFileSync(inModel("Rules.tla"), rulesText.replace("charges <= 1", "charges <= 2"));
    const [token] = /[0-9a-f]{64}/.exec(add().reason);
    add({ token });
    add({ finds: "violation" });
    add({ custom: path.join(path.dirname(repo.dir), "bin", "java") });
    add({ finds: "nothing-to-run" });
    setAlpha(2);
    add();
    setAlpha(1);
    fs.symlinkSync("gone", inModel("notes.txt"));
    add();
    fs.rmSync(inModel("notes.txt"));
    fs.renameSync(inModel("Property.md"), inModel("Description.md"));
    add();
    fs.renameSync(inModel("Description.md"), inModel("Property.md"));
    add();

    assert.deepEqual(shapes, [
      ["pass", "local", true, true, false, false],
      ["blocked", null, false, true, false, false],
      ["pass", "local", true, true, false, true],
      ["failed", "local", true, true, false, false],
      ["blocked", "custom", false, true, false, false],
      ["blocked", null, false, true, false, false],
      ["stale", null, false, true, false, false],
      ["blocked", null, false, false, true, false],
      ["blocked", null, false, false, false, false],
      ["pass", "local", true, true, false, false],
    ]);
    assertListed(specsDir, []);

    const [first, , approved] = attempts();
    assert.equal(read(approved).property_approval.token, token);
    rewrite(approved, ({ property_approval: _, ...result }) => result);
    assertListed(specsDir, [changed("AtMostOneCharge", first, approved)]);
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
