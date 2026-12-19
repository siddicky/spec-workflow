// Run against the installed Codex CLI with SPEC_WORKFLOW_TEST_CODEX=1. No model turn is started.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const plugin = "spec-workflow@spec-workflow-local";
const skills = [
  "spec-deep-dive", "spec-environment", "spec-flow", "spec-guard", "spec-interview",
  "spec-pr-review", "spec-ralph", "spec-ralplan", "spec-settings",
].map((name) => `spec-workflow:${name}`);

async function withAppServer(args, options, run) {
  const child = spawn("codex", [...args, "app-server"], { ...options, stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout });
  const messages = lines[Symbol.asyncIterator]();
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
  let nextId = 0;

  async function call(method, params) {
    const id = ++nextId;
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    for (;;) {
      const { value, done } = await messages.next();
      assert.ok(!done, `Codex exited before replying to ${method}`);
      const message = JSON.parse(value);
      if (message.id !== id) continue;
      assert.equal(message.error, undefined, JSON.stringify(message.error));
      return message.result;
    }
  }

  try {
    await call("initialize", {
      clientInfo: { name: "spec-workflow-smoke", version: "1.0" },
      capabilities: null,
    });
    child.stdin.write('{"method":"initialized"}\n');
    return await run(call);
  } finally {
    lines.close();
    child.stdin.end();
    await closed;
    clearTimeout(timer);
  }
}

test("Codex discovers all skills, calls the tracker, and resumes through the shared state", {
  skip: process.env.SPEC_WORKFLOW_TEST_CODEX !== "1",
}, async (t) => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spec-workflow-codex-")));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const codexHome = path.join(cwd, "codex");
  fs.mkdirSync(codexHome);
  const stateDir = path.join(cwd, "tracker");
  const options = {
    cwd,
    timeout: 20_000,
    encoding: "utf8",
    env: {
      ...process.env,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: path.join(cwd, "config"),
      XDG_STATE_HOME: path.join(cwd, "state"),
      REVIEW_TRACKER_NODE: process.execPath,
      REVIEW_TRACKER_STATE_DIR: stateDir,
    },
  };
  execFileSync("codex", ["plugin", "marketplace", "add", repo], options);
  execFileSync("codex", ["plugin", "add", plugin], options);

  async function createTrackerClient(call) {
    const { thread } = await call("thread/start", { cwd, ephemeral: true });
    return async (tool, args) => {
      const result = await call("mcpServer/tool/call", {
        threadId: thread.id, server: "review-tracker", tool, arguments: args,
      });
      assert.ok(!result.isError, JSON.stringify(result.content));
      return JSON.parse(result.content.find((item) => item.type === "text").text);
    };
  }

  const { runId, pluginRoot } = await withAppServer([], options, async (call) => {
    const inventory = await call("skills/list", { cwds: [cwd] });
    const loaded = inventory.data.flatMap(({ skills }) => skills)
      .filter((skill) => skill.pluginId === plugin && skill.enabled);
    assert.deepEqual(loaded.map((skill) => skill.name).sort(), skills);
    for (const skill of loaded) {
      const runtime = path.resolve(path.dirname(skill.path), "../../references/codex-runtime.md");
      assert.match(fs.readFileSync(skill.path, "utf8"), /references\/codex-runtime\.md/);
      assert.ok(fs.existsSync(runtime), `${skill.name} needs its runtime guide`);
    }

    const servers = await call("mcpServerStatus/list", { detail: "toolsAndAuthOnly" });
    for (const name of ["review-tracker", "orbstack"]) {
      const server = servers.data.find((entry) => entry.name === name);
      assert.equal(server?.toolsError, null, JSON.stringify(server));
      assert.ok(Object.keys(server.tools).length > 0, name);
    }

    const tracker = await createTrackerClient(call);
    assert.deepEqual((await tracker("list_runs", {})).runs, []);
    const baseDir = path.join(cwd, "review");
    fs.mkdirSync(baseDir);
    const created = await tracker("create_run", {
      name: "Codex plugin smoke", base_dir: baseDir, lanes: ["codex"], routing: "off",
    });
    assert.ok(created.run_id);
    assert.ok(fs.existsSync(path.join(stateDir, "runs-index.json")), "run index uses the exported directory");
    return { runId: created.run_id, pluginRoot: path.resolve(path.dirname(loaded[0].path), "../..") };
  });

  await withAppServer([], options, async (call) => {
    const tracker = await createTrackerClient(call);
    const result = await tracker("list_runs", { include_hidden: true });
    assert.ok(result.runs.some((run) => run.run_id === runId), "a new session can find the same run");
  });

  const workerArgsFile = path.join(cwd, "worker-args");
  const fakeCodex = path.join(cwd, "fake-codex");
  fs.writeFileSync(fakeCodex, [
    "#!/bin/sh",
    'printf "%s\\n" "$@" > "$SPEC_WORKFLOW_WORKER_ARGS"',
    "cat >/dev/null",
    `printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","text":"worker finished"}}'`,
    "",
  ].join("\n"), { mode: 0o700 });
  const companion = path.join(pluginRoot, "review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs");
  const output = execFileSync(process.execPath, [companion, "task", "--read-only", "Test the worker boundary"], {
    ...options,
    env: {
      ...options.env,
      CODEX_BIN: fakeCodex,
      CODEX_PLUGIN_STATE_DIR: path.join(cwd, "codex-worker"),
      REVIEW_TRACKER_REX: "0",
      SPEC_WORKFLOW_WORKER_ARGS: workerArgsFile,
    },
  });
  assert.equal(output.trim(), "worker finished");
  const workerArgs = fs.readFileSync(workerArgsFile, "utf8").split("\n");
  const workerConfig = workerArgs.flatMap((arg, index) => arg === "--config" ? [arg, workerArgs[index + 1]] : []);
  assert.ok(workerConfig.length > 0, "forward the actual worker config to the Codex app server");
  await withAppServer(workerConfig, options, async (call) => {
    const inventory = await call("skills/list", { cwds: [cwd] });
    assert.ok(!inventory.data.flatMap(({ skills }) => skills)
      .some((skill) => skill.pluginId === plugin && skill.enabled));
    const servers = await call("mcpServerStatus/list", { detail: "toolsAndAuthOnly" });
    assert.ok(!servers.data.some(({ name }) => name === "review-tracker" || name === "orbstack"));
  });
});
