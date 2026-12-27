import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, PLUGIN_ROOT } from "./helpers/env.mjs";
import { makeRepo, runtimeFor, refused } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-oracle-unread-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan } = await import("../server/impl.mjs");
const { parseReferenceOracleSection, scannedLines } = await import("../server/reference-oracle.mjs");

const PREVIEW_PLAN = path.join(PLUGIN_ROOT, "skills", "spec-flow", "scripts", "preview_plan.mjs");
const FIELDS =
  "reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";
const DECLARATION = `- AC-4: ${FIELDS}`;
const ENTRY = {
  ac: "AC-4",
  step: 2,
  files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"],
  corpus: "test/oracle/corpus/price/",
  min_cases: 200,
  interface: "price(order) in src/price.mjs",
};
const SECTION = "## Reference oracles";
const NOTES = "## Notes";
const FORM = "`- AC-<n>: reference step <N>; files ...; corpus ...; interface ...`";
const unread = (line) =>
  `reference oracle declaration that is not read: "${line}": write it as ${FORM} in the plan's one "## Reference oracles" section, outside HTML`;

const unreadable = (line) => `reference oracle section: cannot read "${line}": write ${FORM}`;

const planWith = (...blocks) => `# Price plan
> Status: APPROVED by user on 2026-12-01

## Steps

1. **Write the price.**
   Files: \`src/price.mjs\`.
   Depends on: step 2
2. **Write the reference.**
   Files: \`src/ref/price.mjs\`, \`test/oracle/price.oracle.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-4 | 1 | [behavioral_test] [new] \`node test/oracle/price.oracle.mjs\` |

${blocks.join("\n\n")}
`;

const repo = makeRepo(env.root, "repo", { stateDir: env.stateDir });
let planCount = 0;
const planFile = (text) => {
  const file = path.join(env.root, `unread-${++planCount}.plan.md`);
  fs.writeFileSync(file, text);
  return file;
};

const preview = (text) => {
  const ran = spawnSync(process.execPath, [PREVIEW_PLAN, planFile(text), repo], { encoding: "utf8", env: cleanChildEnv() });
  assert.equal(ran.status, 0, ran.stderr);
  const { problems, reference_oracles } = JSON.parse(ran.stdout);
  return { all: problems, problems: problems.filter((p) => p.startsWith("reference oracle")), oracles: reference_oracles };
};

const createRefusal = (text) =>
  refused(
    tools.create_impl_run.run({
      plan_path: planFile(text),
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(["AC-4", "T-1", "T-2"]),
    }),
  );

const reports = (title, plan, line, oracles = []) =>
  test(title, () => {
    const shown = preview(plan);
    assert.deepEqual(shown.problems, [unread(line)]);
    assert.deepEqual(shown.oracles, oracles);
  });

const staysQuiet = (title, plan, oracles) =>
  test(title, () => {
    const shown = preview(plan);
    assert.deepEqual(shown.problems, []);
    assert.deepEqual(shown.oracles, oracles);
  });

test("the plan these tests change gives one oracle and no problem", () => {
  const shown = preview(planWith(SECTION, DECLARATION));
  assert.deepEqual(shown.all, []);
  assert.deepEqual(shown.oracles, [ENTRY]);
});

describe("a comment between the list marker and the AC id", () => {
  for (const line of [`- <!-- TODO -->AC-4: ${FIELDS}`, `- <!-- TODO --> AC-4: ${FIELDS}`]) {
    reports(`P-5.1 is reported with its comment: ${line.slice(0, 24)}`, planWith(SECTION, line), line);
  }
});

const UNDER_HTML = {
  "directly under <br>": [`<br>\n${DECLARATION}`, DECLARATION],
  "directly under <details>": [`<details>\n${DECLARATION}\n</details>`, DECLARATION],
  "after a comment on its own line": [`<!-- x -->${DECLARATION}`, `<!-- x -->${DECLARATION}`],
  "after the end of a comment begun on the line before": [`<!-- x\n-->${DECLARATION}`, `-->${DECLARATION}`],
  "after <div> on its own line": [`<div>${DECLARATION}`, `<div>${DECLARATION}`],
  "after an empty comment": [`<!-->${DECLARATION}`, `<!-->${DECLARATION}`],
  "after an empty comment with three dashes": [`<!--->${DECLARATION}`, `<!--->${DECLARATION}`],
  "after a tag that spans two lines in a quote": [`> <div\n> class="x">AC-4: ${FIELDS}`, `> class="x">AC-4: ${FIELDS}`],
  "after a tag with an attribute name Markdown does not know": [`<div @click="a > b">AC-4: ${FIELDS}`, `<div @click="a > b">AC-4: ${FIELDS}`],
  "after a tag with an open quote": [`<div title="x>AC-4: ${FIELDS}`, `<div title="x>AC-4: ${FIELDS}`],
  "under a tag that is never closed": ["<div\n- AC-4: reference step 2; interface a -> b", "- AC-4: reference step 2; interface a -> b"],
  "with a line break tag after the AC id": [`<div>AC-4<br>${FIELDS}`, `<div>AC-4<br>${FIELDS}`],
};

describe("a declaration hidden by HTML", () => {
  for (const [name, [block, line]] of Object.entries(UNDER_HTML)) {
    reports(`P-5.2 is reported ${name}`, planWith(SECTION, block), line);
  }
});

const WRAPPED_HEADING = "Reference\noracles (pricing)\n---";
const OTHER_HEADINGS = [
  "### Reference oracles",
  "# Reference oracles",
  "Reference oracles\n---",
  "Reference oracles\n===",
  "## 5. Reference oracles",
  "## **Reference oracles**",
  "## Reference oracle",
  "- ## Reference oracles",
  "> ## Reference oracles",
];
const OTHER_DECLARATION = DECLARATION.replace("AC-4", "AC-5");

describe("a declaration outside the oracle section", () => {
  for (const heading of OTHER_HEADINGS) {
    reports(`P-5.3 is reported under ${JSON.stringify(heading)}`, planWith(heading, DECLARATION), DECLARATION);
  }
  reports(
    "P-5.3 is reported under another section while the oracle section is read",
    planWith(SECTION, DECLARATION, NOTES, OTHER_DECLARATION),
    OTHER_DECLARATION,
    [ENTRY],
  );
  reports(
    "P-5.3 is reported when it repeats the line the oracle section reads",
    planWith(SECTION, DECLARATION, NOTES, DECLARATION),
    DECLARATION,
    [ENTRY],
  );
  reports(
    "P-5.3 is reported under an underlined heading wrapped over two lines",
    planWith(WRAPPED_HEADING, DECLARATION, SECTION),
    DECLARATION,
  );
  test("P-5.3 is reported once for each line, in plan order, after the section's own problems", () => {
    const shown = preview(planWith(NOTES, DECLARATION, SECTION, "- AC-6", "### More", `<br>\n${OTHER_DECLARATION}`));
    assert.deepEqual(shown.problems, [
      `reference oracle section: cannot read "- AC-6": write ${FORM}`,
      unread(DECLARATION),
      unread(OTHER_DECLARATION),
    ]);
  });
});

const OTHER_FORMS = [
  `**AC-4**: ${FIELDS}`,
  `\`AC-4\`: ${FIELDS}`,
  `1. AC-4 ${FIELDS}`,
  `1) AC-4) ${FIELDS}`,
  `- [ ] AC-4: ${FIELDS}`,
  `- [x] AC-4: ${FIELDS}`,
  `> AC-4 - ${FIELDS}`,
  `* AC-4 \u2014 ${FIELDS}`,
  `+ ~~AC-4~~. ${FIELDS}`,
  `### AC-4: ${FIELDS}`,
  "- AC-4: _reference step 2_; files",
  "- AC-4: REFERENCE Step 2; files",
  `<b>AC-4</b>: ${FIELDS}`,
  `    ${DECLARATION}`,
  `    - <!-- TODO --> AC-4: ${FIELDS}`,
];
const INDENTED_SPAN = `    <span>AC-4: ${FIELDS}</span>`;
const REPEATED_TAG = `<b>AC-4: ${FIELDS}</b>`;

describe("a declaration in another form", () => {
  for (const line of OTHER_FORMS) {
    reports(`P-5.4 is reported under Notes: ${line.slice(0, 32)}`, planWith(NOTES, line), line.trim());
  }
  reports("P-5.4 is reported in the oracle section as an indented span", planWith(SECTION, INDENTED_SPAN), INDENTED_SPAN.trim());
  reports(
    "P-5.4 is reported when the line before shows the same tag as text",
    planWith(NOTES, `Write \\<b> here\n${REPEATED_TAG}`),
    REPEATED_TAG,
  );
});

const TEMPLATE_ATTRIBUTES = [
  '@click="open"',
  ':class="{ wide: a > b }"',
  "#ref",
  '[value]="price"',
  '(click)="open()"',
  '*ngIf="a > b"',
  "{...props}",
];
const TAGGED_LINES = {
  "before the AC id": (tag) => `${tag}AC-4: ${FIELDS}</span>`,
  "between the AC id and its fields": (tag) => `AC-4: ${tag}${FIELDS}</span>`,
  "around the AC number": (tag) => `AC-${tag}4</span>: ${FIELDS}`,
  "between the words of its first field": (tag) => `AC-4: reference${tag}step 2</span>; files`,
  "before and after the AC id": (tag) => `${tag}AC-4</span>: ${tag}${FIELDS}</span>`,
};
const READ_AS_WRITTEN = "P-5.4 indented code in the oracle section";
const LINE_KINDS = {
  "P-5.4 a paragraph under Notes": [NOTES, (line) => line],
  "P-5.4 a list item under Notes": [NOTES, (line) => `- ${line}`],
  "P-5.4 a task in a quote under Notes": [NOTES, (line) => `> - [ ] ${line}`],
  "P-5.4 indented code under Notes": [NOTES, (line) => `    ${line}`],
  [READ_AS_WRITTEN]: [SECTION, (line) => `    ${line}`],
  "P-5.2 an HTML block under Notes": [NOTES, (line) => `<details>\n${line}\n</details>`],
  "P-5.2 an HTML block in the oracle section": [SECTION, (line) => `<details>\n${line}\n</details>`],
};

describe("a declaration with a template tag on its line", () => {
  for (const [kind, [heading, place]] of Object.entries(LINE_KINDS)) {
    test(`${kind} is reported wherever the tag stands`, () => {
      for (const [where, tagged] of Object.entries(TAGGED_LINES)) {
        for (const attribute of TEMPLATE_ATTRIBUTES) {
          const line = tagged(`<span ${attribute}>`);
          const block = place(line);
          const written = block.split("\n").find((text) => text.includes(line)).trim();
          const { problems, referenceOracles } = parsePlan(planWith(heading, block), process.env.PATH, repo);
          const refusedByReader = kind === READ_AS_WRITTEN && line.startsWith("AC-4");
          assert.deepEqual(
            problems.filter((p) => p.startsWith("reference oracle")),
            [refusedByReader ? unreadable(written) : unread(written)],
            `${where}: ${attribute}`,
          );
          assert.deepEqual(referenceOracles, []);
        }
      }
    });
  }

  const tagged = `<span @click="open">AC-4: ${FIELDS}</span>`;
  reports("P-5.4 is reported as a paragraph of the oracle section", planWith(SECTION, tagged), tagged);
  for (const line of [`- ${tagged}`, `AC-4: <span @click="open">${FIELDS}</span>`]) {
    test(`P-5.4 is refused by the oracle section's reader: ${line.slice(0, 32)}`, () => {
      const shown = preview(planWith(SECTION, line));
      assert.deepEqual(shown.problems, [unreadable(line)]);
      assert.deepEqual(shown.oracles, []);
    });
  }
  test("P-5.4 is refused by the oracle section's reader when the tag follows the AC id of a list item", () => {
    const line = `- AC-4: <span @click="open">${FIELDS}</span>`;
    const shown = preview(planWith(SECTION, line));
    assert.ok(shown.problems.length > 0);
    assert.ok(shown.problems.every((problem) => problem.includes(line)), shown.problems.join("\n"));
    assert.deepEqual(shown.oracles, []);
  });

  const tagEnd = `@click="open">AC-4: ${FIELDS}</span>`;
  reports("P-5.4 is reported after a tag begun on the line before in a list item", planWith(NOTES, `- <span\n  ${tagEnd}`), tagEnd);
  reports("P-5.2 is reported after a tag begun on the line before in an HTML block", planWith(NOTES, `<div\n${tagEnd}`), tagEnd);
  reports(
    "P-5.2 is reported under a tag whose attribute holds the start of a comment",
    planWith(NOTES, `<div :title="'<!--'">\n${DECLARATION}\n</div>`),
    DECLARATION,
  );
  for (const line of ["AC-4: reference<br>step 2; files", '`<span @click="open">AC-4: reference step 2']) {
    reports(`P-5.4 is reported in doubt: ${line}`, planWith(NOTES, line), line);
  }
});

const COMMENT_OPENER = `[title]="'<!--'"`;
const SPLIT_DECLARATIONS = {
  "the AC id": `AC<span #ref>-4</span>: ${FIELDS}`,
  "the AC number": `AC-<span #ref>4</span>: ${FIELDS}`,
  "the first field word": `AC-4: ${FIELDS.replace("reference", "refer<span #ref>ence</span>")}`,
  "the second field word": `AC-4: ${FIELDS.replace("step", "st<span #ref>ep</span>")}`,
  "the task box": `- [<span #ref> </span>] AC-4: ${FIELDS}`,
  "every part": `- [<b #a>x</b>] A<b #b>C-</b>4<b #c>:</b> ref<b #d>erence</b> s<b #e>tep</b> 2; files`,
};
const SPLIT_PLACES = {
  "P-5.4 a paragraph": (line) => line,
  "P-5.4 a list item": (line) => `- ${line}`,
  "P-5.4 a quote": (line) => `> ${line}`,
  "P-5.4 indented code": (line) => `    ${line}`,
  "P-5.2 an HTML block": (line) => `<details>\n${line}\n</details>`,
  "P-5.2 an HTML block in a list": (line) => `- <details>\n  ${line}\n  </details>`,
};

describe("a tag that splits a declaration", () => {
  for (const [place, blockOf] of Object.entries(SPLIT_PLACES)) {
    test(`${place} is reported whichever part the tag splits`, () => {
      for (const [part, line] of Object.entries(SPLIT_DECLARATIONS)) {
        const block = blockOf(line);
        const written = block.split("\n").find((text) => text.includes(line)).trim();
        const { problems, referenceOracles } = parsePlan(planWith(NOTES, block), process.env.PATH, repo);
        assert.deepEqual(problems.filter((p) => p.startsWith("reference oracle")), [unread(written)], part);
        assert.deepEqual(referenceOracles, []);
      }
    });
  }
});

describe("a comment opener in a quoted attribute value", () => {
  const beforeId = `- <span ${COMMENT_OPENER}>AC-4: ${FIELDS}</span> <!-- reviewed -->`;
  const beforeFields = `AC-4: <span ${COMMENT_OPENER}>${FIELDS}</span> <!-- reviewed -->`;
  const inSection = `<span ${COMMENT_OPENER}>AC-4: ${FIELDS}</span> <!-- reviewed -->`;
  reports("P-5.4 is reported with the tag before the AC id", planWith(NOTES, beforeId), beforeId);
  reports("P-5.4 is reported with the tag before the fields", planWith(NOTES, beforeFields), beforeFields);
  reports("P-5.4 is reported in the oracle section", planWith(SECTION, inSection), inSection);
  reports("P-5.4 is reported in indented code", planWith(NOTES, `    ${beforeFields}`), beforeFields);
  reports(
    "P-5.2 is reported under a tag over several lines",
    planWith(NOTES, `<details\n  ${COMMENT_OPENER}>\n${DECLARATION}\n</details>`),
    DECLARATION,
  );
});

describe("a tag over several lines", () => {
  const tagEnd = `[title]="a > b">AC-4: ${FIELDS}</span>`;
  reports("P-5.4 is reported after the tag's end in a quote", planWith(NOTES, `> See <span #ref\n> ${tagEnd}`), `> ${tagEnd}`);
  reports("P-5.4 is reported after the tag's end on a line of its own", planWith(NOTES, `- See <span #ref\n      >AC-4: ${FIELDS}`), `>AC-4: ${FIELDS}`);
  reports(
    "P-5.4 is reported when only today's visible text shows the declaration",
    planWith(NOTES, "Prices <under\n- **AC-4**<b></b>: reference step 2; files"),
    "- **AC-4**<b></b>: reference step 2; files",
  );
  reports("P-5.4 is reported under a first line of only a Unicode space", planWith(NOTES, `\u00a0\nAC-4: ${FIELDS}`), `AC-4: ${FIELDS}`);
});

const SPLIT_SPAN = '<span title="Pricing rule\n- current tier';
const TAG_REMNANTS = [
  ["P-5.4 is reported after a list item in the value", NOTES, SPLIT_SPAN, `">AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported after a list item in a template value", NOTES, '<span @title="Pricing rule\n- current tier', `">AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported after a heading in the value", SECTION, '<span :title="Pricing rule\n# Current tier', `">AC-4: ${FIELDS}</span>`],
  ["P-5.2 is reported after an empty line in the value", NOTES, '<div title="Pricing rule\n\nCurrent tier', `">AC-4: ${FIELDS}</div>`],
  ["P-5.4 is reported after a single quote", NOTES, "<span title='Pricing rule\n- current tier", `'>AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported after a list marker", NOTES, SPLIT_SPAN, `- ">AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported after a quote marker", NOTES, SPLIT_SPAN, `> ">AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported before another list marker", NOTES, SPLIT_SPAN, `"> - **AC-4**: ${FIELDS}</span>`],
  ["P-5.4 is reported after another attribute", NOTES, SPLIT_SPAN, `" class="x">AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported after an attribute that holds >", NOTES, SPLIT_SPAN, `" :wide="a > b">AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported after an attribute that holds a tag", NOTES, SPLIT_SPAN, `" class="<b>">AC-4: ${FIELDS}</span>`],
  ["P-5.4 is reported after an attribute with an open quote", NOTES, SPLIT_SPAN, `" class="x>AC-4: ${FIELDS} as "price"</span>`],
  ["P-5.9 gives no problem for a quoted declaration", NOTES, "", '"AC-4: reference step 2" is how a declaration starts'],
  ["P-5.9 gives no problem for a quoted declaration that holds >", NOTES, "", '"AC-4: reference step 2; interface a -> b" is how a declaration starts'],
  ["P-5.9 gives no problem for a whole tag in quoted text", NOTES, "", '"See <b class="x">AC-4: reference step 2</b>" is how a declaration starts'],
  ["P-5.9 gives no problem for a tag shown as code in quoted text", NOTES, "", '"`<b>`AC-4: reference step 2" is how a declaration starts'],
  ["P-5.9 gives no problem for other text after the >", NOTES, SPLIT_SPAN, `">See AC-4: ${FIELDS}</span>`],
  ["P-5.9 gives no problem in a comment", NOTES, "<!--", `">AC-4: ${FIELDS}\n-->`],
  ["P-5.9 gives no problem in a fence", NOTES, "```", `">AC-4: ${FIELDS}\n\`\`\``],
  ["P-5.9 gives no problem in a table row", NOTES, "| AC | Oracle |\n|---|---|", `">AC-4: ${FIELDS} | yes |`],
];

describe("a line that starts with the rest of a tag Markdown split", () => {
  for (const [title, heading, before, line] of TAG_REMNANTS) {
    const plan = planWith(heading, `${before}\n${line}`);
    if (title.startsWith("P-5.9")) staysQuiet(title, plan, []);
    else reports(title, plan, line);
  }
});

test("P-5.4 the scan of a line stays linear in its length", () => {
  const repeated = ["<a ", "<!--", '<a x=">" ', "<a x='\" ", '="', "`a``b```", "\\<a", "<a x=   ", "<!-- --><b>"];
  for (const part of repeated) {
    const line = part.repeat(Math.ceil(300_000 / part.length));
    for (const options of [{}, { markdown: true }, { openCommentHides: true }]) {
      const begun = performance.now();
      scannedLines(line, options);
      assert.ok(performance.now() - begun < 5_000, `${JSON.stringify(part)} ${JSON.stringify(options)}`);
    }
  }
});

const REFUSED_PLANS = {
  "a comment after the list marker": [planWith(SECTION, `- <!-- TODO -->AC-4: ${FIELDS}`), `- <!-- TODO -->AC-4: ${FIELDS}`],
  "a declaration under <details>": [planWith(SECTION, `<details>\n${DECLARATION}\n</details>`), DECLARATION],
  "a level-three heading": [planWith("### Reference oracles", DECLARATION), DECLARATION],
  "a wrapped underlined heading before the oracle section": [planWith(WRAPPED_HEADING, DECLARATION, SECTION), DECLARATION],
  "a bold AC id under Notes": [planWith(NOTES, `**AC-4**: ${FIELDS}`), `**AC-4**: ${FIELDS}`],
};

describe("create_impl_run", () => {
  for (const [name, [plan, line]] of Object.entries(REFUSED_PLANS)) {
    test(`P-5.5 refuses the plan and creates no run: ${name}`, async () => {
      const message = await createRefusal(plan);
      assert.ok(message.includes(unread(line)), message);
      assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json")), false);
    });
  }
});

describe("a problem of the oracle section", () => {
  test("P-5.6 quotes an unreadable line with the comment at its end", () => {
    const line = `- **AC-4**: ${FIELDS} <!-- check me -->`;
    assert.deepEqual(preview(planWith(SECTION, line)).problems, [`reference oracle section: cannot read "${line}": write ${FORM}`]);
  });
  test("P-5.6 quotes a declaration without its fields with the comment at its end", () => {
    const line = "- AC-4: reference step 2 <!-- check me -->";
    assert.deepEqual(preview(planWith(SECTION, line)).problems, [
      `reference oracle AC-4: no files in "${line}"`,
      `reference oracle AC-4: no corpus in "${line}"`,
      `reference oracle AC-4: no interface in "${line}"`,
    ]);
  });
  test("P-5.6 parseReferenceOracleSection returns only the entries and problems of its text", () => {
    assert.deepEqual(parseReferenceOracleSection(`${DECLARATION}\r\n- AC-5`), {
      entries: [ENTRY],
      problems: [`reference oracle section: cannot read "- AC-5": write ${FORM}`],
    });
  });
});

const HIDDEN = {
  "a one-line comment": `<!-- ${DECLARATION} -->`,
  "a comment of several lines": `<!--\n${DECLARATION}\n-->`,
  "a comment of several lines with blank lines": `<!--\n\n${DECLARATION}\n\n-->`,
  "a comment within <details>": `<details>\n<!--\n${DECLARATION}\n-->\n</details>`,
  "a comment within a line": `Prices <!--\nAC-4: ${FIELDS}\n--> are compared.`,
  "a comment within a line that ends in three dashes": `Prices <!--\nAC-4: ${FIELDS}\n---> are compared.`,
  "a backtick fence": `\`\`\`\n${DECLARATION}\n\`\`\``,
  "a tilde fence": `~~~markdown\n${DECLARATION}\n~~~`,
};

describe("a hidden declaration", () => {
  for (const [name, block] of Object.entries(HIDDEN)) {
    staysQuiet(`P-5.7 is ignored in the oracle section inside ${name}`, planWith(SECTION, DECLARATION, block), [ENTRY]);
    staysQuiet(`P-5.7 is ignored under Notes inside ${name}`, planWith(NOTES, block), []);
  }
  staysQuiet("P-5.7 is ignored in a table row under Notes", planWith(NOTES, `| AC | Oracle |\n|---|---|\n| AC-4 | ${FIELDS} |`), []);
  staysQuiet("P-5.7 is ignored in a table row without a leading pipe", planWith(NOTES, `AC | Oracle\n---|---\nAC-4: ${FIELDS} | yes`), []);
});

describe("a valid declaration in the oracle section", () => {
  staysQuiet("P-5.8 is read as before", planWith(SECTION, DECLARATION), [ENTRY]);
  staysQuiet("P-5.8 is read with a comment at its end", planWith(SECTION, `${DECLARATION} <!-- note -->`), [ENTRY]);
});

const MENTIONS = [
  `- P-4.1 [AC-4.E1] AC-4: ${FIELDS}`,
  `2. Write AC-4: ${FIELDS}`,
  `See AC-4: ${FIELDS}`,
  "AC-4 uses reference step 2",
  "AC-4: reference steps are described below",
  `\`<b>\`AC-4: ${FIELDS}`,
  `\`<b @click="open">\`AC-4: ${FIELDS}`,
  `<b @click="open">See</b> AC-4: ${FIELDS}`,
  `<div>See AC-4: ${FIELDS}</div>`,
];

describe("a line that mentions a declaration", () => {
  for (const line of MENTIONS) {
    staysQuiet(`P-5.9 gives no problem under Notes: ${line.slice(0, 32)}`, planWith(NOTES, line), []);
  }
  staysQuiet("P-5.9 gives no problem as prose in the oracle section", planWith(SECTION, DECLARATION, `See AC-4: ${FIELDS}`), [ENTRY]);
  test("P-5.9 is still refused in the oracle section when it starts with an AC id", () => {
    assert.deepEqual(preview(planWith(SECTION, "AC-4 uses reference step 2")).problems, [
      `reference oracle section: cannot read "AC-4 uses reference step 2": write ${FORM}`,
    ]);
  });
});
