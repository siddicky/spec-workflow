// F-007 (plan step 7): an empty `*_COMPANION_MODEL` means the companion CLI's own default for builds; a whitespace-only or
// unset one means the fallback; every non-build stage still resolves to a string model. Expected values are the plan's
// pins P-10.1 to P-10.6, written out here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelDefaults, resolveModelConfig } from "../server/model-config.mjs";
import { tmpRoot, makeRepo, createNewRulesBuild, write, read } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, "..", "bin", "model-config.mjs");

test("P-10.1 an empty CODEX_COMPANION_MODEL gives a null codex default; a whitespace-only one gives the fallback", () => {
  assert.equal(modelDefaults({ CODEX_COMPANION_MODEL: "" }).codex, null);
  assert.equal(modelDefaults({ CODEX_COMPANION_MODEL: "  " }).codex, "gpt-6.2-sol");
});

test("P-10.2 unset variables give the fallbacks", () => {
  assert.equal(modelDefaults({}).codex, "gpt-6.2-sol");
  assert.equal(modelDefaults({}).claude, "claude-sonnet-5-6");
});

test("P-10.3 the build stage resolves an empty variable to null, and an explicit model override still wins", () => {
  assert.equal(resolveModelConfig("build", "codex", {}, { CODEX_COMPANION_MODEL: "" }).model, null);
  assert.equal(resolveModelConfig("build", "codex", { model: "gpt-6-luna" }, { CODEX_COMPANION_MODEL: "" }).model, "gpt-6-luna");
});

test("P-10.4 the plan stage never resolves to null: an empty variable means the stage default, then the fallback", () => {
  assert.equal(resolveModelConfig("plan", "claude", {}, { CLAUDE_COMPANION_MODEL: "" }).model, "claude-fable-5-2");
  assert.equal(resolveModelConfig("plan", "codex", {}, { CODEX_COMPANION_MODEL: "" }).model, "gpt-6.3-astra");
});

test("P-10.5 bin/model-config.mjs build codex with an empty CODEX_COMPANION_MODEL prints model null and exits 0", () => {
  const env = { ...process.env, CODEX_COMPANION_MODEL: "" };
  const ran = spawnSync(process.execPath, [BIN, "build", "codex"], { encoding: "utf8", env });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(JSON.parse(ran.stdout).model, null);
});

test("P-10.6 a build created with an empty CODEX_COMPANION_MODEL launches its codex executor without --model; unset launches with the fallback", async () => {
  const root = tmpRoot("rt-model-config-empty-");
  const stateDir = path.join(root, "state");
  // a fake codex companion that records the argv lane-iter builds for it, then makes one change for the lane to commit
  const companions = path.join(root, "companions");
  const argvFile = path.join(root, "argv.json");
  write(path.join(companions, "codex", "9.9.9", "scripts", "codex-companion.mjs"),
    `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));\nfs.mkdirSync("src", { recursive: true });\nfs.writeFileSync("src/f1.txt", "1\\n");\n`);
  process.env.HOME = path.join(root, "home");
  fs.mkdirSync(process.env.HOME);
  process.env.REVIEW_TRACKER_REX = "0";
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  process.env.REVIEW_TRACKER_COMPANION_ROOT = companions;
  delete process.env.SPEC_RALPH_EXECUTOR_CMD;
  delete process.env.REX_SESSION;
  const saved = process.env.CODEX_COMPANION_MODEL;
  const { tools } = await import("../server/review-tracker.mjs");

  // create a build under the given variable (undefined: unset), assign its first iteration, run the lane command
  const launch = async (name, value) => {
    if (value === undefined) delete process.env.CODEX_COMPANION_MODEL;
    else process.env.CODEX_COMPANION_MODEL = value;
    let run;
    try {
      const repo = makeRepo(root, name, { stateDir });
      run = await createNewRulesBuild(tools, root, { name, repo, plan_opts: { steps: 1 }, params: { routing: "off", executor: "codex", attester: "claude" } });
    } finally {
      if (saved === undefined) delete process.env.CODEX_COMPANION_MODEL;
      else process.env.CODEX_COMPANION_MODEL = saved;
    }
    await tools.route_wave.run({ run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const lane = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    fs.rmSync(argvFile, { force: true });
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env });
    assert.ok(fs.existsSync(argvFile), `the executor companion was not launched: ${lane.command}`);
    return { state: read(run.state_file), command: lane.command, argv: read(argvFile) };
  };

  const empty = await launch("empty", "");
  assert.equal(empty.state.model_defaults.codex, null);
  assert.ok(!empty.command.includes("--executor-model"), empty.command);
  assert.ok(!empty.argv.includes("--model"), JSON.stringify(empty.argv));

  const unset = await launch("unset", undefined);
  assert.equal(unset.state.model_defaults.codex, "gpt-6.2-sol");
  assert.equal(unset.argv[unset.argv.indexOf("--model") + 1], "gpt-6.2-sol", JSON.stringify(unset.argv));
});
