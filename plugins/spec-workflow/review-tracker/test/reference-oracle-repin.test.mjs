import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  COMPANION_ROOT,
  contractPlanText,
  createNewRulesBuild,
  drivers,
  execRules,
  initContractEnv,
  installFakeDocker,
  makeRepo,
  outsideRunner,
  read,
  runtimeFor,
  write,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-reference-oracle-repin-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const { call, iterate, attest } = drivers(tools);
const claims = ["AC-4", "T-2"];
const planText = contractPlanText({
  steps: [
    { n: 2, files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"] },
    { n: 3, files: ["src/price.mjs"], depends: [2] },
  ],
  acs: [{ ac: "AC-4", step: 3, cmd: "node test/oracle/price.oracle.mjs" }],
  extra: [
    "## Reference oracles",
    "",
    "- AC-4: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs",
  ].join("\n"),
});
const referenceFiles = [
  "mkdir -p src/ref test/oracle",
  "echo 'export const price = (o) => o.n;' > src/ref/price.mjs",
  `cat > test/oracle/price.oracle.mjs <<'EOF'
console.log("ok 1 - price\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0");
EOF`,
].join("\n");

for (const status of ["interrupted", "checking"]) {
  test(`repinning preserves cross-vendor execution for a ${status} reference lane`, async () => {
    const dir = path.join(root, status);
    fs.mkdirSync(dir);
    installFakeDocker(dir, { exec: execRules(claims) });
    const repo = makeRepo(dir, "repo", { stateDir });
    const plan = path.join(dir, "oracle.plan.md");
    write(plan, planText);
    const run = await createNewRulesBuild(tools, dir, {
      repo,
      plan,
      runtime: runtimeFor(claims),
      params: {
        executor: "claude",
        attester: "codex",
        attester_model: "gpt-6.2-sol",
        routing: "off",
      },
    });
    const { run_id } = run;
    const task_id = "T-2";
    await call("route_wave", { run_id, candidates: [{ task_id }] });

    let first;
    if (status === "interrupted") {
      first = await call("assign_lane_iteration", { run_id, task_id });
      await call("reset_lane", { run_id, lane_id: first.lane_id });
    } else {
      ({ lane: first } = await outsideRunner(() => iterate(run, task_id, referenceFiles)));
      await attest(run, first.lane_id, task_id, "NOT-FIXED");
    }

    const lane = () => read(run.state_file).lanes.find((row) => row.id === first.lane_id);
    assert.equal(lane().status, status);
    assert.equal(first.execution.vendor, "codex");

    await call("set_run_executor", {
      run_id,
      executor: "claude",
      reason: "Repin idle lanes to the current run configuration",
      repin_lanes: true,
    });

    const retry = await call("assign_lane_iteration", { run_id, task_id });
    assert.equal(retry.execution.vendor, "codex", retry.command);
    assert.equal(retry.execution.model, "gpt-6.2-sol");
    assert.ok(retry.command.includes(path.join(COMPANION_ROOT, "codex") + path.sep));
  });
}
