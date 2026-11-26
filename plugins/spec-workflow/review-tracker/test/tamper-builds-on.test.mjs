import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, STEP_CLIP, tamperFailures } from "../server/impl.mjs";

// A one-step plan whose step text is `lines`; the task's step_text is what the tamper guard searches.
const stepTextOf = (lines) => {
  const plan = [
    "## Steps",
    "",
    "1. Change the loader.",
    ...lines.map((l) => `   ${l}`),
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
    "",
    "## Protected paths",
    "",
    "- `fixtures/**` golden outputs",
  ].join("\n");
  const { tasks, protectedPaths } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(protectedPaths, ["fixtures/**"]);
  return tasks[0].step_text;
};

const protectedEdit = (step_text, path = "fixtures/golden.json") =>
  tamperFailures({ changed_files: [{ path, status: "M" }] }, { step_text }, ["fixtures/**"]).map((f) => f.path);
const scriptEdit = (step_text, path) =>
  tamperFailures({ check_inputs_modified: [{ path, status: "M", is_program: true, ac: "AC-1", cmd: `node ${path}` }] }, { step_text }, []).map((f) => f.path);

test("a protected path cited only on Builds on is not named by the step: changing it is a tamper failure", () => {
  const text = stepTextOf(["Builds on: `fixtures/golden.json`", "Files: `src/loader.mjs`"]);
  assert.deepEqual(protectedEdit(text), ["fixtures/golden.json"]);
});

test("a protected path cited on a Builds on bullet continuation is not named either", () => {
  const text = stepTextOf(["Builds on:", "- `fixtures/golden.json`", "Files: `src/loader.mjs`"]);
  assert.deepEqual(protectedEdit(text), ["fixtures/golden.json"]);
});

test("a protected path named in the step's own Files line or prose stays exempt", () => {
  assert.deepEqual(protectedEdit(stepTextOf(["Builds on: nothing (new)", "Files: `fixtures/golden.json`"])), []);
  assert.deepEqual(protectedEdit(stepTextOf(["Builds on: `fixtures/golden.json`", "Regenerate fixtures/golden.json with the new loader.", "Files: `src/loader.mjs`"])), []);
});

test("a check's own script cited only on Builds on and modified is a tamper failure; named in Files it is exempt", () => {
  assert.deepEqual(scriptEdit(stepTextOf(["Builds on: `scripts/check-a.mjs`", "Files: `src/loader.mjs`"]), "scripts/check-a.mjs"), ["scripts/check-a.mjs"]);
  assert.deepEqual(scriptEdit(stepTextOf(["Builds on: nothing (new)", "Files: `scripts/check-a.mjs`"]), "scripts/check-a.mjs"), []);
});

test("a basename that appears only on the Builds on line does not exempt a file", () => {
  const text = stepTextOf(["Builds on: `lib/golden.json`", "Files: `src/loader.mjs`"]);
  // fixtures/golden.json shares the basename golden.json with the cited lib/golden.json
  assert.deepEqual(protectedEdit(text), ["fixtures/golden.json"]);
  assert.deepEqual(scriptEdit(text, "other/golden.json"), ["other/golden.json"]);
  // naming the basename outside the Builds on line exempts it, as before
  assert.deepEqual(protectedEdit(stepTextOf(["Builds on: `lib/golden.json`", "Files: `src/golden.json`"])), []);
});

test("a Builds on value that lies entirely past the step clip does not name a protected path either", () => {
  const plan = [
    "## Steps",
    "",
    "1. Change the loader.",
    `   ${"x".repeat(STEP_CLIP + 50)}`,
    "   Builds on:",
    "   - `fixtures/golden.json`",
    "   Files: `src/loader.mjs`",
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    "| AC-1 | 1 | `node --version` |",
    "",
    "## Protected paths",
    "",
    "- `fixtures/**` golden outputs",
  ].join("\n");
  const { tasks, protectedPaths } = parsePlan(plan, process.env.PATH, process.cwd(), null, "HEAD");
  assert.deepEqual(tasks[0].builds_on, ["fixtures/golden.json"]);
  const hits = (task) => tamperFailures({ changed_files: [{ path: "fixtures/golden.json", status: "M" }] }, task, protectedPaths).map((f) => f.path);
  assert.deepEqual(hits(tasks[0]), ["fixtures/golden.json"]);
  // a task stored before names_text existed keeps the old behaviour (step_text is searched); it must not crash
  const { names_text, ...old } = tasks[0];
  assert.equal(typeof names_text, "string");
  assert.deepEqual(hits(old), ["fixtures/golden.json"]);
});
