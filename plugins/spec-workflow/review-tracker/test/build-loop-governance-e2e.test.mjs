import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  makeRepo,
  execRules,
  createNewRulesBuild,
  installFakeDocker,
  drivers,
  read,
  write,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-e2e-gov-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(["AC-1", "AC-2"]),
});

const mkExecutor = (file, content = "created\n", commit = true) => {
  const script = path.join(env.root, `exec-${Math.random().toString(36).slice(2)}.sh`);
  const body = commit
    ? `#!/bin/sh\nmkdir -p "$(dirname "${file}")"\nprintf %s '${content}' > "${file}"\ngit add "${file}"\ngit -c commit.gpgsign=false commit -qm "add ${file}"\n`
    : `#!/bin/sh\nmkdir -p "$(dirname "${file}")"\nprintf %s '${content}' > "${file}"\n`;
  write(script, body);
  fs.chmodSync(script, 0o755);
  return script;
};

describe("build-loop governance end-to-end (rules: 2)", () => {
  test("shared-file conflict serializes steps across waves", async () => {
    const repo = makeRepo(env.root, "e2e-conflict", { stateDir: env.stateDir });
    const plan = path.join(env.root, "conflict.plan.md");
    write(
      plan,
      [
        "# Conflict plan",
        "> Status: APPROVED by user on 2026-12-01",
        "## Steps",
        "1. **First.** Files: `src/shared.txt`.",
        "   Depends on: none",
        "2. **Second.** Files: `src/shared.txt`.",
        "   Depends on: none",
        "## AC trace table",
        "| AC | Delivering step | Verified by |",
        "| AC-1 | 1 | [static_assertion] [new] `test -f src/shared.txt` |",
        "| AC-2 | 2 | [static_assertion] [new] `test -f src/shared.txt` |",
      ].join("\n"),
    );
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(["AC-1", "AC-2"]),
    });
    const run = await createNewRulesBuild(tools, env.root, {
      name: "conflict",
      repo,
      plan,
      plan_opts: { steps: 2 },
      unprovable: {
        "AC-1": "verified by host check",
        "AC-2": "verified by host check",
      },
    });
    const routed = await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2"] });
    assert.equal(routed.picked.length, 1, "conflicting steps must not run in the same wave");
    assert.equal(routed.picked[0], "T-1");
  });

  test("uncommitted executor work stays in checking and governance tools update state", async () => {
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(["AC-1"]),
    });
    const repo = makeRepo(env.root, "e2e-uncommitted", { stateDir: env.stateDir });
    const run = await createNewRulesBuild(tools, env.root, {
      name: "uncomm",
      repo,
      plan_opts: { steps: 1 },
      unprovable: { "AC-1": "verified by host check" },
    });
    await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
    const { lane } = await D.iterate(run, "T-1", mkExecutor("src/f1.txt", "dirty\n", false));
    const st = read(run.state_file);
    assert.ok(["checking", "attesting"].includes(st.lanes.find((l) => l.id === lane.lane_id).status));

    await D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id, reason: "retry clean" });
    const afterSt = read(run.state_file);
    assert.equal(afterSt.lanes.find((l) => l.id === lane.lane_id).status, "returned");
  });
});
