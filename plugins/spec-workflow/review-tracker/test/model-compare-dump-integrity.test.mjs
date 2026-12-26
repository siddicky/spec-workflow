import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import "./helpers/replay-guard.mjs";
import { compareModels } from "../../skills/spec-guard/scripts/model-compare.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "compare-dump-integrity-"));
const originalPath = process.env.PATH;
after(() => {
  process.env.PATH = originalPath;
  fs.rmSync(root, { recursive: true, force: true });
});

const java = originalPath.split(path.delimiter)
  .map((dir) => path.resolve(dir, "java"))
  .find((file) => fs.existsSync(file));
assert.ok(java, "the TLC tests require Java");

function model(name, secondStart) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "Rules.tla"), String.raw`---- MODULE Rules ----
VARIABLES x, spare
Init == x \in {0, ${secondStart}} /\ spare = 0
Move == x = 0 /\ x' = 2 /\ UNCHANGED spare
Next == Move
Spec == Init /\ [][Next]_<<x, spare>>
Witness == x = 2
====
`);
  fs.writeFileSync(path.join(dir, "Normal.cfg"), "SPECIFICATION Spec\n");
  return dir;
}

function corrupt(dot, fault) {
  switch (fault) {
    case "start":
      return dot.split("\n").map((line) =>
        line.endsWith(",style = filled]") && / x = [14]\b/.test(line)
          ? line.replace(",style = filled]", "];")
          : line).join("\n");
    case "hidden value":
      return dot.replace("spare = 0", "spare = <expression>");
    case "escape":
      return dot.replace("x = 0", "x = \\0");
    case "header":
      return dot.replace("subgraph cluster_graph {\n", "");
    case "rank":
      return dot.replace(/^\{rank = same; .*?\}\n/m, "");
    default:
      throw new Error(`Unknown fault ${fault}`);
  }
}

const original = model("original", 1);
const changed = model("changed", 4);
const compare = (other) => compareModels({ original, changed: other, view: ["x"] });
const bin = path.join(root, "bin");
fs.mkdirSync(bin);
const script = path.join(bin, "checker.cjs");
const marker = path.join(root, "fault-applied");
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
fs.writeFileSync(path.join(bin, "java"),
  `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o755 });

test("clean dumps distinguish the starts and damaged dumps give no answer", async (t) => {
  const control = compare(changed);
  assert.equal(control.answer, "different");
  assert.match(control.step, /^Init: /);

  process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
  for (const fault of ["start", "hidden value", "escape", "header", "rank", "unreadable file"]) {
    await t.test(fault, () => {
      fs.rmSync(marker, { force: true });
      fs.writeFileSync(script, `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const run = spawnSync(${JSON.stringify(java)}, args, { stdio: "inherit" });
const dump = args.indexOf("-dump");
if (run.status !== 0 || dump < 0) process.exit(run.status ?? 1);
const file = args[dump + 2];
const fault = ${JSON.stringify(fault)};
if (fault === "unreadable file") {
  fs.rmSync(file);
  fs.mkdirSync(file);
} else {
  const corrupt = ${corrupt.toString()};
  const before = fs.readFileSync(file, "utf8");
  const after = corrupt(before, fault);
  if (after === before) process.exit(2);
  fs.writeFileSync(file, after);
}
fs.appendFileSync(${JSON.stringify(marker)}, "applied\\n");
`);
      const answer = compare(fault === "start" ? changed : original);
      assert.ok(fs.existsSync(marker), "the checker produced the intended damaged dump");
      assert.equal(answer.answer, "no answer", JSON.stringify(answer));
    });
  }
});
