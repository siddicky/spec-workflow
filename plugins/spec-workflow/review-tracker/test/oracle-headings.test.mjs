import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, PLUGIN_ROOT } from "./helpers/env.mjs";
import { makeRepo, runtimeFor, refused } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-oracle-headings-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");

const PREVIEW_PLAN = path.join(PLUGIN_ROOT, "skills", "spec-flow", "scripts", "preview_plan.mjs");
const DECLARATION =
  "- AC-1: reference step 1; files `ref/price.mjs`, `oracle/price.oracle.mjs`; corpus `oracle/corpus/`; min cases 200; interface price(order) in src/price.mjs";
const ENTRY = {
  ac: "AC-1",
  step: 1,
  files: ["ref/price.mjs", "oracle/price.oracle.mjs"],
  corpus: "oracle/corpus/",
  min_cases: 200,
  interface: "price(order) in src/price.mjs",
};
const NOTE = "Prices are compared in cents.";

const planWith = (...blocks) => `# Price plan
> Status: APPROVED by user on 2026-12-01

## Steps

1. **Write the reference.**
   Files: \`ref/price.mjs\`, \`oracle/price.oracle.mjs\`.
   Depends on: none
2. **Write the price.**
   Files: \`src/price.mjs\`.
   Depends on: step 1

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 2 | [behavioral_test] [new] \`node oracle/price.oracle.mjs\` |

${blocks.join("\n\n")}
`;

const repo = makeRepo(env.root, "repo", { stateDir: env.stateDir });
let planCount = 0;
const planFile = (text) => {
  const file = path.join(env.root, `headings-${++planCount}.plan.md`);
  fs.writeFileSync(file, text);
  return file;
};

const preview = (text) => {
  const ran = spawnSync(process.execPath, [PREVIEW_PLAN, planFile(text), repo], { encoding: "utf8", env: cleanChildEnv() });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);
};

const createRefusal = (text) =>
  refused(
    tools.create_impl_run.run({
      plan_path: planFile(text),
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(["AC-1", "T-1"]),
    }),
  );

const REFUSED_PLANS = [
  {
    name: "identical headings, declaration under the first",
    plan: planWith("## Reference oracles", DECLARATION, "## Reference oracles", NOTE),
    problem: 'reference oracles: 2 headings start with "Reference oracles" ("## Reference oracles", "## Reference oracles"): keep one',
  },
  {
    name: "identical headings, declaration under the second",
    plan: planWith("## Reference oracles", NOTE, "## Reference oracles", DECLARATION),
    problem: 'reference oracles: 2 headings start with "Reference oracles" ("## Reference oracles", "## Reference oracles"): keep one',
  },
  {
    name: "a longer second heading",
    plan: planWith("## Reference oracles", NOTE, "## Reference oracles (pricing)", DECLARATION),
    problem: 'reference oracles: 2 headings start with "Reference oracles" ("## Reference oracles", "## Reference oracles (pricing)"): keep one',
  },
  {
    name: "headings in different letter case",
    plan: planWith("## reference ORACLES", DECLARATION, "## Reference oracles", NOTE),
    problem: 'reference oracles: 2 headings start with "Reference oracles" ("## reference ORACLES", "## Reference oracles"): keep one',
  },
  {
    name: "a ## heading, then an underlined one",
    plan: planWith("## Reference oracles", DECLARATION, "Reference oracles (underlined)\n---", NOTE),
    problem: 'reference oracles: 2 headings start with "Reference oracles" ("## Reference oracles", "Reference oracles (underlined)"): keep one',
  },
  {
    name: "an underlined heading, then a ## one",
    plan: planWith("Reference oracles (underlined)\n---", NOTE, "## Reference oracles", DECLARATION),
    problem: 'reference oracles: 2 headings start with "Reference oracles" ("Reference oracles (underlined)", "## Reference oracles"): keep one',
  },
  {
    name: "three headings, another section between them",
    plan: planWith("## Reference oracles", DECLARATION, "## Notes", NOTE, "## Reference oracles (pricing) ##", NOTE, "  ## Reference oracles, old", NOTE),
    problem:
      'reference oracles: 3 headings start with "Reference oracles" ("## Reference oracles", "## Reference oracles (pricing) ##", "## Reference oracles, old"): keep one',
  },
];

describe("a second oracle heading is refused", () => {
  for (const { name, plan, problem } of REFUSED_PLANS) {
    test(`P-4.1 the preview lists one problem that quotes every heading: ${name}`, () => {
      const headingProblems = preview(plan).problems.filter((p) => p.startsWith("reference oracles:"));
      assert.deepEqual(headingProblems, [problem]);
    });

    test(`P-4.2 create_impl_run refuses the plan: ${name}`, async () => {
      const message = await createRefusal(plan);
      assert.ok(message.includes(problem), message);
    });
  }
});

const ACCEPTED_PLANS = {
  "P-4.3 one heading with a valid declaration": planWith("## Reference oracles", DECLARATION),
  "P-4.3 a level-three note without a declaration elsewhere": planWith("## Reference oracles", DECLARATION, "## Notes", "### Reference oracles", NOTE),
  "P-4.4 a second heading inside a fence": planWith("## Reference oracles", DECLARATION, "```\n## Reference oracles\n```"),
  "P-4.4 a second heading inside a one-line comment": planWith("## Reference oracles", DECLARATION, "<!-- ## Reference oracles -->"),
  "P-4.4 a second heading inside a comment of several lines": planWith(
    "## Reference oracles",
    DECLARATION,
    "<!--\n## Reference oracles\n\nReference oracles\n---\n-->",
  ),
};

for (const [title, plan] of Object.entries(ACCEPTED_PLANS)) {
  test(title, () => {
    const shown = preview(plan);
    assert.deepEqual(shown.reference_oracles, [ENTRY]);
    assert.deepEqual(shown.problems.filter((p) => p.startsWith("reference oracle")), []);
  });
}
