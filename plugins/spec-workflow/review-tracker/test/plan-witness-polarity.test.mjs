import assert from "node:assert/strict";
import test from "node:test";
import { parsePlan } from "../server/impl.mjs";

const parse = (text) => parsePlan(text, process.env.PATH, process.cwd());

const makePlan = (acRows, { steps = 1 } = {}) => {
  const stepLines = Array.from({ length: steps }, (_, i) => {
    const n = i + 1;
    const dep = n === 1 ? "none" : `step ${n - 1}`;
    return `${n}. Implement part ${n}.\n   Files: \`src/part-${n}.mjs\`\n   Depends on: ${dep}`;
  }).join("\n");
  return [
    "## Steps",
    "",
    stepLines,
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    ...acRows,
    "",
  ].join("\n");
};

test("P-6.1 parsePlan extracts witness_polarity for single, multiple, and duplicate polarity tags alongside existing tags", () => {
  const plan = makePlan(
    [
      "| AC-1 | 1 | [behavioral_test] [new] [required-behavior] `node --version` |",
      "| AC-2 | 1 | [regression_check] [existing] [forbidden-behavior] `node --version` |",
      "| AC-3 | 2 | [static_assertion] [state-preservation] `node --version` |",
      "| AC-4 | 1 | [behavioral_test] [new] [forbidden-behavior] [required-behavior] `node --version` |",
      "| AC-5 | 1 | [state-preservation] [required-behavior] [forbidden-behavior] `node --version` |",
      "| AC-6 | 1 | [required-behavior] [required-behavior] `node --version` |",
      "| AC-7 | 1 | [state-preservation] [forbidden-behavior] [state-preservation] `node --version` |",
      "| AC-8 | 1 | `node --version` [state-preservation] |",
      "| AC-9 | 1, 2 | [behavioral_test] [new] [required-behavior] `node --version` |",
      `| AC-10 | 1 | [behavioral_test] \`node -e "console.log('[forbidden-behavior]')"\` |`,
    ],
    { steps: 2 },
  );

  const parsed = parse(plan);
  assert.deepEqual(parsed.problems, []);

  assert.equal(parsed.acs[0].check.check_kind, "behavioral_test");
  assert.equal(parsed.acs[0].check.behavior, "new");
  assert.equal(parsed.acs[0].check.witness_polarity, "required-behavior");
  assert.equal(parsed.tasks[0].local_checks[0].witness_polarity, "required-behavior");

  assert.equal(parsed.acs[1].check.check_kind, "regression_check");
  assert.equal(parsed.acs[1].check.behavior, "existing");
  assert.equal(parsed.acs[1].check.witness_polarity, "forbidden-behavior");

  assert.equal(parsed.acs[2].check.check_kind, "static_assertion");
  assert.equal(parsed.acs[2].check.behavior, undefined);
  assert.equal(parsed.acs[2].check.witness_polarity, "state-preservation");

  assert.deepEqual(parsed.acs[3].check.witness_polarity, ["forbidden-behavior", "required-behavior"]);
  assert.deepEqual(parsed.acs[4].check.witness_polarity, ["state-preservation", "required-behavior", "forbidden-behavior"]);
  assert.equal(parsed.acs[5].check.witness_polarity, "required-behavior");
  assert.deepEqual(parsed.acs[6].check.witness_polarity, ["state-preservation", "forbidden-behavior"]);
  assert.equal(parsed.acs[7].check.witness_polarity, "state-preservation");

  assert.equal(parsed.acs[8].local, false);
  assert.equal(parsed.acs[8].check.witness_polarity, "required-behavior");
  assert.equal(parsed.mergeChecks[0].witness_polarity, "required-behavior");

  assert.equal(Object.hasOwn(parsed.acs[9].check, "witness_polarity"), false);

  const markdownFalsePositives = parse(
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [required-behavior](https://example.com) `node --version` |",
        "| AC-2 | 1 | [docs](https://example.com/[forbidden-behavior]) `node --version` |",
        '| AC-3 | 1 | [docs](https://example.com "see [state-preservation]") `node --version` |',
        "| AC-4 | 1 | [see [required-behavior]](https://example.com) `node --version` |",
        "| AC-5 | 1 | [required-behavior][ref] `node --version` |",
        "| AC-6 | 1 | [state-preservation][] `node --version` |",
        "| AC-7 | 1 | [required-behavior] `node --version` |",
        "| AC-8 | 1 | \\[required-behavior\\] \\[forbidden-behavior] [state-preservation\\] \\\\\\[required-behavior\\] `node --version` |",
        "| AC-9 | 1 | ![state-preservation](https://example.com/a.png) <https://example.com/[forbidden-behavior]> `node --version` |",
        '| AC-10 | 1 | [witness guide](docs/witnesses\\(draft\\).md "See [required-behavior]") `node --version` |',
        "| AC-11 | 1 | foo[forbidden-behavior] [forbidden-behavior]bar foo-[required-behavior] [required-behavior]-bar `node --version` |",
        "| AC-12 | 1 | café[forbidden-behavior] [required-behavior]é [required-behavior]ñ α[forbidden-behavior] `node --version` |",
        "| AC-13 | 1 | café\u0301[forbidden-behavior] [required-behavior]\u0301 𐐷[forbidden-behavior] [required-behavior]𐐷 `node --version` |",
        "| AC-14 | 1 | foo([required-behavior]) ![forbidden-behavior] foo_[state-preservation] [state-preservation]_bar `node --version` |",
      ]),
      "[ref]: https://example.com/ref",
      "[required-behavior]: https://example.com/shortcut",
      "[state-preservation]: https://example.com/collapsed",
      "",
    ].join("\n"),
  );
  assert.deepEqual(markdownFalsePositives.problems, []);
  for (let i = 0; i < 14; i++) {
    assert.equal(Object.hasOwn(markdownFalsePositives.acs[i].check, "witness_polarity"), false, `AC-${i + 1}`);
  }

  const trailingPunctuationTags = parse(
    makePlan(["| AC-1 | 1 | [required-behavior], [forbidden-behavior]; [state-preservation]. `node --version` |"]),
  );
  assert.deepEqual(trailingPunctuationTags.problems, []);
  assert.deepEqual(trailingPunctuationTags.acs[0].check.witness_polarity, ["required-behavior", "forbidden-behavior", "state-preservation"]);

  const adjacentTags = parse(
    makePlan([
      "| AC-1 | 1 | [forbidden-behavior][required-behavior] `node --version` |",
      "| AC-2 | 1 | [behavioral_test][forbidden-behavior] `node --version` |",
      "| AC-3 | 1 | [docs][forbidden-behavior] [state-preservation][] `node --version` |",
      "| AC-4 | 1 | `node --version`[state-preservation] |",
    ]),
  );
  assert.deepEqual(adjacentTags.problems, []);
  assert.deepEqual(adjacentTags.acs[0].check.witness_polarity, ["forbidden-behavior", "required-behavior"]);
  assert.equal(adjacentTags.acs[1].check.check_kind, "behavioral_test");
  assert.equal(adjacentTags.acs[1].check.witness_polarity, "forbidden-behavior");
  assert.deepEqual(adjacentTags.acs[2].check.witness_polarity, ["forbidden-behavior", "state-preservation"]);
  assert.equal(adjacentTags.acs[3].check.witness_polarity, "state-preservation");

  const escapedBackslashBeforeTag = parse(
    makePlan(["| AC-1 | 1 | \\\\[required-behavior] `node --version` |"]),
  );
  assert.deepEqual(escapedBackslashBeforeTag.problems, []);
  assert.equal(escapedBackslashBeforeTag.acs[0].check.witness_polarity, "required-behavior");

  const multiRepoLegacy = parsePlan(
    [
      "## Repos",
      "- `required-behavior` — legacy repo named required-behavior",
      "- `state-preservation` — legacy repo named state-preservation",
      "",
      "## Steps",
      "1. Implement part 1.",
      "   Files: `src/part-1.mjs`",
      "   Depends on: none",
      "   Repo: required-behavior",
      "",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [required-behavior] `node --version` |",
      "| AC-2 | 1 | [state-preservation] [required-behavior](https://example.com) `node --version` |",
      "| AC-3 | 1 | [required-behavior] [forbidden-behavior] `node --version` |",
      "",
    ].join("\n"),
    process.env.PATH,
    null,
    { repos: { "required-behavior": process.cwd(), "state-preservation": process.cwd() } },
  );
  assert.deepEqual(multiRepoLegacy.problems, []);
  assert.equal(multiRepoLegacy.acs[0].repo, "required-behavior");
  assert.equal(Object.hasOwn(multiRepoLegacy.acs[0].check, "witness_polarity"), false);
  assert.equal(multiRepoLegacy.acs[1].repo, "state-preservation");
  assert.equal(Object.hasOwn(multiRepoLegacy.acs[1].check, "witness_polarity"), false);
  assert.equal(multiRepoLegacy.acs[2].repo, "required-behavior");
  assert.equal(multiRepoLegacy.acs[2].check.witness_polarity, "forbidden-behavior");

  const inlineHtmlCases = parse(
    makePlan([
      "| AC-1 | 1 | [forbidden-behavior]<!-- witness note -->(docs/witnesses.md) `node --version` |",
      "| AC-2 | 1 | See [forbidden-<wbr>behavior] `node --version` |",
      '| AC-3 | 1 | <!-- [required-behavior] --> <span title="[state-preservation]">note</span> [forbidden-behavior] `node --version` |',
      '| AC-4 | 1 | <span title="[forbidden-behavior]">note</span> `node --version` |',
    ]),
  );
  assert.deepEqual(inlineHtmlCases.problems, []);
  assert.equal(inlineHtmlCases.acs[0].check.witness_polarity, "forbidden-behavior");
  assert.equal(Object.hasOwn(inlineHtmlCases.acs[1].check, "witness_polarity"), false);
  assert.equal(inlineHtmlCases.acs[2].check.witness_polarity, "forbidden-behavior");
  assert.equal(Object.hasOwn(inlineHtmlCases.acs[3].check, "witness_polarity"), false);

  const htmlPipeNoSep = parse(
    [
      "## Steps",
      "1. Implement part 1.",
      "   Files: `src/part-1.mjs`",
      "   Depends on: none",
      "",
      "## AC trace table",
      "| AC-1 | 1 | <!-- a | b --> [forbidden-behavior] `node --version` |",
      "",
    ].join("\n"),
  );
  assert.deepEqual(htmlPipeNoSep.problems, []);
  assert.equal(htmlPipeNoSep.acs[0].check.witness_polarity, "forbidden-behavior");

  const multilineCommentCell = parse(
    [
      "## Steps",
      "1. Implement part 1.",
      "   Files: `src/part-1.mjs`",
      "   Depends on: none",
      "",
      "## AC trace table",
      "| AC-1 | 1 | [forbidden-behavior] `node --version` <!-- [required-behavior]",
      "--> |",
      "Prose <!-- [required-behavior]",
      "--> | AC-2 | 1 | [forbidden-behavior] `node --version` |",
      "",
    ].join("\n"),
  );
  assert.deepEqual(multilineCommentCell.problems, []);
  assert.equal(multilineCommentCell.acs[0].check.witness_polarity, "forbidden-behavior");
  assert.equal(multilineCommentCell.acs[1].check.witness_polarity, "forbidden-behavior");
});

test("P-6.2 parsePlan warns non-blockingly on one-sided forbidden-behavior and preserves untagged legacy plans", () => {
  const oneSided = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] `node --version` |"]),
  );
  assert.deepEqual(oneSided.problems, []);
  assert.equal(oneSided.warnings.length, 1);
  assert.match(oneSided.warnings[0], /AC-1/);
  assert.match(oneSided.warnings[0], /over-restrictive/i);

  const forbiddenWithStateOnly = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [state-preservation] `node --version` |"]),
  );
  assert.deepEqual(forbiddenWithStateOnly.problems, []);
  assert.equal(forbiddenWithStateOnly.warnings.length, 1);
  assert.match(forbiddenWithStateOnly.warnings[0], /AC-1/);
  assert.match(forbiddenWithStateOnly.warnings[0], /over-restrictive/i);

  const splitAcrossDifferentAcs = parse(
    makePlan(
      [
        "| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] `node --version` |",
        "| AC-2 | 2 | [behavioral_test] [new] [required-behavior] `node --version` |",
      ],
      { steps: 2 },
    ),
  );
  assert.deepEqual(splitAcrossDifferentAcs.problems, []);
  assert.equal(splitAcrossDifferentAcs.warnings.length, 1);
  assert.match(splitAcrossDifferentAcs.warnings[0], /AC-1/);
  assert.doesNotMatch(splitAcrossDifferentAcs.warnings[0], /AC-2/);

  const pairedSameCell = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] [required-behavior] `node --version` |"]),
  );
  assert.deepEqual(pairedSameCell.problems, []);
  assert.deepEqual(pairedSameCell.warnings, []);

  const pairedAdjacent = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test][forbidden-behavior][required-behavior] `node --version` |"]),
  );
  assert.deepEqual(pairedAdjacent.problems, []);
  assert.deepEqual(pairedAdjacent.warnings, []);
  assert.equal(pairedAdjacent.acs[0].check.check_kind, "behavioral_test");
  assert.deepEqual(pairedAdjacent.acs[0].check.witness_polarity, ["forbidden-behavior", "required-behavior"]);

  const adjacentOneSided = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test][forbidden-behavior] `node --version` |"]),
  );
  assert.deepEqual(adjacentOneSided.problems, []);
  assert.equal(adjacentOneSided.acs[0].check.check_kind, "behavioral_test");
  assert.equal(adjacentOneSided.acs[0].check.witness_polarity, "forbidden-behavior");
  assert.equal(adjacentOneSided.warnings.length, 1);
  assert.match(adjacentOneSided.warnings[0], /AC-1/);
  assert.match(adjacentOneSided.warnings[0], /over-restrictive/i);

  const pairedWithUndefinedRefBracket = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [required-behavior][unlinked] `node --version` |"]),
  );
  assert.deepEqual(pairedWithUndefinedRefBracket.problems, []);
  assert.deepEqual(pairedWithUndefinedRefBracket.warnings, []);
  assert.deepEqual(pairedWithUndefinedRefBracket.acs[0].check.witness_polarity, ["forbidden-behavior", "required-behavior"]);

  const pairedSameAcRows = parse(
    makePlan([
      "| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] `node --version` |",
      "| AC-1 | 1 | [behavioral_test] [new] [required-behavior] `node --version` |",
    ]),
  );
  assert.deepEqual(pairedSameAcRows.problems, []);
  assert.deepEqual(pairedSameAcRows.warnings, []);

  const requiredOrStateOnly = parse(
    makePlan(
      [
        "| AC-1 | 1 | [behavioral_test] [required-behavior] `node --version` |",
        "| AC-2 | 2 | [static_assertion] [state-preservation] `node --version` |",
      ],
      { steps: 2 },
    ),
  );
  assert.deepEqual(requiredOrStateOnly.problems, []);
  assert.deepEqual(requiredOrStateOnly.warnings, []);

  const legacy = parse(
    makePlan(
      [
        "| AC-1 | 1 | [behavioral_test] [new] `node --version` |",
        "| AC-2 | 2 | [regression_check] [existing] `node --version` |",
        "| AC-3 | 1, 2 | `node --version` |",
      ],
      { steps: 2 },
    ),
  );
  assert.deepEqual(legacy.problems, []);
  assert.deepEqual(legacy.warnings, []);
  for (const ac of legacy.acs) {
    assert.equal(Object.hasOwn(ac.check, "witness_polarity"), false);
  }
  assert.deepStrictEqual(legacy.acs, [
    {
      ac: "AC-1",
      steps: [1],
      check: { cmd: "node --version", check_kind: "behavioral_test", behavior: "new" },
      local: true,
    },
    {
      ac: "AC-2",
      steps: [2],
      check: { cmd: "node --version", check_kind: "regression_check", behavior: "existing" },
      local: true,
    },
    {
      ac: "AC-3",
      steps: [1, 2],
      check: { cmd: "node --version", check_kind: undefined, behavior: undefined },
      local: false,
    },
  ]);
  assert.deepStrictEqual(legacy.tasks[0].local_checks, [
    { ac: "AC-1", cmd: "node --version", check_kind: "behavioral_test", behavior: "new" },
  ]);
  assert.deepStrictEqual(legacy.mergeChecks, [
    { ac: "AC-3", cmd: "node --version", check_kind: undefined, behavior: undefined },
  ]);

  const legacyWithEscapedLink = parse(
    makePlan([
      '| AC-1 | 1 | [behavioral_test] [new] [witness guide](docs/witnesses\\(draft\\).md "See [required-behavior]") `node --version` |',
      "| AC-2 | 2 | [regression_check] [existing] `node --version` |",
      "| AC-3 | 1, 2 | `node --version` |",
    ], { steps: 2 }),
  );
  assert.deepEqual(legacyWithEscapedLink.problems, []);
  assert.deepEqual(legacyWithEscapedLink.warnings, []);
  assert.deepStrictEqual(legacyWithEscapedLink.acs, legacy.acs);

  const legacyWithHtmlBreakInLabel = parse(
    makePlan([
      "| AC-1 | 1 | [behavioral_test] [new] See [forbidden-<wbr>behavior] `node --version` |",
      "| AC-2 | 2 | [regression_check] [existing] `node --version` |",
      "| AC-3 | 1, 2 | `node --version` |",
    ], { steps: 2 }),
  );
  assert.deepEqual(legacyWithHtmlBreakInLabel.problems, []);
  assert.deepEqual(legacyWithHtmlBreakInLabel.warnings, []);
  assert.deepStrictEqual(legacyWithHtmlBreakInLabel.acs, legacy.acs);
  assert.deepStrictEqual(legacyWithHtmlBreakInLabel.tasks[0].local_checks, legacy.tasks[0].local_checks);
  assert.deepStrictEqual(legacyWithHtmlBreakInLabel.mergeChecks, legacy.mergeChecks);

  const legacyWithUnicodeIdentifierBoundary = parse(
    makePlan([
      "| AC-1 | 1 | [behavioral_test] [new] café[forbidden-behavior] [required-behavior]ñ `node --version` |",
      "| AC-2 | 2 | [regression_check] [existing] `node --version` |",
      "| AC-3 | 1, 2 | `node --version` |",
    ], { steps: 2 }),
  );
  assert.deepEqual(legacyWithUnicodeIdentifierBoundary.problems, []);
  assert.deepEqual(legacyWithUnicodeIdentifierBoundary.warnings, []);
  assert.deepStrictEqual(legacyWithUnicodeIdentifierBoundary.acs, legacy.acs);
  assert.deepStrictEqual(legacyWithUnicodeIdentifierBoundary.tasks[0].local_checks, legacy.tasks[0].local_checks);
  assert.deepStrictEqual(legacyWithUnicodeIdentifierBoundary.mergeChecks, legacy.mergeChecks);

  const falsePairingCases = [
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [required-behavior](https://example.com) `node --version` |",
      ]),
    ],
    [
      makePlan([
        '| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [witness guide](docs/witnesses\\(draft\\).md "See [required-behavior]") `node --version` |',
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [required-behavior][ref] `node --version` |",
      ]),
      "[ref]: https://example.com/ref",
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [required-behavior] `node --version` |",
      ]),
      "[required-behavior]: https://example.com/req",
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] \\[required-behavior\\] `node --version` |",
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] `[required-behavior]` `node --version` |",
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [required-<!-- witness note -->behavior] `node --version` |",
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] <!-- [required-behavior] --> `node --version` |",
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] `node --version` |",
        "| AC-1 | 1 | [behavioral_test] [required-behavior](https://example.com) `node --version` |",
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] café[required-behavior] [required-behavior]é `node --version` |",
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] `node --version` |",
        "| AC-1 | 1 | [behavioral_test] [required-behavior]ñ `node --version` |",
      ]),
    ],
    [
      makePlan([
        "| AC-1 | 1 | [behavioral_test] [forbidden-behavior] café\u0301[required-behavior] [required-behavior]𐐷 `node --version` |",
      ]),
    ],
  ];
  for (const lines of falsePairingCases) {
    const parsedCase = parse(lines.join("\n"));
    assert.deepEqual(parsedCase.problems, []);
    assert.equal(parsedCase.warnings.length, 1, lines.join("\n"));
    assert.match(parsedCase.warnings[0], /AC-1/);
    assert.match(parsedCase.warnings[0], /over-restrictive/i);
  }

  for (const cell of [
    "[required-behavior] [forbidden-behavior] `node --version`",
    "[forbidden-behavior] [required-behavior] `node --version`",
  ]) {
    const repoCollision = parsePlan(
      [
        "## Repos",
        "- `required-behavior` — legacy repo named required-behavior",
        "",
        "## Steps",
        "1. Implement part 1.",
        "   Files: `src/part-1.mjs`",
        "   Depends on: none",
        "   Repo: required-behavior",
        "",
        "## AC trace table",
        "| AC | Delivering step | Verified by |",
        "|---|---|---|",
        `| AC-1 | 1 | ${cell} |`,
        "",
      ].join("\n"),
      process.env.PATH,
      null,
      { repos: { "required-behavior": process.cwd() } },
    );
    assert.deepEqual(repoCollision.problems, []);
    assert.equal(repoCollision.warnings.length, 1, cell);
    assert.match(repoCollision.warnings[0], /AC-1/);
    assert.match(repoCollision.warnings[0], /over-restrictive/i);
  }

  const untaggedRepoPlan = parsePlan(
    [
      "## Repos",
      "- `required-behavior` — legacy repo named required-behavior",
      "",
      "## Steps",
      "1. Implement part 1.",
      "   Files: `src/part-1.mjs`",
      "   Depends on: none",
      "   Repo: required-behavior",
      "",
      "## AC trace table",
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      "| AC-1 | 1 | [required-behavior] [behavioral_test] [new] `node --version` |",
      "",
    ].join("\n"),
    process.env.PATH,
    null,
    { repos: { "required-behavior": process.cwd() } },
  );
  assert.deepEqual(untaggedRepoPlan.problems, []);
  assert.deepEqual(untaggedRepoPlan.warnings, []);
  assert.equal(Object.hasOwn(untaggedRepoPlan.acs[0].check, "witness_polarity"), false);
});
