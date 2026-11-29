// The guard stage's method and skill text (step 4), the section renderer's Checks line, and the runner's refusal of a temporal
// PROPERTY, which the method text promises. Labels start with the pin id (P-11.x).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const SKILLS = path.join(TD, "../../skills");
const RUNNER = path.join(SKILLS, "spec-guard/scripts/tlc-check.sh");
const FX = path.join(TD, "fixtures/tlc");
const read = (...p) => fs.readFileSync(path.join(...p), "utf8");

const METHOD = read(SKILLS, "spec-guard/property-checks.md");
const GUARD_SKILL = read(SKILLS, "spec-guard/SKILL.md");
const DEEP_DIVE = read(SKILLS, "spec-deep-dive/SKILL.md");
const FLOW = read(SKILLS, "spec-flow/SKILL.md");
const HOW = read(TD, "../../../../docs/how-it-works.md");
const BLOCKED_STATUS = "guard blocked <date> (last pass <date>)";

// visible prose: HTML comments and fenced code blocks removed
const visible = (text) => text.replace(/<!--[\s\S]*?-->/g, "").replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "");
// the contents of the fenced blocks with the given info string
const blocks = (text, lang) => [...text.matchAll(/^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm)].filter((m) => m[1].trim() === lang).map((m) => m[2]);

test("P-11.2 property-checks.md states the safety-only pass and the deadlock rule in its prose", () => {
  const prose = visible(METHOD);
  assert.match(prose, /does not establish liveness/);
  assert.ok(prose.includes("An unconditional `UNCHANGED vars` step hides deadlocks"), "the deadlock sentence");
  assert.match(prose, /pass establishes the safety invariants? within the bounds/);
  assert.match(prose, /PROPERTY directives are refused/);
  assert.ok(prose.includes("Gate the stutter on a terminal state: use a `Done` step."), "the Done recommendation");
  assert.ok(!METHOD.includes("Nothing is bound by digest"), "the old binding sentence is gone");
  assert.ok(!METHOD.includes("Idle == UNCHANGED vars"), "the unconditional Idle is gone");
});

test("P-11.2 property-checks.md's example gates its stutter on a Done step", () => {
  const body = blocks(METHOD, "tla").find((b) => /^Next ==/m.test(b));
  assert.ok(body, "a tla block defines Next");
  assert.match(body, /^Done ==\s*\/\\ done \/\\ UNCHANGED vars/m, "Done is gated on the terminal condition");
  const next = body.match(/^Next ==([\s\S]*?)(?=^\S|$(?![\s\S]))/m)[1];
  assert.match(next, /\\\/ Done\b/, "Next names Done");
  const unconditional = next.split(/\\\//).map((d) => d.trim()).filter((d) => d && d !== "Done" && /UNCHANGED\s+vars/.test(d));
  assert.deepEqual(unconditional, [], "no other disjunct of Next is an UNCHANGED vars step");
  // every action Next reaches, by name: none other than Done may leave all the variables unchanged
  const declared = (body.match(/^VARIABLES?\s+([^\n]+)/m)?.[1] ?? "").split(/[\s,]+/).filter(Boolean);
  assert.ok(declared.length > 0, "the body declares its variables");
  const defs = new Map([...body.matchAll(/^([A-Za-z_]\w*)(?:\([^)]*\))?\s*==([\s\S]*?)(?=^\S|$(?![\s\S]))/gm)].map((m) => [m[1], m[2]]));
  const stutters = (text) => /UNCHANGED\s+vars\b/.test(text)
    || [...text.matchAll(/UNCHANGED\s*<<([^>]*)>>/g)].some((m) => {
      const names = m[1].split(",").map((n) => n.trim());
      return declared.every((v) => names.includes(v));
    });
  const reached = new Set();
  const visit = (text) => {
    for (const id of text.match(/[A-Za-z_]\w*/g) ?? []) {
      if (id === "Next" || reached.has(id) || !defs.has(id)) continue;
      reached.add(id);
      visit(defs.get(id));
    }
  };
  visit(next);
  assert.ok(reached.has("Done"), "Next reaches Done");
  const ungated = [...reached].filter((name) => name !== "Done" && stutters(defs.get(name)));
  assert.deepEqual(ungated, [], "every action in Next that leaves vars unchanged is Done");
  assert.ok(!/^Idle\b/m.test(body), "no Idle definition");
});

test("P-11.2 property-checks.md lists Property.md and Broken.<R>.cfg and the one-constant rule", () => {
  const prose = visible(METHOD);
  assert.match(METHOD, /^\| `Property\.md` \|/m);
  assert.match(METHOD, /^\| `Broken\.<R>\.cfg` \|/m);
  assert.match(prose, /exactly one constant/);
  assert.match(prose, /pinned/);
  assert.match(prose, /<slug>\.guards\.evidence\//);
  for (const word of ["pass", "failed", "blocked"]) assert.match(prose, new RegExp(`\\*\\*${word}\\*\\*`), `result ${word}`);
});

test("P-11.3 the spec-guard SKILL.md result table has a blocked row, and step 2 writes Property.md", () => {
  const rows = GUARD_SKILL.split("\n").filter((l) => /^\|/.test(l));
  const blocked = rows.find((l) => /blocked/.test(l) && !/^\| Checker/.test(l));
  assert.ok(blocked, "a table row names blocked");
  const cells = blocked.split("|").map((c) => c.trim());
  assert.match(cells[2], /^2$/, "exit 2");
  assert.match(cells[3], /result `blocked`/);
  assert.ok(cells[4].includes(BLOCKED_STATUS), "the blocked Status");
  assert.match(cells[4], /else unchanged/);
  assert.match(cells[1], /model-content|a file missing/, "model-content problems are listed as blocked");
  assert.match(GUARD_SKILL, /Write `Property\.md` with the operator's agreed sentence/);
});

test("P-11.3 the Status lists in spec-deep-dive, spec-flow and how-it-works.md name guard blocked", () => {
  for (const [name, text] of [["spec-deep-dive SKILL.md", DEEP_DIVE], ["spec-flow SKILL.md", FLOW], ["docs/how-it-works.md", HOW]]) {
    assert.ok(text.includes(BLOCKED_STATUS), `${name} lists ${BLOCKED_STATUS}`);
  }
  // the deep-dive Status list sits on the line that lists the other guard values
  const line = DEEP_DIVE.split("\n").find((l) => l.includes("`guard failed <date>: <slug>`"));
  assert.ok(line?.includes(BLOCKED_STATUS), "in the Status values line");
  // a blocked recheck changes only a `guarded` Status; the spec-flow sentence says so
  const sentence = FLOW.split("\n").flatMap((l) => l.split(/(?<=\.)\s/)).find((s) => s.includes(BLOCKED_STATUS));
  assert.ok(sentence, "spec-flow has a sentence naming the blocked Status");
  assert.match(sentence, /changes only a `guarded <date>` Status/, "guarded is the only Status a blocked recheck changes");
  assert.doesNotMatch(sentence, /cannot be checked leaves/, "no unconditional wording");
});

test("P-11.4 renderSection for a pass has the Checks line", () => {
  const attempt = {
    attempt: "20261128T100000Z-001", slug: "demo", outcome: "pass", date: "2026-11-28", reason: "",
    property: { sentence: "For one purchase, the provider records at most one charge.", sha256: "ab", rules: [] },
    rule_text: ["AtMostOneCharge"], bounds: ["MaxAttempts = 2"],
    repos: [{ build_head: "a".repeat(40), head: "b".repeat(40) }], model_digest: "cd", configs: { "Normal.cfg": "ef" },
    checker: { mode: "local", jar_sha256: "12", pinned: true, tla2tools: "1.7.4", runtime: "java" },
    negative_controls: [{ rule: "AtMostOneCharge", config: "Broken.cfg", constant: "UseKey" }],
  };
  const text = renderSection("KI-2", [attempt]);
  assert.ok(text.split("\n").includes("- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness"));
  assert.ok(text.split("\n").includes("- Current result: pass"));
});

// the runner on the checkout model with `directive` added to Normal.cfg, TLC replaced by the fake that logs every call
function runWithDirective(directive) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spec-guard-docs-")));
  const model = path.join(root, "model");
  fs.cpSync(path.join(FX, "checkout"), model, { recursive: true });
  fs.appendFileSync(path.join(model, "Normal.cfg"), `${directive}\n`);
  fs.mkdirSync(path.join(root, "tmp"));
  const log = path.join(root, "fake.log");
  const r = spawnSync("sh", [RUNNER, "P-11.1", model], {
    encoding: "utf8",
    env: { ...process.env, TLC_CMD: path.join(FX, "fake-tlc.sh"), FAKE_FIXTURES: path.join(FX, "captured"), FAKE_LOG: log, TMPDIR: path.join(root, "tmp") },
  });
  return { r, called: fs.existsSync(log) && fs.readFileSync(log, "utf8").trim() !== "" };
}

for (const directive of ["PROPERTY Live", "PROPERTIES Live"]) {
  test(`P-11.1 Normal.cfg plus \`${directive}\` is NOT CHECKED and TLC is never called`, () => {
    const { r, called } = runWithDirective(directive);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    const last = r.stdout.trim().split("\n").at(-1);
    assert.equal(last, "P-11.1: NOT CHECKED (Normal.cfg names a temporal PROPERTY: the guard checks safety invariants only)");
    assert.equal(called, false, "the fake checker was not started");
  });
}
