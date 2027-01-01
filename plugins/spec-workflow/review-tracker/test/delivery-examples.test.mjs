import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanChildEnv, initGitRepo, setupTestEnv } from "./helpers/env.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-delivery-");

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan } = await import("../server/impl.mjs");
const { engineeringProfiles } = await import("../server/verification-tier.mjs");
const { ownerQuestions } = await import("../server/ship-record.mjs");

const read = (file) => fs.readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8");
const fences = (text) => [...text.matchAll(/^ *```[a-z]*\n([\s\S]*?)^ *```$/gm)].map((match) => match[1]);
const skill = (name) => read(`plugins/spec-workflow/skills/${name}/SKILL.md`);
const casesUnder = (block, call) => {
  const lines = block.split("\n");
  const heading = lines.indexOf(`### ${call}`);
  if (heading < 0) return [];
  const below = lines.slice(heading + 1);
  const next = below.findIndex((line) => line.startsWith("#"));
  return below.slice(0, next < 0 ? below.length : next).map((line) => line.split("|")[1]?.trim());
};

test("P-10.1 the fix round example gives each of its two findings a bug-fix profile", () => {
  const plans = fences(read("docs/plan-format.md")).filter((block) => block.startsWith("# Review round "));
  assert.equal(plans.length, 1, "the guide has one fix round plan");
  const repo = initGitRepo(path.join(T.root, "export"), { "src/export/json.ts": "export {};\n", "src/cli.ts": "export {};\n" });
  const parsed = parsePlan(plans[0], process.env.PATH, repo);
  const profiles = engineeringProfiles(plans[0], parsed.acs, parsed.tasks);
  assert.deepEqual([...parsed.problems, ...parsed.twin_problems, ...profiles.problems], []);
  assert.equal(parsed.tasks.length, 2);
  assert.equal(new Set(parsed.tasks.flatMap((task) => task.ac_refs)).size, 2);
  for (const task of parsed.tasks) {
    assert.equal(task.ac_refs.length, 1);
    const [ac] = task.ac_refs;
    assert.equal(profiles.tasksById[task.id]?.name, "bug-fix");
    assert.deepEqual(profiles.tasksById[task.id].claims, { "failing-before": ac, "passing-after": ac });
  }
});

test("P-4.2 the example known issue of a failure table names a table of the guide and is marked for the owner", () => {
  const blocks = fences(read("docs/plan-format.md"));
  const rows = blocks.flatMap((block) => [...block.matchAll(/^\| (KI-\d+) \| plan failure table: ([^|]+?) \|.*$/gm)]);
  assert.ok(rows.length, "the guide has an example known issue of a failure table");
  for (const [row, id, call] of rows) {
    const tabled = blocks.some((block) => ["lost", "late", "repeated", "after a switch"].every((name) => casesUnder(block, call).includes(name)));
    assert.ok(tabled, `the guide has a table for ${call}`);
    assert.deepEqual(ownerQuestions(row), [{ id }]);
  }
});

test("P-7.1 the marked example row of the known-issues file is an owner question", () => {
  const examples = fences(skill("spec-deep-dive")).filter((block) => block.startsWith("# Known issues:"));
  assert.equal(examples.length, 1);
  assert.deepEqual(ownerQuestions(examples[0]), [{ id: "KI-2" }]);
});

const namedArguments = (text) =>
  [...text.matchAll(/record_ship_decision (\{[^`]*\})/g)].flatMap(([, call]) => {
    const answers = /answers: \[\{([^}]*)\}\]/.exec(call)?.[1] ?? "";
    const top = call.replace(/\[\{[^}]*\}\]/, "").replace(/^\{|\}$/g, "");
    const names = (list) => list.split(",").map((part) => part.split(":")[0].trim()).filter(Boolean);
    return [...names(top).map((name) => ({ name })), ...names(answers).map((name) => ({ name, of: "answers" }))];
  });

test("P-7.3 the skills name only arguments of record_ship_decision and options of migration-check.mjs", () => {
  const schema = tools.record_ship_decision.schema;
  for (const name of ["spec-flow", "spec-ralph"]) {
    const named = namedArguments(skill(name));
    assert.ok(named.length, `${name} names the arguments`);
    for (const argument of named) {
      const properties = argument.of ? schema.properties[argument.of].items.properties : schema.properties;
      assert.ok(Object.hasOwn(properties, argument.name), `${name}: ${argument.name} is not in the schema`);
    }
  }

  const section = /^\*\*Migration numbers\.\*\*[\s\S]*?(?=^\*\*Owner questions|^\*\*Self-test)/m.exec(skill("spec-flow"))?.[0] ?? "";
  const options = new Set(section.match(/--[\w-]+/g));
  assert.ok(options.has("--head"));
  const script = fileURLToPath(new URL("../bin/migration-check.mjs", import.meta.url));
  for (const option of options) {
    const run = spawnSync(process.execPath, [script, option], { cwd: T.root, encoding: "utf8", env: cleanChildEnv() });
    assert.match(run.stdout, /^cannot check: /, `the script gives no answer to ${option}`);
    assert.doesNotMatch(run.stdout, /Unknown option/, `${option} is not accepted`);
  }
});
