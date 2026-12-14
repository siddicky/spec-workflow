// AC-12 (model-routing plan, step 11): the skills and the README state the routing line, the Jev requests and the
// operator-only parameters. Run it through `node test/routing-pins.mjs AC-12`. The expected strings are the plan's pin text.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const skill = (n) => read("skills", n, "SKILL.md");
const OPERATOR_RALPLAN = "`routing`, `routing_menu`, `routing_ceiling`, `auto`: only when the operator set them";
const OPERATOR_RALPH = "`routing`, `routing_menu`, `routing_ceiling`, `visual_provider`, `visual_model`: when set or saved";

// The lines of the first fenced block after the heading line `## <heading>`.
function fenced(text, heading) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^## /.test(l) && l.includes(heading));
  assert.ok(at >= 0, `heading ${heading} exists`);
  const open = lines.findIndex((l, i) => i > at && /^```/.test(l));
  const close = lines.findIndex((l, i) => i > open && /^```/.test(l));
  return lines.slice(open + 1, close);
}
const paragraphs = (text) => text.split(/\n\s*\n/);

test("P-12.1 the brief template has a Routing line between Lanes and Test-edit review", (t) => {
  const block = fenced(skill("spec-flow"), "3. Checkpoint");
  const lanes = block.findIndex((l) => l.startsWith("Lanes:"));
  const routing = block.findIndex((l) => l.startsWith("Routing:"));
  const edit = block.findIndex((l) => l.startsWith("Test-edit review:"));
  assert.ok(lanes >= 0 && edit >= 0);
  assert.ok(routing > lanes && routing < edit, "Routing: sits after Lanes: and before Test-edit review:");
  const line = block[routing];
  for (const literal of ["off", "shadow: effort-only menu", "live: effort-only menu", "review floor standard"]) {
    assert.ok(line.includes(literal), `the Routing line states ${literal}`);
  }
  const slot = line.slice(line.indexOf('"'));
  const alternatives = slot.split(/"\s*\|\s*"/).map((a) => a.replaceAll('"', "").trim());
  const off = alternatives.find((a) => /^off$/.test(a));
  assert.ok(off, 'off stays a bare alternative');
  for (const name of ["shadow", "live"]) {
    const alt = alternatives.find((a) => a.startsWith(name));
    assert.ok(alt, `a ${name} alternative exists`);
    for (const word of ["effort-only menu", "review floor"]) {
      assert.ok(alt.includes(word), `the ${name} alternative itself states ${word}`);
    }
    assert.ok(alt.includes("review floor standard"), `the ${name} alternative states review floor standard`);
  }
  const live = alternatives.find((a) => a.startsWith("live"));
  assert.ok(live.includes("live: effort-only menu"), "the live alternative keeps the live: effort-only menu slot");
  pinRan(t, "P-12.1");
});

test("P-12.2 the Cost lines paragraph states the Jev requests and no longer says stage 3 makes no routing calls", (t) => {
  const text = skill("spec-flow");
  const para = paragraphs(text).find((p) => p.startsWith("Cost lines"));
  assert.ok(para, "a paragraph starts with Cost lines");
  assert.ok(para.includes("one Jev request per executor iteration, one per attestation, one per visual verification turn, and one per wave-gate lane (including closing gates)"));
  assert.ok(para.includes("one Jev request per review lane across all cycles and per `attest`/`propose` turn"));
  assert.ok(!text.includes("Stage 3 makes no routing calls"));
  pinRan(t, "P-12.2");
});

test("P-12.3 spec-ralph passes routing parameters only on the operator's word and scopes the luna export to the gate lane", (t) => {
  const text = skill("spec-ralph");
  const paras = paragraphs(text);
  const create = paras.find((p) => p.includes("`create_impl_run {plan_path") && p.includes(OPERATOR_RALPH));
  assert.ok(create, "the paragraph naming create_impl_run's parameters carries the operator-only routing settings");
  assert.ok(create.includes("spec-settings.mjs args"), "the paragraph reads operator defaults via spec-settings.mjs args");
  const light = text.split("\n").filter((l) => l.includes("attester_model: \"gpt-6-luna\""));
  assert.equal(light.length, 1);
  assert.ok(light[0].includes("CODEX_COMPANION_MODEL"));
  assert.ok(light[0].includes("applies to the gate lane only"));
  pinRan(t, "P-12.3");
});

test("P-12.4 spec-ralplan lists the Routing line in the run config, gives its template and the operator-only parameters", (t) => {
  const text = skill("spec-ralplan");
  const para = paragraphs(text).find((p) => p.startsWith("**Confirm the run before `create_run`.**"));
  assert.ok(para, "the confirm paragraph exists");
  assert.ok(para.includes("the `Routing:` line (effort-only mode, menu, ceiling, review floor)"));
  assert.ok(
    para.includes("Routing: <mode>; effort-only menu <per CLI/model: quick/standard/high>; ceiling <tier>; review floor standard"),
  );
  assert.ok(para.includes("fill every slot with the value `create_run` will be given; never show the field names alone"));
  assert.ok(text.split("\n").some((l) => l.startsWith("- ") && l.includes(OPERATOR_RALPLAN)), "the create_run parameter list has the operator-only entry");
  pinRan(t, "P-12.4");
});

test("P-12.5 the README has a Routing section naming SPEC_ROUTING=off, executor_vendor and bin/routing.mjs", (t) => {
  const lines = read("review-tracker", "README.md").split("\n");
  const at = lines.findIndex((l) => l === "## Routing");
  assert.ok(at >= 0, "a line that is exactly ## Routing");
  const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  const body = lines.slice(at + 1, end < 0 ? undefined : end).join("\n");
  for (const word of ["SPEC_ROUTING=off", "Effort-only menu", "server/routing-menu.json", "bin/routing.mjs"]) assert.ok(body.includes(word), `section names ${word}`);
  assert.ok(!body.includes("executor_vendor"), "effort-only README Routing section no longer references executor_vendor");
  pinRan(t, "P-12.5");
});
