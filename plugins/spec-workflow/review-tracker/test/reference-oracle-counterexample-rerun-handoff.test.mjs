import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  initContractEnv, makeRepo, installFakeDocker, createNewRulesBuild,
  execRules, runtimeFor, drivers, read, write, specText, contractPlanText,
  outsideRunner, writeFileCmd, runShellOutsideRunner,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-oracle-rerun-handoff-");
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

test("checks-only retries retain discoveries and require them in the lane commit", async (t) => {
  for (const discovery of ["original", "superseded rerun"]) {
    await t.test(discovery, async () => {
      const dir = path.join(root, discovery.replaceAll(" ", "-"));
      fs.mkdirSync(dir);
      installFakeDocker(dir, { exec: execRules(claims) });
      const repo = makeRepo(dir, "repo", {
        stateDir,
        files: { [`${corpus}c1.json`]: "3\n", [`${corpus}c2.json`]: "30\n" },
      });
      const control = path.join(dir, "check-seed");
      write(control, discovery === "original" ? "42" : "unavailable");
      const plan = path.join(dir, "oracle.plan.md");
      write(plan, contractPlanText({
        steps: [{ n: 2, files: [ref, harness] }, { n: 3, files: [prod], depends: [2] }],
        acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd }],
        pins: ["P-4.1 [AC-4.E1] price agrees with the reference"],
        extra: [
          "## Reference oracles", "",
          `- AC-4: reference step 2; files \`${ref}\`, \`${harness}\`; corpus \`${corpus}\`; min cases 200; interface price(n) in ${prod}`, "",
        ].join("\n"),
      }));
      write(path.join(dir, "oracle.md"), specText([
        { ac: "AC-4", contract: { ensures: { E1: "price agrees with the reference" } } },
      ]));
      const run = await createNewRulesBuild(tools, dir, {
        repo, plan, runtime: runtimeFor(claims),
        params: { executor: "claude", attester: "codex", lane_iter_cap: 5 },
      });
      const route = (task_id) => D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id }] });
      await route("T-2");
      const reference = await outsideRunner(() => D.iterate(run, "T-2", [
        put(ref, "export const price = n => n;\n"),
        put(harness, `
import fs from "node:fs";
import * as fc from ${JSON.stringify(fc)};
import { price as reference } from "../../src/ref/price.mjs";
import { price } from "../../src/price.mjs";
const mode = fs.readFileSync(${JSON.stringify(control)}, "utf8").trim();
if (mode === "unavailable") {
  console.error("Connection refused");
  process.exit(1);
}
const seed = Number(mode);
const corpus = ${JSON.stringify(corpus)};
const example = ${JSON.stringify(example)};
const agrees = n => price(n) === reference(n);
let replayed = 0;
function report(cases, failedPath) {
  console.log("REFERENCE AC-4: cases=" + cases + " seed=" + seed + " corpus=" + replayed);
  console.log(failedPath ? "REFERENCE AC-4: COUNTEREXAMPLE " + failedPath : "REFERENCE AC-4: holds");
}
for (const name of fs.readdirSync(corpus).sort()) {
  if (!agrees(JSON.parse(fs.readFileSync(corpus + name, "utf8")))) {
    report(0, corpus + name);
    process.exit(1);
  }
  replayed++;
}
const r = fc.check(fc.property(fc.integer({ min: 0, max: 1000000 }), agrees), { seed, numRuns: 200 });
if (r.failed) {
  fs.writeFileSync(example, JSON.stringify(r.counterexample[0]) + "\\n");
  report(r.numRuns, example);
  process.exit(1);
}
report(r.numRuns);
`),
      ].join(" && ")));
      await D.attest(run, reference.lane.lane_id, "T-2", "FIXED");
      await outsideRunner(() => D.merge(run));
      D.gateOpen(run);
      await route("T-3");

      const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-3" });
      runShellOutsideRunner(lane.command, {
        SPEC_RALPH_EXECUTOR_CMD: put(prod, "export const price = n => n === 666662 ? 0 : n;\n"),
      });
      async function rerun(seed) {
        write(control, String(seed));
        const attempt = await D.call("rerun_lane_checks", {
          run_id: run.run_id, lane_id: lane.lane_id,
          reason: "Retry the host check on the same commit", accept_unclassified: true,
        });
        runShellOutsideRunner(attempt.command);
        return attempt.out_dir;
      }
      const discoveryDir = discovery === "original" ? lane.out_dir : await rerun(42);
      const check = (out) => read(path.join(out, "result.json")).checks.find((row) => row.cmd === cmd);
      assert.deepEqual(check(discoveryDir).oracle.counterexamples, [example]);
      const bytes = fs.readFileSync(path.join(lane.worktree, example));
      const passingDir = await rerun(43);
      assert.deepEqual(check(passingDir).oracle.counterexamples, []);
      assert.equal(check(passingDir).oracle.pass, true);

      const rec = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
      const history = read(run.state_file).lanes.find((entry) => entry.id === lane.lane_id).history.at(-1);
      assert.deepEqual(history.counterexamples, [{
        ac: "AC-4", path: example, sha256: createHash("sha256").update(bytes).digest("hex"),
        text: bytes.toString("utf8"), seed: "42",
      }]);
      assert.equal(rec.lane_status, "checking");
      const next = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-3" });
      assert.deepEqual(next.counterexamples, history.counterexamples);
      assert.ok(fs.readFileSync(next.prompt_file, "utf8").includes(`${example} (AC-4, seed 42)`));
    });
  }
});
