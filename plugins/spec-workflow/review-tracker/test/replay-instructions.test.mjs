import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN_ROOT, setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-instructions-");
after(env.cleanup);

const { visibleLines } = await import("../server/impl.mjs");
const { addResult, conformanceFolder, modelAndCode } = await import("../../skills/spec-guard/scripts/replay-results.mjs");

const RULES = [
  "A replay runs the repo's own code: run it only after the operator's Go.",
  "`not established` is never reported as agreeing.",
  "Never change a model to accept a run that breaks the rule: that run is a defect in the code.",
];
const INPUT_RULES = [
  "An input is written from what the driver did before the call, never from the call's result.",
  "cannot bring about on the real code is left out of the scenarios",
];
const VIEW_KEYS = ["control_runs", "driver", "runs", "schema_version", "timeout_sec", "view"];
const REPLAY_COMMAND = "node ${CLAUDE_SKILL_DIR}/scripts/guard-replay.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>]";
const CHANGES_COMMAND = "node ${CLAUDE_SKILL_DIR}/scripts/guard-changes.mjs <specs dir>";
const LINE_TEXTS = {
  agrees: "agreed with the code at <sha12> in <n> runs (replay <id>)",
  "not compared": "model not compared with the code",
  "not established": "model not compared with the code: <reason>",
  disagrees: "disagrees with the code (replay <id>, run <r>, line <l>)",
  changed: "no longer current: <what> changed since replay <id>",
};

const linesOf = (file) => visibleLines(fs.readFileSync(path.join(PLUGIN_ROOT, "skills", "spec-guard", file), "utf8").split("\n"));
const includes = (text, part) => assert.ok(text.includes(part), `missing: ${part}`);

function replaySection(file) {
  const lines = linesOf(file);
  const from = lines.indexOf("## Replay: compare the model with the code");
  assert.notEqual(from, -1, `${file} has no section on the replay`);
  const length = lines.slice(from + 1).findIndex((line) => line.startsWith("## "));
  return lines.slice(from, length === -1 ? undefined : from + 1 + length);
}

const codeSpans = (lines) => lines.flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map(([, code]) => code));
const objectsIn = (lines) => codeSpans(lines).filter((code) => /^\{"(?:run|schema_version|edits)"/.test(code)).map((code) => JSON.parse(code.replace(", ...]", "]")));

for (const file of ["SKILL.md", "property-checks.md"]) {
  test(`P-13.1 the replay section of ${file} has the three rules and the rule about inputs`, () => {
    const text = replaySection(file).join("\n").replaceAll("**", "");
    for (const sentence of [...RULES, ...INPUT_RULES]) includes(text, sentence);
  });

  test(`P-13.1 the replay section of ${file} shows the driver's lines, the view and the edit`, () => {
    const lines = replaySection(file);
    const shown = objectsIn(lines);
    const logged = shown.filter((one) => Object.hasOwn(one, "run"));
    assert.equal(logged[0].action, "Init");
    assert.deepEqual(logged.at(-1), { run: 1, end: true });
    assert.equal(new Set(logged.map((one) => one.run)).size, 1, "the lines are not of one run");
    for (const line of logged.slice(0, -1)) {
      const { refused, ...always } = line;
      assert.deepEqual(Object.keys(always), ["run", "action", "inputs", "state"]);
      assert.ok(Object.keys(line.state).length > 0, "a line shows no state");
      assert.ok(refused === undefined || refused === true);
    }
    assert.equal(logged[0].refused, undefined);
    const steps = logged.slice(1, -1);
    assert.ok(steps.some((step) => !Object.hasOwn(step, "refused")), "no step that was taken is shown");
    for (const step of steps) for (const key of ["action", "inputs", "state"]) assert.ok(Object.hasOwn(step, key), `a step has no ${key}`);
    assert.ok(steps.some((step) => step.refused === true), "no refused step is shown");
    includes(lines.join("\n"), '{"$set": [...]}');

    const view = shown.find((one) => Object.hasOwn(one, "view"));
    assert.deepEqual(Object.keys(view).sort(), VIEW_KEYS);
    const { edits: [edit] } = shown.find((one) => Object.hasOwn(one, "edits"));
    assert.deepEqual(Object.keys(edit), ["file", "before", "after"]);
  });
}

test("P-13.1 SKILL.md holds the replay command and the command that lists past rule changes", () => {
  assert.ok(codeSpans(replaySection("SKILL.md")).includes(REPLAY_COMMAND), "the replay section does not show the replay command");
  assert.ok(codeSpans(linesOf("SKILL.md")).includes(CHANGES_COMMAND), "the command that lists past rule changes is not shown");
});

test("P-13.1 SKILL.md holds the texts of the model and code line as the recorder writes them", () => {
  const specsDir = path.join(env.root, "specs");
  const commit = "a".repeat(40);
  const sha = (digit) => digit.repeat(64);
  const digests = { model: sha("1"), driver: sha("2"), view: sha("3"), edit: sha("4"), code: { "src/a.mjs": sha("5") } };
  const ask = (id, now = digests) => modelAndCode({ specsDir, slug: "demo", id, digests: now });
  const store = (id, verdict, reason, firstRejected) =>
    addResult(conformanceFolder(specsDir, "demo", id), { verdict, reason, commit, repo: specsDir, facts: { runs: 120, first_rejected: firstRejected }, digests });

  const agreed = store("KI-1", "agrees", null, null);
  const disagreed = store("KI-2", "disagrees", "run 7, line 3: the model cannot take Record with {}", { run: 7, line: 3 });
  const undecided = "only 40 of 120 runs are different, and 100 are needed";
  store("KI-4", "not established", undecided, null);
  const written = {
    agrees: ask("KI-1").text.replace(commit.slice(0, 12), "<sha12>").replace("120", "<n>").replace(agreed, "<id>"),
    "not compared": ask("KI-3").text,
    "not established": ask("KI-4").text.replace(undecided, "<reason>"),
    disagrees: ask("KI-2").text.replace(disagreed, "<id>").replace("run 7", "run <r>").replace("line 3", "line <l>"),
    changed: ask("KI-1", { ...digests, driver: sha("6") }).text.replace("the driver", "<what>").replace(agreed, "<id>"),
  };
  assert.deepEqual(written, LINE_TEXTS);
  const section = replaySection("SKILL.md").join("\n");
  for (const text of Object.values(written)) includes(section, `\`model and code: ${text}\``);
});
