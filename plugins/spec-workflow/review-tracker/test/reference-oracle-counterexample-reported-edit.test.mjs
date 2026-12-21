import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  initContractEnv, makeRepo, installFakeDocker, createNewRulesBuild, execRules,
  runtimeFor, drivers, read, write, specText, contractPlanText, outsideRunner,
  writeFileCmd,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-reported-counterexample-edit-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const ref = "src/ref/price.mjs";
const prod = "src/price.mjs";
const harness = "test/oracle/price.oracle.mjs";
const corpus = "test/oracle/corpus/price/";
const example = `${corpus}c3.json`;
const cmd = `node ${harness}`;
const claims = ["AC-4", "P-4.1", "T-2"];
const fc = fileURLToPath(new URL("./node_modules/fast-check/lib/fast-check.js", import.meta.url));
const put = (file, text) => `mkdir -p ${path.posix.dirname(file)} && ${writeFileCmd(file, text)}`;

const harnessText = `
import fs from "node:fs";
import * as fc from ${JSON.stringify(fc)};
import { price as reference } from "../../src/ref/price.mjs";
import { price } from "../../src/price.mjs";
const corpus = ${JSON.stringify(corpus)};
const example = ${JSON.stringify(example)};
const agrees = (order) => price(order) === reference(order);
let replayed = 0;
function report(cases, file) {
  console.log("REFERENCE AC-4: cases=" + cases + " seed=42 corpus=" + replayed);
  console.log(file ? "REFERENCE AC-4: COUNTEREXAMPLE " + file : "REFERENCE AC-4: holds");
}
for (const name of fs.readdirSync(corpus).sort()) {
  if (!agrees(JSON.parse(fs.readFileSync(corpus + name, "utf8")))) {
    report(0, corpus + name);
    process.exit(1);
  }
  replayed++;
}
const order = fc.record({ n: fc.integer({ min: 0, max: 100 }) });
const result = fc.check(fc.property(order, agrees), { numRuns: 200, seed: 42 });
if (result.failed) {
  fs.writeFileSync(example, JSON.stringify(result.counterexample[0]) + "\\n");
  report(result.numRuns, example);
  process.exit(1);
}
report(result.numRuns);
`;

test("a replay of an edited corpus entry retains the original counterexample bytes", async () => {
  installFakeDocker(root, { exec: execRules(claims) });
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { [`${corpus}c1.json`]: '{"n":3}\n', [`${corpus}c2.json`]: '{"n":30}\n' },
  });
  const plan = path.join(root, "oracle.plan.md");
  write(plan, contractPlanText({
    steps: [{ n: 2, files: [ref, harness] }, { n: 3, files: [prod], depends: [2] }],
    acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd }],
    pins: ["P-4.1 [AC-4.E1] price agrees with the reference"],
    extra: [
      "## Reference oracles", "",
      `- AC-4: reference step 2; files \`${ref}\`, \`${harness}\`; corpus \`${corpus}\`; min cases 200; interface price(order) in ${prod}`, "",
    ].join("\n"),
  }));
  write(path.join(root, "oracle.md"), specText([
    { ac: "AC-4", contract: { ensures: { E1: "price agrees with the reference" } } },
  ]));
  const run = await createNewRulesBuild(tools, root, {
    repo, plan, runtime: runtimeFor(claims),
    params: { executor: "claude", attester: "codex", lane_iter_cap: 5 },
  });
  const route = (task) => D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  const iterate = (task, executor) => outsideRunner(() => D.iterate(run, task, executor));

  await route("T-2");
  const reference = await iterate("T-2", [
    put(ref, "export const price = ({ n }) => n;\n"),
    put(harness, harnessText),
  ].join(" && "));
  await D.attest(run, reference.lane.lane_id, "T-2", "FIXED");
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);
  assert.ok(read(run.state_file).reference_freeze["AC-4"]);

  await route("T-3");
  const first = await iterate("T-3", put(prod, "export const price = ({ n }) => n + (n > 60 ? 1 : 0);\n"));
  const original = fs.readFileSync(path.join(first.lane.worktree, example));
  const edited = await iterate("T-3", put(example, ` ${original.toString("utf8")}`));
  assert.ok(edited.rec.failing.some((row) => row.exit === "counterexample-dropped" && row.path === example));
  const replay = read(path.join(edited.lane.out_dir, "result.json")).checks.find((row) => row.cmd === cmd);
  assert.deepEqual(replay.oracle.counterexamples, [example]);

  const fixed = await iterate("T-3", put(prod, "export const price = ({ n }) => n;\n"));
  assert.equal(fixed.rec.lane_status, "attesting", JSON.stringify(fixed.rec));
  const committed = execFileSync("git", ["-C", fixed.lane.worktree, "show", `${fixed.rec.head_sha}:${example}`]);
  assert.deepEqual(committed, original, "the passing commit must contain the original discovery");
});
