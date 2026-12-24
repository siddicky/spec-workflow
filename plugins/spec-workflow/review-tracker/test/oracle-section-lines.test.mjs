import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { initContractEnv, makeRepo, installFakeDocker, execRules, runtimeFor, drivers, write, refused, contractPlanText } from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-oracle-section-lines-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan } = await import("../server/impl.mjs");
const { parseReferenceOracleSection } = await import("../server/reference-oracle.mjs");
const call = drivers(tools).call;

const PREVIEW = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "spec-flow", "scripts", "preview_plan.mjs");
const CLAIMS = ["AC-4", "T-2"];
const FIELDS =
  "reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";
const ENTRIES = [
  {
    ac: "AC-4",
    step: 2,
    files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"],
    corpus: "test/oracle/corpus/price/",
    min_cases: 200,
    interface: "price(order) in src/price.mjs",
  },
];

const MALFORMED_ITEMS = [
  `- **AC-4**: ${FIELDS}`,
  `- \`AC-4\`: ${FIELDS}`,
  `- AC-4 ${FIELDS}`,
  `- AC-4 - ${FIELDS}`,
  `1. AC-4: ${FIELDS}`,
  `- ${FIELDS}`,
];
const UNMARKED_LINES = [`**AC-4**: ${FIELDS}`, `AC-4: ${FIELDS}`];

const cannotRead = (line) =>
  `reference oracle section: cannot read "${line}": write \`- AC-<n>: reference step <N>; files ...; corpus ...; interface ...\``;

const oraclePlan = (sectionLines) =>
  contractPlanText({
    steps: [
      { n: 2, files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"] },
      { n: 3, files: ["src/price.mjs"], depends: [2] },
    ],
    acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd: "node test/oracle/price.oracle.mjs" }],
    extra: ["## Reference oracles", "", ...sectionLines, ""].join("\n"),
  });

let seq = 0;
function setup() {
  const dir = path.join(root, `case-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  return { repo: makeRepo(dir, "repo", { stateDir }), planFile: path.join(dir, "oracle.plan.md") };
}

function previewOf({ repo, planFile }, sectionLines) {
  write(planFile, oraclePlan(sectionLines));
  const ran = spawnSync(process.execPath, [PREVIEW, planFile, repo], { encoding: "utf8", env: { ...process.env }, timeout: 60000 });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);
}

const oracleProblems = (problems) => problems.filter((p) => p.startsWith("reference oracle"));

function assertPreviewQuotes(fixture, line) {
  const shown = previewOf(fixture, [line]);
  assert.deepEqual(oracleProblems(shown.problems), [cannotRead(line)], line);
  assert.deepEqual(shown.reference_oracles, [], line);
}

async function assertCreationRefused({ repo, planFile }, line, written = line) {
  write(planFile, oraclePlan([written]));
  const err = await refused(
    call("create_impl_run", {
      plan_path: planFile,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(CLAIMS),
    }),
  );
  assert.match(err, /build preflight failed/, line);
  assert.ok(err.includes(`"${line}"`), err);
  assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false, line);
}

test("P-1.1 the preview quotes each malformed list item once and shows no oracle", () => {
  const fixture = setup();
  for (const line of MALFORMED_ITEMS) assertPreviewQuotes(fixture, line);
});

test("P-1.2 create_impl_run refuses each malformed list item with the line quoted and writes no tracker", async () => {
  const fixture = setup();
  for (const line of MALFORMED_ITEMS) await assertCreationRefused(fixture, line);
});

test("P-1.3 a declaration without a list marker is reported by the preview and refused by create_impl_run", async () => {
  const fixture = setup();
  for (const line of UNMARKED_LINES) {
    assertPreviewQuotes(fixture, line);
    await assertCreationRefused(fixture, line);
  }
});

test("P-1.4 prose, a thematic break and fenced code around a valid declaration change nothing, and * and + stay valid markers", () => {
  const fixture = setup();
  const sections = [
    [`- AC-4: ${FIELDS}`],
    [
      "One oracle guards the price rules.",
      "",
      `- AC-4: ${FIELDS}`,
      "",
      "The harness for AC-4 is written in the reference step.",
      "",
      "---",
      "",
      "```",
      "- **AC-9**: x",
      "```",
    ],
    [`* AC-4: ${FIELDS}`],
    [`+ AC-4: ${FIELDS}`],
  ];
  for (const section of sections) {
    const shown = previewOf(fixture, section);
    assert.deepEqual(shown.reference_oracles, ENTRIES, section.join("\n"));
    assert.deepEqual(oracleProblems(shown.problems), [], section.join("\n"));
  }
});

test("P-1.5 every field problem of a declaration quotes its line in the preview and in the refusal", async () => {
  const fixture = setup();
  const cases = [
    ["- AC-4: reference step 2", ["no files", "no corpus", "no interface"]],
    [`- AC-4: ${FIELDS}; seed 3`, ["unknown field seed"]],
  ];
  for (const [line, texts] of cases) {
    const shown = previewOf(fixture, [line]);
    assert.deepEqual(oracleProblems(shown.problems), texts.map((text) => `reference oracle AC-4: ${text} in "${line}"`));
    await assertCreationRefused(fixture, line);
  }
});

test("an indented malformed declaration outside a fence is reported by the preview and refused by create_impl_run", async () => {
  const fixture = setup();
  const lines = [
    `    - **AC-4**: ${FIELDS}`,
    `\t1. AC-4: ${FIELDS}`,
    `    **AC-4**: ${FIELDS}`,
    `>     - **AC-4**: ${FIELDS}`,
    `>\t\tAC-4: ${FIELDS}`,
    `-     **AC-4**: ${FIELDS}`,
  ];
  for (const line of lines) {
    const shown = previewOf(fixture, [line]);
    assert.deepEqual(oracleProblems(shown.problems), [cannotRead(line.trim())], line);
    assert.deepEqual(shown.reference_oracles, [], line);
    await assertCreationRefused(fixture, line.trim(), line);
  }
});

test("an indented valid declaration is an entry", () => {
  const fixture = setup();
  for (const line of [`    - AC-4: ${FIELDS}`, `\t* AC-4: ${FIELDS}`, `-     AC-4: ${FIELDS}`]) {
    const shown = previewOf(fixture, [line]);
    assert.deepEqual(shown.reference_oracles, ENTRIES, line);
    assert.deepEqual(oracleProblems(shown.problems), [], line);
  }
});

test("indented lines inside a fence or an HTML comment of the oracle section stay hidden", () => {
  const fixture = setup();
  const hidden = [
    ["```", "    - **AC-9**: x", "```"],
    ["  ~~~", "      - **AC-9**: x", "  ~~~"],
    ["<!--", "    - **AC-9**: x", "-->"],
    ["   <!--", "    - **AC-9**: x", "   -->"],
  ];
  for (const lines of hidden) {
    const section = [`- AC-4: ${FIELDS}`, "", "Notes.", "", ...lines];
    const shown = previewOf(fixture, section);
    assert.deepEqual(shown.reference_oracles, ENTRIES, section.join("\n"));
    assert.deepEqual(oracleProblems(shown.problems), [], section.join("\n"));
  }
});

test("comment markers inside indented code hide nothing", () => {
  const shown = previewOf(setup(), [`- AC-4: ${FIELDS}`, "", "Notes.", "", "    <!--", "    - **AC-9**: x", "    -->"]);
  assert.deepEqual(shown.reference_oracles, ENTRIES);
  assert.deepEqual(oracleProblems(shown.problems), [cannotRead("- **AC-9**: x")]);
});

test("a fence keeps its boundaries when an indented line precedes it", () => {
  const section = [`-     AC-4: ${FIELDS}`, "Notes.", "   ~~~", "- **AC-8**: x", "   ~~~", "**AC-9**: x"];
  const shown = previewOf(setup(), section);
  assert.deepEqual(shown.reference_oracles, ENTRIES);
  assert.deepEqual(oracleProblems(shown.problems), [cannotRead("**AC-9**: x")]);
});

test("indented code in another section stays hidden", () => {
  const plan = oraclePlan([`    - AC-4: ${FIELDS}`]);
  const protectedSection = ["## Protected paths", "", "    - `src/hidden.mjs`", "", "- `src/shown.mjs`", ""].join("\n");
  const parsed = parsePlan(`${plan}\n${protectedSection}`, process.env.PATH, root);
  assert.deepEqual(parsed.protectedPaths, ["src/shown.mjs"]);
  assert.deepEqual(parsed.referenceOracles, ENTRIES);
});

test("every other list item and every line that starts with an AC id is one problem quoting the trimmed line", () => {
  const lines = [
    "-",
    "- none",
    "  * nested note",
    "+ note",
    "2) AC-4: x",
    `> - AC-4: ${FIELDS}`,
    "> > 1. note",
    "`AC-1`: x",
    "-AC-1: x",
    "### AC-1",
    "AC-1 is checked by the harness.",
    "| AC-1 | x |",
    "[AC-1] x",
    "~~AC-1~~: x",
    "_AC-1: x_",
    "_AC-1_: x",
    "__AC-1__: x",
    "___AC-1___: x",
    "**_AC-1_**: x",
    "> _AC-1_ is quoted",
  ];
  for (const line of lines) {
    assert.deepEqual(parseReferenceOracleSection(line), { entries: [], problems: [cannotRead(line.trim())] }, line);
  }
  assert.deepEqual(parseReferenceOracleSection(lines.join("\n")).problems, lines.map((line) => cannotRead(line.trim())));
});

test("thematic breaks and prose that does not start with an AC id are ignored", () => {
  const lines = [
    "---",
    "- - -",
    "* * *",
    "***",
    "_ _ _",
    "  -  -  -  ",
    "The AC-4 oracle.",
    "See AC-4: reference step 2",
    "AC-4a is no AC id",
    "AC-4_ is a fixture label.",
    "**AC-4_ is a fixture label.**",
    "_AC-4_5_ is a fixture label.",
    "__AC-4_label__ is a fixture label.",
    "**Note** on AC-4",
    "-5 degrees",
    "1.5 times",
    "> quoted prose",
  ];
  assert.deepEqual(parseReferenceOracleSection(lines.join("\n")), { entries: [], problems: [] });
});
