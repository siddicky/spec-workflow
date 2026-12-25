import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  makeRepo,
  createNewRulesBuild,
  installFakeDocker,
  drivers,
  write,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-e2e-cfail-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: [{ when: "echo AC-1: ok", stdout: "wrong output\n", status: 1 }],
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

describe("build-loop container failure end-to-end (rules: 2)", () => {
  test("container check failure cannot be masked by passing host check", async () => {
    const repo = makeRepo(env.root, "e2e-container-fail", { stateDir: env.stateDir });
    const run = await createNewRulesBuild(tools, env.root, {
      name: "cfail",
      repo,
      plan_opts: { steps: 1 },
    });
    await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });

    // Host check `test -f src/f1.txt` passes, container check fails
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: [{ when: "echo AC-1: ok", stdout: "wrong output\n", status: 1 }],
    });
    const { rec } = await D.iterate(run, "T-1", mkExecutor("src/f1.txt"));
    assert.equal(rec.lane_status, "checking", `container failure must fail the iteration: ${JSON.stringify(rec)}`);
  });
});
