import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";
import { familyOf } from "../server/model-family.mjs";

const env = setupTestEnv("rt-mutation-review-");
after(env.cleanup);

/** The only Codex that a program started here can find. It notes every model call and answers with the text it is given. */
const codex = path.join(env.root, "codex");
fs.writeFileSync(codex, `#!${process.execPath}
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(2);
if (command === "sandbox") process.exit(process.env.STAND_IN_HAS_NO_PROFILE ? 1 : 0);
const ofLane = Object.keys(process.env).filter((name) => /^SPEC_(LANE|APPROVED)_|PIDFILE$/.test(name));
fs.appendFileSync(process.env.STAND_IN_CALLS, JSON.stringify({ command, args, ofLane, pid: process.pid, cwd: process.cwd(), prompt: fs.readFileSync(0, "utf8") }) + "\\n");
if (process.env.STAND_IN_ANSWER === undefined) setInterval(() => {}, 1000);
else console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: process.env.STAND_IN_ANSWER } }));
`, { mode: 0o755 });
process.env.CODEX_BIN = codex;
delete process.env.CODEX_COMPANION_MODEL;

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { takeDigests } = await import(path.join(SCRIPTS, "guard-replay.mjs"));
const { addMutation, changesOf, decideMutation, mutationFolder, withReview } = await import(path.join(SCRIPTS, "mutation-results.mjs"));
const { reviewChanges } = await import(path.join(SCRIPTS, "mutation-review.mjs"));

const GO = 'Go: "one call" for KI-1';
const AUTHOR = "claude-opus-5-6";
const REASON = "the rule never reads this amount again";
const LINE_9 = "Budget.tla:9: Amounts == 1..3";
const PROOF = `${LINE_9} BECAUSE ${REASON}`;
const read = (file) => fs.readFileSync(file, "utf8");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const keyOf = ({ file, id }) => `${file}:${id}`;
const { model: buildModel, effort: buildEffort } = JSON.parse(execFileSync(process.execPath, [path.join(TRACKER_ROOT, "bin/model-config.mjs"), "build", "codex"], { encoding: "utf8", env: cleanChildEnv() }));

const guard = createMutationGuard(path.join(env.root, "repo"));
const { specsDir, slug, id: ki, modelDir, conformanceDir } = guard;
const commit = guard.repo.head();
const request = { specsDir, slug, id: ki, folder: conformanceDir, modelDir, repo: guard.repo.dir, commit };
const digests = takeDigests(request);
const folder = mutationFolder(specsDir, slug, ki);
const [caught, first, second, third] = changesOf(modelDir, guard.view);
const reviewFileOf = (id) => path.join(folder, `${id}.review.json`);

/** Stores a result with one caught change and the `others`, each as `[change, outcome]`. */
function storeResult(others = [[first, "open"]]) {
  const changes = [[caught, "caught"], ...others].map(([{ file, id, line, before, after: now }, outcome]) =>
    ({ file, id, line, before, after: now, outcome, by: "comparison", detail: `Broken.cfg: only the changed model can take Spend(${id})` }));
  return addMutation(folder, { commit, digests, changes }, []);
}

/** Has a result reviewed by a stand-in that gives `answer`, and tells what it was asked. */
async function review(id, answer, options = {}) {
  const calls = [];
  const ask = async ({ prompt, model, effort }) => {
    calls.push({ prompt, model, effort, stored: JSON.parse(read(reviewFileOf(id))) });
    return typeof answer === "string" ? { answer } : answer;
  };
  const reviewed = reviewChanges({ folder, id, author: AUTHOR, go: GO, request, modelDir, digests, ask, ...options });
  return { calls, ...await reviewed.catch((err) => ({ refusal: err.message })) };
}

async function assertRefused(id, reason, options) {
  const before = fs.readdirSync(folder);
  const { calls, refusal } = await review(id, `CHANGE ${keyOf(first)}: HARMLESS — ${PROOF}`, options);
  assert.match(refusal ?? "not refused", reason);
  assert.deepEqual(calls, []);
  assert.deepEqual(fs.readdirSync(folder), before);
}

/** What an answer leaves of a result with one open change, after the call and read again from the two stored files alone. */
async function outcomeAfter(answer) {
  const id = storeResult();
  const { changes } = await review(id, answer);
  const [result, stored] = [path.join(folder, `${id}.json`), reviewFileOf(id)].map((file) => JSON.parse(read(file)));
  assert.deepEqual(withReview(result.changes, stored), changes);
  return { outcome: changes[1].outcome, isComplete: decideMutation(changes).isComplete };
}

const CLOSED = { outcome: "harmless, reviewed", isComplete: true };
const OPEN = { outcome: "open", isComplete: false };

test("P-9.4 one HARMLESS line that copies a line of the model, a configuration or the code and gives a reason closes the change", async () => {
  for (const evidence of [
    PROOF,
    `Budget.tla:11:   Overdrawn == left < 0   BECAUSE ${REASON}`,
    `Budget.tla:9: \`Amounts == 1..3\` BECAUSE ${REASON}`,
    `Budget.tla:10: left <= 1 THEN "low" BECAUSE ${REASON}`,
    `Rules.tla:4: NeverOverdrawn == ~Overdrawn BECAUSE ${REASON}`,
    `Broken.cfg:5: CheckFunds = FALSE BECAUSE ${REASON}`,
    `src/spend.mjs:2: if (amount > account.left) return false; BECAUSE ${REASON}`,
    `${request.repo}/src/spend.mjs:3: account.left -= amount; BECAUSE ${REASON}`,
    "Budget.tla:9: Amounts == 1..3 BECAUSE nothing reads it again",
  ]) assert.deepEqual(await outcomeAfter(`CHANGE ${keyOf(first)}: HARMLESS — ${evidence}\n`), CLOSED, evidence);
});

test("P-9.4 a HARMLESS line without a true copy of the line it cites, or without a reason, leaves the change open", async () => {
  for (const [what, evidence] of [
    ["a copy that differs in one sign", `Budget.tla:9: Amounts == 1..4 BECAUSE ${REASON}`],
    ["a copy without the underscore of the line", `Budget.tla:31: Spec == Init /\\ [][Next]vars BECAUSE ${REASON}`],
    ["a copy with other blanks inside the line", `Budget.tla:11:   Overdrawn  ==\tleft < 0   BECAUSE ${REASON}`],
    ["a copy in other letters", `Budget.tla:9: amounts == 1..3 BECAUSE ${REASON}`],
    ["a copy of another line", `Budget.tla:11: Amounts == 1..3 BECAUSE ${REASON}`],
    ["a copy with more behind it", `Budget.tla:9: Amounts == 1..3 and more BECAUSE ${REASON}`],
    ["a part of 19 characters", `Budget.tla:10: left <= 1 THEN "low BECAUSE ${REASON}`],
    ["a part with a gap", `Budget.tla:10: Level == IF left <= 1 ELSE "ok" BECAUSE ${REASON}`],
    ["no copy", `Budget.tla:9: BECAUSE ${REASON}`],
    ["an empty line", `Budget.tla:8: BECAUSE ${REASON}`],
    ["an empty line in backticks", `Budget.tla:8: \`\` BECAUSE ${REASON}`],
    ["no BECAUSE", `${LINE_9} ${REASON}`],
    ["because in small letters", `${LINE_9} because ${REASON}`],
    ["no reason", `${LINE_9} BECAUSE `],
    ["a reason of three words", `${LINE_9} BECAUSE nobody reads it`],
    ["AFFECTS in the reason", `${PROOF}, or else __AFFECTS__`],
    ["NOT SURE in the reason", `${PROOF}, but I am NOT SURE`],
    ["a file without a line", `Budget.tla: Amounts == 1..3 BECAUSE ${REASON}`],
    ["a line that the model does not have", `Budget.tla:900: Amounts == 1..3 BECAUSE ${REASON}`],
    ["line 0", `src/spend.mjs:0: account.left -= amount; BECAUSE ${REASON}`],
    ["a range", `Budget.tla:9-10: Amounts == 1..3 BECAUSE ${REASON}`],
    ["a number that goes on", `Budget.tla:9x: Amounts == 1..3 BECAUSE ${REASON}`],
    ["words before the place", `see ${PROOF}`],
    ["the place behind the reason", `${REASON} BECAUSE ${LINE_9}`],
    ["a configuration that is not there", `Broken.Other.cfg:5: CheckFunds = FALSE BECAUSE ${REASON}`],
    ["a file that is not covered", `src/other.mjs:3: account.left -= amount; BECAUSE ${REASON}`],
    ["a covered file without its folder", `spend.mjs:3: account.left -= amount; BECAUSE ${REASON}`],
    ["a path elsewhere that ends in the covered one", `/elsewhere/src/spend.mjs:3: account.left -= amount; BECAUSE ${REASON}`],
    ["a model file by its full path", `${modelDir}/${PROOF}`],
  ]) assert.deepEqual(await outcomeAfter(`CHANGE ${keyOf(first)}: HARMLESS — ${evidence}`), OPEN, what);
});

test("P-9.4 every other answer leaves the change open, and the result is not complete", async () => {
  const line = `CHANGE ${keyOf(first)}: `;
  const harmless = `${line}HARMLESS — ${PROOF}`;
  const other = `CHANGE ${keyOf(caught)}: HARMLESS — ${PROOF}`;
  for (const [what, answer] of [
    ["no evidence", `${line}HARMLESS`],
    ["an empty evidence", `${line}HARMLESS — `],
    ["only a reason", `${line}HARMLESS — ${REASON}`],
    ...["\n", "\r\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"].map((end) =>
      [`evidence behind the line end ${JSON.stringify(end)}`, `${line}HARMLESS —${end}${PROOF}`]),
    ["AFFECTS", `${line}AFFECTS — ${PROOF}`],
    ["NOT SURE", `${line}NOT SURE — ${PROOF}`],
    ["a line about another change", `CHANGE ${keyOf(first)}.7: HARMLESS — ${PROOF}`],
    ["the same line twice", `${harmless}\n${harmless}`],
    ["a second line that says otherwise", `${harmless}\n${line}AFFECTS — I was wrong`],
    ["prose that names it without CHANGE", `${harmless}\nOn second thought __${keyOf(first)}__ matters.`],
    ["prose that names it by its id", `${harmless}\nOn second thought ${first.id} matters.`],
    ["prose with its id in capitals and Markdown", `${harmless}\nOn second thought **${first.id.toUpperCase().replace("@", "`@`")}** matters.`],
    ["prose with its id behind a file that no change has", `${harmless}\nOn second thought Budgets.tla:${first.id} matters.`],
    ["its id in its own reason", `${harmless}, so ${first.id} is fine`],
    ["its id in the reason of another change", `${harmless}\n${other}, unlike ${keyOf(first)}`],
    ["a verdict on it inside the line of another change", `${harmless}\n${other}; CHANGE ${keyOf(first)}: __AFFECTS__ — the rule`],
    ["a second line in another form", `${harmless}\n**Change \`${keyOf(first)}\`**: affects the rule`],
  ]) assert.deepEqual(await outcomeAfter(answer), OPEN, what);
});

test("P-9.4 plain Markdown around the head of the one HARMLESS line does not change what it says", async () => {
  const name = keyOf(first);
  for (const answer of [
    `- CHANGE ${name}: HARMLESS — ${PROOF}`,
    `1. CHANGE \`${name}\`: HARMLESS — ${PROOF}`,
    `CHANGE __${name}__: HARMLESS — ${PROOF}`,
    `**CHANGE ${name}: HARMLESS** — ${PROOF}`,
    `**CHANGE ${name}: HARMLESS —** ${PROOF}`,
    `* **CHANGE \`${name}\`:** HARMLESS — ${PROOF}`,
    `**CHANGE ${name}: HARMLESS — ${PROOF}**`,
  ]) assert.deepEqual(await outcomeAfter(answer), CLOSED, answer);
});

test("P-9.4 an id behind the file of another module is that module's change, and names that Markdown makes alike close nothing", () => {
  const outcomesOf = (files, answer) => {
    const open = files.map((file) => ({ file, id: "number@9:12.1", outcome: "open" }));
    return withReview(open, { answer, cited: { "Budget.tla:9": "Amounts == 1..3" } }).map(({ outcome }) => outcome);
  };
  const closing = `CHANGE Budget.tla:number@9:12.1: HARMLESS — ${PROOF}`;
  assert.deepEqual(outcomesOf(["Budget.tla", "Rules.tla"], `${closing}\nCHANGE Rules.tla:number@9:12.1: NOT SURE — no idea`), ["harmless, reviewed", "open"]);
  assert.deepEqual(outcomesOf(["Budget.tla", "Bud_get.tla"], closing), ["open", "open"]);
});

test("P-9.4 a stored review closes a change only with the text of the cited line, which it keeps without the rest of the file", async () => {
  const id = storeResult();
  const answer = `CHANGE ${keyOf(first)}: HARMLESS — ${PROOF}\nCHANGE ${keyOf(caught)}: HARMLESS — Budget.tla:900: x BECAUSE ${REASON}`;
  const { changes } = await review(id, answer);
  assert.equal(changes[1].detail, PROOF);
  const { cited, ...withoutTexts } = JSON.parse(read(reviewFileOf(id)));
  assert.deepEqual(cited, { "Budget.tla:9": "Amounts == 1..3" });
  const result = JSON.parse(read(path.join(folder, `${id}.json`)));
  for (const stored of [withoutTexts, { ...withoutTexts, places: { configurations: [], lines: { "Budget.tla": 40 } } }]) {
    assert.deepEqual(withReview(result.changes, stored), result.changes);
  }
});

test("P-9.4 a review settles open and timed-out changes only", async () => {
  const id = storeResult([[first, "timed out"], [second, "open"], [third, "not judged"]]);
  const { changes } = await review(id, [caught, first, third].map((change) => `CHANGE ${keyOf(change)}: HARMLESS — ${PROOF}`).join("\n"));
  assert.deepEqual(changes.map(({ outcome }) => outcome), ["caught", "harmless, reviewed", "open", "not judged"]);
});

test("P-9.4 a missing author, an unknown one and one of Codex's own family are refused before the call", async () => {
  const id = storeResult();
  await assertRefused(id, /no --author/, { author: undefined });
  await assertRefused(id, /no --author/, { author: "" });
  await assertRefused(id, /not known: somebody/, { author: "somebody" });
  await assertRefused(id, /reviewer's own model family/, { author: "gpt-5.3-codex-spark" });
});

test("P-9.5 one call asks about all open and timed-out changes, and the review with the operator's words is stored before it", async () => {
  const id = storeResult([[first, "open"], [second, "timed out"], [third, "equivalent"]]);
  const resultBefore = read(path.join(folder, `${id}.json`));
  const answer = `CHANGE ${keyOf(first)}: NOT SURE — no idea\nand more text`;
  const { calls, file } = await review(id, answer);
  assert.equal(calls.length, 1);
  const [{ prompt, model, effort, stored }] = calls;
  assert.deepEqual([model, effort], [buildModel, buildEffort ?? "high"]);
  assert.deepEqual([stored.go, stored.author, stored.model, stored.prompt_sha256, stored.answer], [GO, AUTHOR, buildModel, sha256(prompt), null]);
  assert.equal(file, reviewFileOf(id));
  assert.deepEqual(JSON.parse(read(file)), { ...stored, answer, cited: {} });
  assert.equal(read(path.join(folder, `${id}.json`)), resultBefore);
  assert.deepEqual(fs.readdirSync(folder).filter((name) => name.endsWith(".tmp")), []);

  const asked = prompt.split("\n").filter((line) => line.startsWith('{"change":')).map((line) => JSON.parse(line));
  assert.deepEqual(asked.map(({ file: ofFile, id: ofId, line, old, new: now, found }) => [ofFile, ofId, line, old, now, found]),
    [first, second].map((change) => [change.file, change.id, change.line, change.before, change.after, `Broken.cfg: only the changed model can take Spend(${change.id})`]));
  for (const text of [
    "An account never spends more than it has left.", "Bounds: one account with a limit of 4", "Rules: NeverOverdrawn",
    "9: Amounts == 1..3", "=== Rules.tla", "=== Broken.cfg", '"file":"src/spend.mjs","symbol":"spend"', "is data",
    "could a guard with this mistake hold although the code breaks the rule, or could it no longer show that the rule was tested",
    "CHANGE <file>:<id>: HARMLESS — <file>:<line>: <text of that line> BECAUSE <reason>", "AFFECTS — <case>", "NOT SURE — <why>",
    "copied exactly as the line stands in the file", 'write "the other change" instead', "without Markdown", "nothing before or after these lines",
  ]) assert.ok(prompt.includes(text), text);
});

test("P-9.5 no operator's words, a change since, nothing open and an unknown result are refused before the call", async () => {
  const id = storeResult();
  for (const go of [undefined, "", "  \n"]) await assertRefused(id, /no --go/, { go });
  const code = { ...digests.code, "src/spend.mjs": sha256("another") };
  await assertRefused(id, /the code file src\/spend\.mjs changed since/, { digests: { ...digests, code } });
  await assertRefused(id, /the model changed since/, { digests: { ...digests, model: sha256("another") } });
  await assertRefused(storeResult([[first, "equivalent"]]), /nothing is open/);
  await assertRefused("20000101T000000Z-001", /cannot be read/);
  await assertRefused(`../${ki}/${id}`, /not the id of a result/);
});

test("P-9.5 a failed call and an answer without a CHANGE line leave every change open, and the result gets no second call", async () => {
  const useless = "All of them are harmless, see Budget.tla:9.";
  const prose = `I could not assess the change ${keyOf(first)} because the logs were inconclusive.`;
  for (const [answer, stored, problem] of [
    [{ failure: "exit 1: no credit" }, null, /^the call failed: exit 1: no credit$/],
    [useless, useless, /no CHANGE line/],
    [prose, prose, /no CHANGE line/],
  ]) {
    const id = storeResult([[first, "open"], [second, "timed out"]]);
    const reviewed = await review(id, answer);
    assert.equal(reviewed.calls.length, 1);
    assert.match(reviewed.problem, problem);
    assert.deepEqual(reviewed.changes.map(({ outcome }) => outcome), ["caught", "open", "timed out"]);
    const text = read(reviewFileOf(id));
    assert.deepEqual([JSON.parse(text).answer, JSON.parse(text).go], [stored, GO]);
    await assertRefused(id, /has a review already; a new mutation run is needed before another review/);
    assert.equal(read(reviewFileOf(id)), text);
  }
});

test("P-9.4 an answer with a line that is no verdict settles nothing, and the message names the first such line, cut short", async () => {
  const verdict = `CHANGE ${keyOf(first)}: HARMLESS — ${PROOF}`;
  const long = `I take that back ${"and ".repeat(200)}TAIL`;
  const commented = `CHANGE ${keyOf(caught)}: AFFECTS — <!-- the rest is hidden`;
  for (const [answer, named] of [
    [`${verdict}\n${long}\nA second stray line.`, "I take that back"],
    [`${verdict}\n${commented}`, commented.slice(0, 30)],
  ]) {
    const { changes, problem } = await review(storeResult(), answer);
    assert.ok(problem.includes(named), problem);
    assert.doesNotMatch(problem, /TAIL|second stray|no CHANGE line/);
    assert.equal(changes[1].outcome, "open");
  }
});

test("P-9.4 a verdict line that Markdown can make an example or hide settles nothing, and the copied text of the line may have the same signs", () => {
  const open = [{ file: "Budget.tla", id: "number@9:12.1", outcome: "open" }];
  const outcomeOf = (answer, copied = "Amounts == 1..3") =>
    withReview(open, { answer, cited: { "Budget.tla:9": copied } })[0].outcome;
  const verdict = (copied = "Amounts == 1..3", reason = REASON) =>
    `CHANGE ${keyOf(open[0])}: HARMLESS — Budget.tla:9: ${copied} BECAUSE ${reason}`;

  for (const start of ["", "   ", "- ", "+   ", "1) ", "  12.  **"])
    assert.equal(outcomeOf(`${start}${verdict()}`), "harmless, reviewed", JSON.stringify(start));
  for (const start of ["-\t", "-     ", "`", "- `"])
    assert.equal(outcomeOf(`${start}${verdict()}`), "open", JSON.stringify(start));
  for (const sign of ["```", "~~~", "<br>", "</p>", "<!x", "<?x", "![x](y)"]) {
    assert.equal(outcomeOf(verdict(undefined, `${REASON} ${sign}`)), "open", sign);
    const copied = `Note == "the text ${sign} stays"`;
    assert.equal(outcomeOf(verdict(copied), copied), "harmless, reviewed", sign);
  }
});

test("the family of a model follows from its name, and an unknown name has none", () => {
  for (const [model, family] of [
    ["claude-sonnet-5-6", "claude"], ["anthropic/claude-opus-5-6", "claude"], ["us.anthropic.claude-opus-5-6", "claude"],
    ["gpt-6.2-sol", "gpt"], ["gemini-4-neon-high", "gemini"], ["grok-4.7-build-fast", "grok"], ["muse-wonder-1.0", "muse"],
    ["claude/gpt-6.2-sol", "gpt"], ["not-claude-1", null], ["o3", null], ["default", null], ["", null], [null, null], [undefined, null],
  ]) assert.equal(familyOf(model), family, String(model));
});

const realJava = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));

/** The real checker for the unchanged model; one that fails for a change of `Budget.tla`, and that sees a broken rule for any other. */
function standInJava() {
  const bin = path.join(env.root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
case "$*" in *tlc2.TLC*) ;; *) exec '${realJava}' "$@" ;; esac
cmp -s Budget.tla '${modelDir}/Budget.tla' || exit 1
if ! cmp -s Rules.tla '${modelDir}/Rules.tla'; then
  echo 'Error: Invariant NeverOverdrawn is violated.'; echo 'Finished in 00s at (2026-12-26 10:00:00)'; exit 12
fi
exec '${realJava}' -XX:TieredStopAtLevel=1 "$@"
`, { mode: 0o755 });
  return bin;
}

const bin = standInJava();
const callsFile = path.join(env.root, "calls");
const callsMade = () => (fs.existsSync(callsFile) ? read(callsFile).trimEnd().split("\n").map((line) => JSON.parse(line)) : []);

function runCommand(script, options = [], extraEnv = {}, onStart = () => {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(SCRIPTS, script), specsDir, slug, ki, modelDir, "--commit", commit, ...options], {
      cwd: env.root, stdio: ["ignore", "pipe", "pipe"],
      env: cleanChildEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, STAND_IN_CALLS: callsFile, ...extraEnv }),
    });
    const printed = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", (text) => { printed[name] += text; });
    child.once("close", (exit) => resolve({ exit, lines: printed.stdout.trimEnd().split("\n"), ...printed }));
    onStart(child);
  });
}

async function replayAndMutate() {
  const replayed = await runCommand("guard-replay.mjs");
  assert.equal(replayed.exit, 0, replayed.stdout + replayed.stderr);
  const ended = await runCommand("guard-mutate.mjs", ["--jobs", "8"]);
  return { ...ended, id: /([^/]+)\.json$/m.exec(ended.stdout)?.[1] };
}

const mutated = replayAndMutate();

test("P-9.5 a run with open changes calls no model, and the command asks Codex once, read-only and with Daybreak off", async () => {
  const { exit, stdout, stderr, id } = await mutated;
  assert.equal(exit, 1, stdout + stderr);
  assert.match(stdout, /^open: [1-9]\d* caught, .* [1-9]\d* open$/m);
  assert.deepEqual(callsMade(), []);

  const asked = ["--review", id, "--author", AUTHOR];
  for (const [options, reason] of [
    [asked, /^refused: there is no --go/],
    [[...asked, "--go", ""], /^refused: there is no --go/],
    [["--review", id, "--go", GO], /^refused: there is no --author/],
    [["--go", GO, "--author", AUTHOR], /^refused: --author and --go belong to a --review/],
  ]) {
    const refused = await runCommand("guard-mutate.mjs", options, { STAND_IN_ANSWER: "" });
    assert.deepEqual([refused.exit, refused.stdout], [3, ""]);
    assert.match(refused.stderr, reason);
  }
  const unprotected = await runCommand("guard-mutate.mjs", [...asked, "--go", GO], { STAND_IN_ANSWER: "", STAND_IN_HAS_NO_PROFILE: "1" });
  assert.deepEqual([unprotected.exit, unprotected.stdout], [3, ""]);
  assert.match(unprotected.stderr, /^refused: the installed Codex does not take the read-only profile: exit 1$/m);
  assert.equal(fs.existsSync(reviewFileOf(id)), false);
  assert.deepEqual(callsMade(), []);

  const open = JSON.parse(read(path.join(folder, `${id}.json`))).changes.filter(({ outcome }) => outcome === "open");
  const answer = open.map((change) => `CHANGE ${keyOf(change)}: HARMLESS — ${PROOF}`).join("\n");
  const ofLane = { SPEC_LANE_META: path.join(env.root, "lane.json"), SPEC_LANE_CONFIG: path.join(env.root, "lane-config.json"), SPEC_RALPH_CHILD_PIDFILE: path.join(env.root, "pidfile"), SPEC_APPROVED_MODEL: "another" };
  const reviewed = await runCommand("guard-mutate.mjs", [...asked, "--go", GO], { STAND_IN_ANSWER: answer, ...ofLane });
  assert.equal(reviewed.exit, 0, reviewed.stdout + reviewed.stderr);
  assert.match(reviewed.lines.at(-1), new RegExp(`^complete: \\d+ caught, 0 equivalent, ${open.length} harmless by review, .* 0 open$`));
  assert.deepEqual(reviewed.lines.filter((line) => line.startsWith("harmless, reviewed: ")),
    open.map(({ file, line, before, after: now }) => `harmless, reviewed: ${file}:${line}: "${before}" changed to "${now}": ${PROOF}`));

  const again = await runCommand("guard-mutate.mjs", [...asked, "--go", GO], { STAND_IN_ANSWER: answer });
  assert.equal(again.exit, 3);
  assert.match(again.stderr, /has a review already/);

  const calls = callsMade();
  assert.equal(calls.length, 1);
  const [{ command, args, cwd, prompt, ofLane: seen }] = calls;
  assert.deepEqual([command, cwd, seen], ["exec", guard.repo.dir, []]);
  assert.equal(args[args.indexOf("--model") + 1], buildModel);
  const settings = args.filter((_, n) => args[n - 1] === "--config");
  for (const setting of ["daybreak=false", 'sandbox_mode="read-only"', `model_reasoning_effort="${buildEffort ?? "high"}"`]) assert.ok(settings.includes(setting), setting);
  assert.equal(args.join(" ").includes("danger-full-access"), false);
  assert.ok(open.every((change) => prompt.includes(`"change":"${keyOf(change)}"`)));
  const stored = JSON.parse(read(reviewFileOf(id)));
  assert.deepEqual([stored.go, stored.model, stored.answer], [GO, buildModel, answer]);
  assert.equal(stored.prompt_sha256, sha256(prompt.slice(0, prompt.indexOf("\n\n## Read-only lane rule"))));
});

test("the companion gives a read-only lane without its profile full access, and with --require-read-only it starts no Codex", () => {
  const companion = path.join(TRACKER_ROOT, "companions/codex/2.1.0/scripts/codex-companion.mjs");
  const calls = path.join(env.root, "fallback");
  const laneEnv = Object.fromEntries(Object.entries(cleanChildEnv()).filter(([name]) => !/^SPEC_(LANE|APPROVED|RALPH)_/.test(name)));
  const runLane = (...options) => spawnSync(process.execPath, [companion, "task", "--read-only", ...options, "--fresh", "Look at the fixture."], {
    cwd: guard.repo.dir, encoding: "utf8", env: { ...laneEnv, STAND_IN_CALLS: calls, STAND_IN_ANSWER: "seen", STAND_IN_HAS_NO_PROFILE: "1" },
  });

  const required = runLane("--require-read-only");
  assert.deepEqual([required.status, required.stdout, fs.existsSync(calls)], [1, "", false]);
  assert.match(required.stderr, /permission profile unavailable \(exit 1\)/);

  const lane = runLane();
  assert.deepEqual([lane.status, lane.stdout], [0, "seen"]);
  assert.match(lane.stderr, /running this read-only lane with full access\n.* read-only \(fallback: full access\) /);
  const { args } = JSON.parse(read(calls));
  assert.equal(args[args.indexOf("--sandbox") + 1], "danger-full-access");
});

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return process.platform !== "linux" || !/^State:\s+Z/m.test(read(`/proc/${pid}/status`));
  } catch {
    return false;
  }
}

test("P-9.5 a review that is stopped ends Codex, stays without an answer and says that a new run is needed", async () => {
  await mutated;
  const id = storeResult();
  const calls = path.join(env.root, "stopped");
  const onStart = (child) => {
    const look = setInterval(() => {
      if (!fs.existsSync(calls)) return;
      clearInterval(look);
      child.kill("SIGTERM");
    }, 50);
    child.once("close", () => clearInterval(look));
  };
  const { exit, lines, stderr } = await runCommand("guard-mutate.mjs", ["--review", id, "--author", AUTHOR, "--go", GO], { STAND_IN_CALLS: calls }, onStart);
  assert.equal(exit, 2, stderr);
  assert.match(lines.at(-1), /^no result: the command was stopped by SIGTERM; a new mutation run is needed before another review/);
  assert.equal(JSON.parse(read(reviewFileOf(id))).answer, null);
  const { pid } = JSON.parse(read(calls));
  for (let tries = 0; tries < 100 && isAlive(pid); tries++) await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.equal(isAlive(pid), false);
});
