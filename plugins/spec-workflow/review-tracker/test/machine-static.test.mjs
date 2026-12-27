// The build side changes state only through fire(), refuses only through refuse(), and the registry and the code name the
// same guards and the same edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GUARDS, GUARD_CLASSES, ToolError, guardClass, guardError, onGuard, refuse, registerGuards } from "../machine/guards.mjs";
import { IMPL_GUARDS } from "../machine/impl-guards.mjs";
import { MachineError, create, fire, onFire, registerMachine } from "../machine/machine.mjs";
import * as TABLE from "../machine/table.mjs";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server");
const BUILD = path.join(SERVER, "build");
const files = [path.join(SERVER, "impl.mjs"), ...(fs.existsSync(BUILD) ? fs.readdirSync(BUILD).filter((f) => f.endsWith(".mjs")).map((f) => path.join(BUILD, f)) : [])];
const lines = files.flatMap((f) => fs.readFileSync(f, "utf8").split("\n").map((text, i) => ({ at: `${path.basename(f)}:${i + 1}`, text })))
  .filter(({ text }) => !/^\s*\/\//.test(text));
const code = lines.map(({ text }) => text).join("\n");
const where = (re) => lines.filter(({ text }) => re.test(text)).map(({ at, text }) => `${at} ${text.trim().slice(0, 120)}`);
const same = (a, b, what) => assert.deepEqual([...a].filter((x) => !b.has(x)), [], what);

registerMachine(TABLE);
registerGuards(IMPL_GUARDS);

test("no status is assigned outside fire", () => {
  assert.deepEqual(where(/\.status\s*(=(?!=|>)|\?\?=|\|\|=|&&=)|\["status"\]\s*=(?!=)|Object\.assign\([^)]*\bstatus:/), []);
});

test("the fields that carry a derived state are written inside fire's write()", () => {
  const field = /\b\w+\.(merge|merge_assigned|gate|gate_cycle|gate_scope|plan_hold|merged|pause|abort_reason)\s*=(?!=|>)|delete \w+\.(merge|merge_assigned|gate|gate_cycle|gate_scope|plan_hold|merged|pause|abort_reason)\b(?!\.)|\b\w+\.resolution = \{ kind: (params|"external)|RT\.(setPause|clearPause)\(/;
  // the line has its own write(), or it lies in one opened just above
  const loose = lines.filter(({ text }, i) => field.test(text) && !text.includes("write() {") && !lines.slice(Math.max(0, i - 4), i).some((l) => /write\(\) \{$/.test(l.text)));
  // what a history row, an answer or a reproduction (rep.merge: its result at the merge) keeps under the same name
  assert.deepEqual(loose.filter(({ text }) => !/history\[|^\s*(row|out|entry|view|rep)\./.test(text)).map(({ at, text }) => `${at} ${text.trim().slice(0, 140)}`), []);
});

test("every event fired or created is in the table, and every edge of the table is fired", () => {
  const events = (entity) => new Set(TABLE.TRANSITIONS.filter((t) => t.entity === entity).map((t) => t.event));
  const seen = new Map();
  for (const m of code.matchAll(/\b(fire|create)\("([a-z_]+)",\s*(.*)/g)) {
    const known = events(m[2]);
    assert.ok(known.size, `${m[2]} is no entity of the table`);
    const names = [...m[3].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]).filter((x) => known.has(x));
    if (!seen.has(m[2])) seen.set(m[2], new Set());
    for (const n of names) seen.get(m[2]).add(n);
    // an event written as a plain string must exist
    const plain = m[1] === "create" ? /^"([a-z_]+)"/.exec(m[3]) : /^\w+, "([a-z_]+)"/.exec(m[3]);
    if (plain) assert.ok(known.has(plain[1]), `${m[2]}.${plain[1]} is not in the table`);
  }
  // DISPOSITION_EVENT names the create events of a contract change
  for (const m of code.matchAll(/DISPOSITION_EVENT = \{(.*?)\}/g)) for (const x of m[1].matchAll(/"([a-z_]+)"/g)) seen.get("contract_change").add(x[1]);
  for (const entity of Object.keys(TABLE.STATES)) same(events(entity), seen.get(entity) ?? new Set(), `events of ${entity} no code fires`);
});

test("no bare ToolError is thrown", () => {
  assert.deepEqual(where(/new ToolError\(/), []);
});

test("every guard id in the code is registered, once, and every registered id is in the code", () => {
  const used = [...code.matchAll(/\b(?:refuse|guardError|guardClass)\(\s*"([^"]+)"/g)].map((m) => m[1]);
  same(new Set(used), new Set(Object.keys(IMPL_GUARDS)), "used but not registered");
  same(new Set(Object.keys(IMPL_GUARDS)), new Set(used), "registered but not used");
  assert.deepEqual(used.filter((id, i) => used.indexOf(id) !== i && id !== "create.runtime_invalid"), [], "one id, one place");
  assert.deepEqual(where(/\b(guardError|guardClass)\((?!\s*")/), [], "an id is written out where it is used");
  for (const [id, g] of Object.entries(IMPL_GUARDS)) {
    assert.match(id, /^[a-z_]+\.[a-z_0-9]+$/);
    assert.ok(GUARD_CLASSES.includes(g.class) && g.why.length > 15 && g.tool, id);
  }
});

test("refuse throws a ToolError with the id, and observers see it", () => {
  const seen = [];
  const off = onGuard((g) => seen.push(g.id));
  assert.throws(() => refuse("run.paused", "paused", [{ tool: "x" }]), (e) => e instanceof ToolError && e.message === "paused" && e.guard === "run.paused" && e.nextAction[0].tool === "x");
  const Err = guardClass("create.runtime_invalid");
  assert.ok(new Err("bad") instanceof ToolError);
  off();
  guardError("run.paused", "again");
  assert.deepEqual(seen, ["run.paused", "create.runtime_invalid"]);
  assert.throws(() => guardError("run.nope", "m"), /not registered/);
  assert.ok(!(Object.hasOwn(GUARDS, "run.nope")));
});

test("fire refuses an edge the table lacks and leaves the object as it was", () => {
  const lane = { id: "L-1", status: "done" };
  assert.throws(() => fire("lane", lane, "dispatched"), MachineError);
  assert.equal(lane.status, "done");
  const wave = {};
  assert.throws(() => fire("wave_merge", wave, "recorded", { write() { wave.merge = {}; } }), MachineError);
  assert.deepEqual(wave, {});
  wave.merge_assigned = {};
  const seen = [];
  const off = onFire((f) => seen.push(`${f.transition.id} ${f.from}>${f.to}`));
  fire("wave_merge", wave, "unassigned", { issue: { reason: "stale" }, write() { delete wave.merge_assigned; } });
  const l = { status: "checking" };
  fire("lane", l, "reset_idle");
  off();
  assert.deepEqual(seen, ["wave_merge.unassigned assigned>routed", "lane.reset_idle checking>returned"]);
});

test("the evidence fire can see is checked", () => {
  const lane = { status: "attesting", last_head_sha: "a", attest: { snapshot: "b", stance: "FIXED" } };
  assert.throws(() => fire("lane", lane, "attested_done", { closes: true }), /attestation_on_head/);
  assert.equal(lane.status, "attesting");
});
