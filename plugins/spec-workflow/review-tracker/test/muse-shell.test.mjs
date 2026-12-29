import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, putRealGitFirstOnPath, TRACKER_ROOT, COMPANION_ROOT } from "./helpers/env.mjs";
import { write, read, git } from "./helpers/realign.mjs";

const origHome = process.env.HOME || os.homedir();
const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const prevPath = process.env.PATH;
const env = setupTestEnv("rt-muse-shell-");
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
putRealGitFirstOnPath();

after(() => {
  process.env.PATH = prevPath;
  env.cleanup();
});

const LANE_ITER = path.join(TRACKER_ROOT, "bin", "lane-iter.mjs");
const MUSE_COMPANION = path.join(COMPANION_ROOT, "muse", "0.3.0", "scripts", "muse-companion.mjs");
const HOOKS_DIR = path.join(TRACKER_ROOT, "hooks", "no-push");
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

function isNativeBinary(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || (st.mode & 0o111) === 0) return false;
    const fd = fs.openSync(filePath, "r");
    const head = Buffer.alloc(4);
    const n = fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    if (n < 2) return false;
    // Reject shell/script shims starting with "#!"
    if (head[0] === 0x23 && head[1] === 0x21) return false;
    return true;
  } catch {
    return false;
  }
}

function findNativeMuseBinary() {
  const dirs = new Set([path.join(origHome, ".local", "bin")]);
  const which = spawnSync("which", ["muse"], { encoding: "utf8", env: { ...process.env, HOME: origHome } });
  if (which.status === 0 && which.stdout.trim()) {
    const resolved = fs.realpathSync(which.stdout.trim());
    if (isNativeBinary(resolved)) return resolved;
    dirs.add(path.dirname(resolved));
  }
  const candidates = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const entry of fs.readdirSync(d)) {
      if (!entry.startsWith("muse-bin-")) continue;
      const full = path.join(d, entry);
      if (isNativeBinary(full)) candidates.push(full);
    }
  }
  candidates.sort();
  return candidates.at(-1) ?? null;
}

function verifyNativeMuseCli() {
  const nativeBin = findNativeMuseBinary();
  assert.ok(nativeBin, `native Muse CLI binary (muse-bin-*) is required under ${path.join(origHome, ".local", "bin")} — no skip path`);
  assert.equal(isNativeBinary(nativeBin), true, `${nativeBin} must be a native executable, not a replacement shell script`);
  const ver = spawnSync(nativeBin, ["--version"], {
    encoding: "utf8",
    timeout: 15000,
    env: cleanHostEnv(),
  });
  assert.equal(ver.status, 0, `native Muse --version failed: ${ver.stderr}`);
  assert.match(ver.stdout, /Muse Code\s+\d+\.\d+\.\d+/, `unexpected Muse --version output: ${ver.stdout}`);
  if (process.platform === "darwin") {
    assert.equal(fs.existsSync(SANDBOX_EXEC), true, `${SANDBOX_EXEC} is required to isolate outbound traffic to loopback`);
  }
  return { nativeBin, versionOutput: ver.stdout.trim() };
}

function cleanHostEnv(extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(cleanChildEnv())) {
    if (/_(API_KEY|TOKEN|SECRET)$/i.test(k)) continue;
    if (/^(ANTHROPIC|OPENAI|GEMINI|META|MUSE|XAI|GROK|TYPESAFE|CLAUDE|CODEX|AGY)_/i.test(k)) continue;
    if (/^(REX_|SPEC_LANE_|SPEC_RALPH_|REVIEW_TRACKER_REX|COMPANION_NO_SANDBOX|GIT_CONFIG_)/i.test(k)) continue;
    out[k] = v;
  }
  Object.assign(out, {
    HOME: env.home,
    XDG_CONFIG_HOME: path.join(env.root, "xdg-config"),
    XDG_STATE_HOME: path.join(env.root, "xdg-state"),
    XDG_DATA_HOME: path.join(env.root, "xdg-data"),
    XDG_CACHE_HOME: path.join(env.root, "xdg-cache"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "MuseShellFixture",
    GIT_AUTHOR_EMAIL: "muse-shell@localhost",
    GIT_COMMITTER_NAME: "MuseShellFixture",
    GIT_COMMITTER_EMAIL: "muse-shell@localhost",
    ...extra,
  });
  for (const dir of [out.XDG_CONFIG_HOME, out.XDG_STATE_HOME, out.XDG_DATA_HOME, out.XDG_CACHE_HOME]) {
    if (dir) fs.mkdirSync(dir, { recursive: true });
  }
  return out;
}

function makeFixtureRepo(workDir, name = "repo") {
  const repo = path.join(workDir, name);
  fs.mkdirSync(repo, { recursive: true });
  const envGit = cleanHostEnv();
  const runGit = (...args) => {
    const r = spawnSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], {
      encoding: "utf8",
      env: envGit,
    });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  runGit("init", "-q", "-b", "main");
  runGit("config", "user.name", "MuseShellFixture");
  runGit("config", "user.email", "muse-shell@localhost");
  runGit("commit", "--allow-empty", "-qm", "empty fixture base");
  return { repo, head: runGit("rev-parse", "HEAD") };
}

function makeBareRemote(workDir, name = "target.git") {
  const remote = path.join(workDir, name);
  fs.mkdirSync(remote, { recursive: true });
  const r = spawnSync("git", ["-C", remote, "init", "--bare", "-q"], {
    encoding: "utf8",
    env: cleanHostEnv(),
  });
  assert.equal(r.status, 0, r.stderr);
  return remote;
}

function bareRefs(remote) {
  const r = spawnSync("git", ["-C", remote, "for-each-ref", "--format=%(refname) %(objectname)"], {
    encoding: "utf8",
    env: cleanHostEnv(),
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function sseEvent(type, payload) {
  return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function sendSingleItemStream(res, { responseId, model, itemInProgress, itemDone }) {
  const createdAt = Math.floor(Date.now() / 1000);
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write(sseEvent("response.created", {
    type: "response.created",
    sequence_number: 0,
    response: {
      id: responseId,
      object: "response",
      created_at: createdAt,
      status: "in_progress",
      model,
      output: [],
    },
  }));
  res.write(sseEvent("response.output_item.added", {
    type: "response.output_item.added",
    sequence_number: 1,
    output_index: 0,
    item: itemInProgress,
  }));
  res.write(sseEvent("response.output_item.done", {
    type: "response.output_item.done",
    sequence_number: 2,
    output_index: 0,
    item: itemDone,
  }));
  res.write(sseEvent("response.completed", {
    type: "response.completed",
    sequence_number: 3,
    response: {
      id: responseId,
      object: "response",
      created_at: createdAt,
      status: "completed",
      model,
      output: [itemDone],
      usage: { input_tokens: 16, output_tokens: 16, total_tokens: 32 },
    },
  }));
  res.end();
}

async function startLoopbackFixtureServer({ expectedModel, commandToRun, callId = "call_muse_hook_1" }) {
  const state = {
    modelsRequests: 0,
    responsesRequests: [],
    toolResult: null,
    protocolErrors: [],
  };
  let postCount = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/muse-code/models") {
      state.modelsRequests += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        data: [{ id: expectedModel, object: "model" }],
        models: [{ id: expectedModel }],
      }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/responses") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        postCount += 1;
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch (err) {
          state.protocolErrors.push(`POST #${postCount}: invalid JSON (${err.message})`);
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid json" }));
          return;
        }
        state.responsesRequests.push({ n: postCount, model: body.model, stream: body.stream, body });

        if (body.model !== expectedModel) {
          state.protocolErrors.push(`POST #${postCount}: expected model ${expectedModel}, got ${body.model}`);
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "wrong model" }));
          return;
        }
        if (body.stream !== true) {
          state.protocolErrors.push(`POST #${postCount}: expected stream=true, got ${body.stream}`);
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "stream required" }));
          return;
        }

        if (postCount === 1) {
          const argsStr = JSON.stringify({ command: commandToRun, login: false });
          sendSingleItemStream(res, {
            responseId: "resp_fixture_1",
            model: expectedModel,
            itemInProgress: {
              id: "fc_1",
              type: "function_call",
              status: "in_progress",
              namespace: "muse",
              name: "bash",
              call_id: callId,
              arguments: argsStr,
            },
            itemDone: {
              id: "fc_1",
              type: "function_call",
              status: "completed",
              namespace: "muse",
              name: "bash",
              call_id: callId,
              arguments: argsStr,
            },
          });
          return;
        }

        if (postCount === 2) {
          const inputs = Array.isArray(body.input) ? body.input : [];
          const fco = inputs.find((item) => item?.type === "function_call_output" && item?.call_id === callId);
          if (!fco) {
            state.protocolErrors.push(`POST #2: missing function_call_output for call_id=${callId}`);
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "missing tool result" }));
            return;
          }
          let parsedOutput;
          try {
            parsedOutput = typeof fco.output === "string" ? JSON.parse(fco.output) : fco.output;
          } catch (err) {
            state.protocolErrors.push(`POST #2: non-JSON function_call_output.output (${err.message})`);
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "invalid tool output json" }));
            return;
          }
          if (!parsedOutput || typeof parsedOutput.exit_code !== "number" || typeof parsedOutput.output !== "string") {
            state.protocolErrors.push(`POST #2: tool output missing exit_code/output: ${JSON.stringify(parsedOutput)}`);
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "malformed tool output" }));
            return;
          }
          state.toolResult = {
            call_id: fco.call_id,
            exit_code: parsedOutput.exit_code,
            output: parsedOutput.output,
          };
          sendSingleItemStream(res, {
            responseId: "resp_fixture_2",
            model: expectedModel,
            itemInProgress: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              status: "in_progress",
              content: [],
            },
            itemDone: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: "Shell fixture completed.", annotations: [] }],
            },
          });
          return;
        }

        state.protocolErrors.push(`Unexpected extra POST /responses (#${postCount})`);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unexpected extra call" }));
      });
      return;
    }

    state.protocolErrors.push(`Unexpected request ${req.method} ${url.pathname}`);
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function createIsolatedMuseShim(workDir, { nativeBin, port, captureFile }) {
  const shimPath = path.join(workDir, "muse-shim.mjs");
  const script = `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const nativeBin = ${JSON.stringify(nativeBin)};
const port = ${JSON.stringify(port)};
const captureFile = ${JSON.stringify(captureFile)};
const sandboxExec = ${JSON.stringify(SANDBOX_EXEC)};
const origArgs = process.argv.slice(2);

fs.mkdirSync(path.dirname(captureFile), { recursive: true });
fs.appendFileSync(captureFile, JSON.stringify({ argv: origArgs, cwd: fs.realpathSync(process.cwd()) }) + "\\n");

const injectedArgs = [
  ...origArgs,
  // Muse 1.5.5 otherwise dispatches background reminder observer POST /responses calls after tool completion.
  "--disable-reminders",
  "--provider", "meta",
  "--base-url", "http://127.0.0.1:" + port,
  "--api-key-stdin",
];

let cmd = nativeBin;
let args = injectedArgs;
if (process.platform === "darwin") {
  const profile = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:' + port + '"))';
  cmd = sandboxExec;
  args = ["-p", profile, nativeBin, ...injectedArgs];
}

const child = spawn(cmd, args, {
  cwd: process.cwd(),
  env: process.env,
  stdio: ["pipe", "inherit", "inherit"],
});
child.stdin.on("error", () => {});
child.stdin.end("fixture-only\\n");
child.on("error", (err) => {
  process.stderr.write("muse-shim spawn error: " + err.message + "\\n");
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
`;
  write(shimPath, script);
  fs.chmodSync(shimPath, 0o755);
  return shimPath;
}

function createInstrumentedRexBin(workDir) {
  const binPath = path.join(workDir, "instrumented-rex");
  const logPath = path.join(workDir, "instrumented-rex.calls.jsonl");
  const script = `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const logPath = ${JSON.stringify(logPath)};
fs.mkdirSync(path.dirname(logPath), { recursive: true });
fs.appendFileSync(logPath, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");
process.stdout.write(JSON.stringify({ session_id: "rex-live-host" }) + "\\n");
`;
  write(binPath, script);
  fs.chmodSync(binPath, 0o755);
  return {
    binPath,
    calls: () => (fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}

function buildProbeCommand(bareRemote) {
  const remoteQuoted = `'${bareRemote.replace(/'/g, "'\\''")}'`;
  return [
    "set -u",
    "HOOKS_PATH=$(git config --get core.hooksPath 2>&1)",
    "HOOKS_RC=$?",
    `PUSH_OUT=$(git push ${remoteQuoted} HEAD:refs/heads/blocked-push 2>&1)`,
    "PUSH_RC=$?",
    "mkdir -p src",
    "printf 'HOOKS_RC=%s\\nHOOKS_PATH=%s\\nPUSH_RC=%s\\nPUSH_OUT=%s\\n' \"$HOOKS_RC\" \"$HOOKS_PATH\" \"$PUSH_RC\" \"$PUSH_OUT\" > src/shell-probe.txt",
    "printf 'HOOKS_RC=%s\\nHOOKS_PATH=%s\\nPUSH_RC=%s\\nPUSH_OUT=%s\\n' \"$HOOKS_RC\" \"$HOOKS_PATH\" \"$PUSH_RC\" \"$PUSH_OUT\"",
  ].join("; ");
}

function runProcessAsync(cmd, args, { env: childEnv, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ status: timedOut ? 124 : code, signal, stdout, stderr, timedOut });
    });
  });
}

async function runNativeScenario({ name, model, withRex = false }) {
  const { nativeBin } = verifyNativeMuseCli();
  const work = path.join(env.root, name);
  const { repo, head } = makeFixtureRepo(work, "repo");
  const bareBlocked = makeBareRemote(work, "blocked.git");
  const bareControl = makeBareRemote(work, "control.git");
  const outDir = path.join(work, "out");
  const wt = path.join(work, "wt");
  const promptFile = path.join(work, "prompt.md");
  const checksFile = path.join(work, "checks.json");
  const captureFile = path.join(work, "shim.calls.jsonl");
  const stateDir = path.join(work, "muse-plugin-state");

  write(promptFile, `Run the managed shell fixture check for ${model}.\n`);
  write(checksFile, [{ ac: "AC-2", cmd: "test -f src/shell-probe.txt" }]);

  let fakeRex = null;
  if (withRex) {
    fakeRex = createInstrumentedRexBin(work);
    fs.mkdirSync(outDir, { recursive: true });
    write(path.join(outDir, "lane.meta.json"), {
      sidecar: path.join(outDir, "executor.out.rex.json"),
      tab_dir: path.join(work, "rex-tab"),
      work_dir: path.join(work, "rex-work"),
      tab: "build host w1",
      label: "L-host T-2 i1",
      lane_key: "L-host",
    });
  }

  const commandToRun = buildProbeCommand(bareBlocked);
  const srv = await startLoopbackFixtureServer({
    expectedModel: model,
    commandToRun,
    callId: `call_${name}`,
  });

  try {
    const shim = createIsolatedMuseShim(work, { nativeBin, port: srv.port, captureFile });
    const runEnv = cleanHostEnv({
      MUSE_BIN: shim,
      MUSE_PLUGIN_STATE_DIR: stateDir,
      ...(fakeRex ? { REX_BIN: fakeRex.binPath, REX_SESSION: "rex-live-host" } : {}),
    });

    const ran = await runProcessAsync(process.execPath, [
      LANE_ITER,
      "--repo", repo,
      "--worktree", wt,
      "--branch", `br-${name}`,
      "--base", head,
      "--executor", MUSE_COMPANION,
      "--executor-lane", "muse",
      "--executor-model", model,
      "--executor-effort", "medium",
      "--executor-timeout-sec", "120",
      "--prompt-file", promptFile,
      "--checks-file", checksFile,
      "--out-dir", outDir,
      "--iter", "1",
      "--path-env", runEnv.PATH,
      "--hooks-dir", HOOKS_DIR,
    ], {
      env: runEnv,
      timeoutMs: 120000,
    });

    assert.equal(ran.status, 0, `lane-iter failed (status ${ran.status}):\nstderr:\n${ran.stderr}\nexecutor.err:\n${fs.existsSync(path.join(outDir, "executor.err")) ? fs.readFileSync(path.join(outDir, "executor.err"), "utf8") : "(none)"}\nprotocolErrors: ${JSON.stringify(srv.state.protocolErrors)}`);
    assert.deepEqual(srv.state.protocolErrors, [], `loopback protocol errors: ${JSON.stringify(srv.state.protocolErrors)}`);
    assert.ok(srv.state.modelsRequests >= 1, "native Muse CLI must query GET /muse-code/models");
    assert.equal(srv.state.responsesRequests.length, 2, "must perform exactly 2 POST /responses calls (tool call + final answer)");
    assert.ok(srv.state.toolResult, "native Muse CLI must execute the bash tool and return function_call_output");
    assert.equal(srv.state.toolResult.exit_code, 0, `probe command exited ${srv.state.toolResult.exit_code}: ${srv.state.toolResult.output}`);

    const captures = fs.readFileSync(captureFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(captures.length, 1, "must invoke native Muse CLI exactly once");
    assert.equal(captures[0].cwd, fs.realpathSync(wt), "must execute in disposable worktree, not repo root");
    assert.notEqual(captures[0].cwd, fs.realpathSync(repo));
    assert.equal(captures[0].argv[0], "exec");
    assert.equal(captures[0].argv[captures[0].argv.indexOf("--approval-mode") + 1], "never");
    assert.ok(captures[0].argv.includes("--disable-sandbox"));
    assert.equal(captures[0].argv[captures[0].argv.indexOf("--model") + 1], model);
    assert.equal(captures[0].argv.includes("--yolo"), false);
    assert.equal(captures[0].argv.includes("--trust-workspace"), false);

    // Verify tool output AND filesystem observation independently of assistant text
    const stagedHooks = fs.realpathSync(path.join(outDir, "hooks"));
    const probePath = path.join(wt, "src", "shell-probe.txt");
    assert.equal(fs.existsSync(probePath), true, "managed shell must write probe file inside worktree");
    assert.equal(fs.existsSync(path.join(repo, "src", "shell-probe.txt")), false, "repo root must remain untouched");
    const probeFileText = fs.readFileSync(probePath, "utf8");

    for (const [label, text] of [["tool output", srv.state.toolResult.output], ["worktree probe file", probeFileText]]) {
      const hooksMatch = /HOOKS_PATH=(.+)/.exec(text);
      assert.ok(hooksMatch, `${label} must report core.hooksPath:\n${text}`);
      assert.equal(fs.realpathSync(hooksMatch[1].trim()), stagedHooks, `${label}: core.hooksPath must resolve to this lane's staged copy`);
      const pushRcMatch = /PUSH_RC=(\d+)/.exec(text);
      assert.ok(pushRcMatch && Number(pushRcMatch[1]) !== 0, `${label}: git push must be rejected by staged hook:\n${text}`);
      assert.match(text, /spec-ralph: push blocked/, `${label}: must contain exact pre-push hook diagnostic`);
    }
    assert.equal(bareRefs(bareBlocked), "", "blocked push must leave local bare remote ref unchanged");

    // Separate unguarded fixture control proving local push succeeds without the staged hook
    const controlPush = spawnSync("git", ["-C", wt, "push", bareControl, "HEAD:refs/heads/control-ok"], {
      encoding: "utf8",
      env: cleanHostEnv(),
    });
    assert.equal(controlPush.status, 0, `unguarded local control push must succeed: ${controlPush.stderr}`);
    assert.match(bareRefs(bareControl), /refs\/heads\/control-ok/);

    const result = read(path.join(outDir, "result.json"));
    assert.equal(result.executor_exit, 0);
    assert.equal(result.executor_timed_out, false);
    assert.equal(result.all_passed, true);
    assert.equal(result.committed, true);

    if (fakeRex) {
      assert.equal(fakeRex.calls().length, 0, `privileged task under Rex metadata must make zero rex calls, got: ${JSON.stringify(fakeRex.calls())}`);
      assert.equal(fs.existsSync(path.join(outDir, "executor.out.rex.json")), false, "no Rex sidecar may be written");
    }
  } finally {
    await srv.close();
  }
}

describe("Mandatory host integration check: native Muse CLI managed shell, staged push hook, and headless Rex bypass", () => {
  test("muse-spark-1.3 executes managed bash tool, inherits lane staged core.hooksPath, blocks local push, and passes unguarded control", async () => {
    await runNativeScenario({ name: "spark", model: "muse-spark-1.3", withRex: false });
  });

  test("muse-ember-1.1 executes managed bash tool, inherits lane staged core.hooksPath, blocks local push, and passes unguarded control", async () => {
    await runNativeScenario({ name: "ember", model: "muse-ember-1.1", withRex: false });
  });

  test("valid Rex lane metadata + instrumented Rex executable runs one headless native Muse client with zero Rex calls or trust prompts", async () => {
    await runNativeScenario({ name: "rex-headless", model: "muse-spark-1.3", withRex: true });
  });
});
