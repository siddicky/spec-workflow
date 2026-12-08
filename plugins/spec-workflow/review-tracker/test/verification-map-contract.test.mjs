// S03 step 9 (AC-10): docs/verification-maps.md is the contract S05 consumes. Its examples pass the validators, its
// classification table equals the plan's Context table, and the credit code lives in one module.
// Test names that start with a pin id (P-10.n) are the pins the AC-10 check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateShape, validateExecution, validateCredit, validateCleanup,
  TOP_KEYS, FEATURE_KEYS, STEP_KEYS, EXECUTION_KEYS, CREDIT_KEYS, CLEANUP_KEYS, CLASSIFICATIONS,
} from "../server/verification-map.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const DOC = fs.readFileSync(path.join(TRACKER, "../../../docs/verification-maps.md"), "utf8");

// the (condition, result) rows of the plan's Context table, in order, copied from the plan (not imported from the module)
const PLAN_ROWS = [
  ["Launch failed or no approved recipe", "environment_blocked"],
  ["Doctor ownership or revision check failed", "instance_mismatch"],
  ["Doctor environment-hash or readiness check failed", "environment_blocked"],
  ["Doctor helper-digest check failed, or a `precondition` Drive step failed", "procedure_drift"],
  ["An `action` or evidence step failed, and `credit.json` has no entry for this feature id", "unclassified"],
  ["Same failure, the feature id has a credit entry: the control run (the **current** procedure at the credited revision) passes", "product_defect"],
  ["Same, control's Launch or Doctor ownership, revision, environment or readiness check fails (spec D10)", "environment_blocked"],
  ["Same, control's Doctor helper-digest check fails", "unclassified"],
  ["Same, control fails elsewhere", "procedure_drift"],
  ["Every phase ok", "pass"],
];
const CREDIT_SENTENCE = "A feature is credited only by `run --approve` after a run classified `pass` whose cleanup record has `ok: true` and an empty `residual`.";

// the json example that follows `<!-- example: <name> -->`
function example(name) {
  const marker = `<!-- example: ${name} -->\n\`\`\`json\n`;
  const start = DOC.indexOf(marker);
  assert.notEqual(start, -1, `the doc has the ${name} example`);
  assert.equal(DOC.split(marker).length, 2, `exactly one ${name} example`);
  const from = start + marker.length;
  return JSON.parse(DOC.slice(from, DOC.indexOf("\n```", from)));
}

// the text of the `## <title>` section, up to the next `## ` heading
function section(title) {
  const start = DOC.indexOf(`\n## ${title}\n`);
  assert.notEqual(start, -1, `the doc has a ${title} section`);
  const from = start + 1;
  const next = DOC.indexOf("\n## ", from + 1);
  return DOC.slice(from, next === -1 ? undefined : next);
}

const clone = (v) => JSON.parse(JSON.stringify(v));

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(p);
    else if (entry.isFile()) yield p;
  }
}

test("P-10.2 only server/verification-map.mjs defines recordCredit or mentions credit.json in server and bin", () => {
  const allowed = path.join(TRACKER, "server/verification-map.mjs");
  const defines = /\bfunction\s*\*?\s*recordCredit\b|\b(?:const|let|var)\s+recordCredit\b|\brecordCredit\s*[:=]|^\s*(?:async\s+)?recordCredit\s*\([^)]*\)\s*\{/m;
  const scanned = [...files(path.join(TRACKER, "server")), ...files(path.join(TRACKER, "bin"))];
  assert.ok(scanned.includes(allowed));
  const own = fs.readFileSync(allowed, "utf8");
  assert.match(own, defines, "the module defines recordCredit");
  assert.ok(own.includes("credit.json"), "the module names credit.json");
  const offenders = scanned.filter((f) => f !== allowed).filter((f) => {
    const text = fs.readFileSync(f, "utf8");
    return defines.test(text) || text.includes("credit.json");
  });
  assert.deepEqual(offenders, []);
});

test("P-10.3 the contract doc's examples, classification table, credit sentence and key coverage match the module", () => {
  // manifest example
  const manifest = example("manifest");
  assert.deepEqual(validateShape(manifest), []);
  const deletions = {
    "a feature's launch": (m) => delete m.features[0].launch,
    "a step's expected": (m) => delete m.features[0].doctor[0].expected,
    "the top schema_version": (m) => delete m.schema_version,
  };
  for (const [what, remove] of Object.entries(deletions)) {
    const broken = clone(manifest);
    remove(broken);
    assert.notDeepEqual(validateShape(broken), [], `deleting ${what} fails validateShape`);
  }

  // execution and credit examples
  const execution = example("execution");
  const credit = example("credit");
  assert.deepEqual(Object.keys(execution), EXECUTION_KEYS);
  assert.deepEqual(Object.keys(credit), CREDIT_KEYS);
  assert.deepEqual(validateExecution(execution), []);
  assert.deepEqual(validateCredit(credit), []);
  const executionMutations = {
    "feature_sha256 abc": (r) => { r.feature_sha256 = "abc"; },
    "classification ok": (r) => { r.classification = "ok"; },
    "phases.drive.steps an object": (r) => { r.phases.drive.steps = {}; },
  };
  for (const [what, mutate] of Object.entries(executionMutations)) {
    const broken = clone(execution);
    mutate(broken);
    assert.notDeepEqual(validateExecution(broken), [], `${what} fails validateExecution`);
  }
  const brokenCredit = clone(credit);
  brokenCredit.features[Object.keys(brokenCredit.features)[0]].credited_at = 5;
  assert.notDeepEqual(validateCredit(brokenCredit), [], "credited_at 5 fails validateCredit");

  // classification table
  const rows = section("Classifications").split("\n").filter((l) => l.startsWith("|")).map((l) => l.slice(1, l.lastIndexOf("|")).split(/ \| /).map((c) => c.trim()));
  assert.deepEqual(rows[0], ["Condition", "Result"]);
  assert.match(section("Classifications"), /\| Condition \| Result \|/);
  const body = rows.slice(2).map(([condition, result]) => [condition, result.replace(/^`|`$/g, "")]);
  assert.deepEqual(body, PLAN_ROWS);
  assert.deepEqual(new Set(Object.keys(CLASSIFICATIONS)), new Set(PLAN_ROWS.map(([, result]) => result)));

  // cleanup example
  const cleanup = example("cleanup");
  assert.deepEqual(Object.keys(cleanup), CLEANUP_KEYS);
  assert.deepEqual(validateCleanup(cleanup), []);
  assert.notDeepEqual(validateCleanup({ ...clone(cleanup), residual: "left" }), [], "residual as a string fails validateCleanup");

  // credit sentence
  assert.ok(section("Credit").includes(CREDIT_SENTENCE), "the Credit section has the credit sentence");

  // every manifest key is mentioned
  for (const key of [...TOP_KEYS, ...FEATURE_KEYS, ...STEP_KEYS]) assert.ok(DOC.includes(`\`${key}\``), `the doc mentions ${key}`);
});
