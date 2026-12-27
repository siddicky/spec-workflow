import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setupTestEnv, cleanChildEnv, TRACKER_ROOT, PLUGIN_ROOT, REPO_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-schema-");
after(env.cleanup);

const { compile, validateArgs } = await import("../server/schema.mjs");
const {
  HOLD_POLICIES,
  HOLD_TIMEOUT_DEFAULT_SEC,
  holdPolicyOf,
  holdTimeoutOf,
  holdAsks,
  holdPolicyFields,
  holdPolicyError,
} = await import("../server/hold-policy.mjs");
const { isTestPath, globToRe, testPathMatcher } = await import("../server/test-paths.mjs");
const { PORT_BASE, PORT_STEP, reservePort, freePorts, portsFile } = await import("../server/ports.mjs");
const { nativePath, readIfExists } = await import("../server/native-fs.mjs");
const { tools } = await import("../server/review-tracker.mjs");

describe("schema validation", () => {
  const schema = {
    type: "object",
    required: ["name"],
    properties: {
      name: { type: "string", minLength: 1 },
      count: { type: "integer" },
      mode: { enum: ["fast", "full"] },
    },
  };

  test("compile caches validators and validateArgs accepts valid input", () => {
    assert.equal(compile(schema), compile(schema));
    assert.deepEqual(validateArgs(schema, { name: "ok", count: 3, mode: "fast", extra: true }), []);
    assert.deepEqual(validateArgs(schema, { name: "ok" }), []);
  });

  test("validateArgs reports missing required fields, bad types, and bad enums", () => {
    const missing = validateArgs(schema, {});
    assert.ok(missing.some((p) => p.includes("name: required")), JSON.stringify(missing));
    const bad = validateArgs(schema, { name: 42, count: "x", mode: "nope" });
    assert.ok(bad.some((p) => p.startsWith("name:")), JSON.stringify(bad));
    assert.ok(bad.some((p) => p.startsWith("count:")), JSON.stringify(bad));
    assert.ok(bad.some((p) => p.includes("must be one of")), JSON.stringify(bad));
  });

  test("every registered MCP tool schema compiles under Ajv strict mode", () => {
    const names = Object.keys(tools);
    assert.ok(names.length >= 50, `expected >=50 tools, got ${names.length}`);
    for (const name of names) {
      const s = tools[name].inputSchema ?? tools[name].schema;
      if (s && typeof s === "object") assert.doesNotThrow(() => compile(s), `tool ${name} schema failed strict compile`);
    }
  });
});

describe("MCP stdio JSON-RPC round-trip", () => {
  test("initialize, tools/list, tools/call list_runs, and unknown tool error", async () => {
    const serverPath = path.join(TRACKER_ROOT, "server", "review-tracker.mjs");
    const childEnv = cleanChildEnv({
      HOME: env.home,
      REVIEW_TRACKER_STATE_DIR: path.join(env.root, "mcp-state"),
      REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER_ROOT, "companions"),
      SPEC_ROUTING: "off",
    });
    delete childEnv.REVIEW_TRACKER_NO_STDIO;

    const proc = spawn(process.execPath, [serverPath], {
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stderr = "";
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk) => { stderr += chunk; });

    const pending = new Map();
    let buf = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      }
    });

    const rpc = (id, method, params = {}) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 10000);
        pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });

    try {
      const init = await rpc(1, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
      assert.equal(init.error, undefined);
      assert.equal(init.result.serverInfo.name, "review-tracker");
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

      const list = await rpc(2, "tools/list");
      assert.equal(list.error, undefined);
      const toolNames = new Set(list.result.tools.map((t) => t.name));
      for (const req of ["create_run", "create_impl_run", "preflight_impl_run", "list_runs", "gate_status", "start_deployment"]) {
        assert.ok(toolNames.has(req), `missing MCP tool: ${req}`);
      }

      const runs = await rpc(3, "tools/call", { name: "list_runs", arguments: {} });
      assert.equal(runs.error, undefined);
      const payload = JSON.parse(runs.result.content[0].text);
      assert.ok(Array.isArray(payload.runs));
      assert.ok(typeof payload.server_version === "string" && payload.server_version.length > 0);

      const unknown = await rpc(4, "tools/call", { name: "does_not_exist_tool", arguments: {} });
      assert.equal(unknown.error?.code, -32602, "unknown tool should return JSON-RPC -32602 error");
    } finally {
      proc.stdin.end();
      const [code] = await new Promise((resolve) => {
        proc.once("exit", (c, sig) => resolve([c, sig]));
      });
      assert.equal(code, 0, `server exited with ${code}; stderr: ${stderr}`);
      assert.equal(stderr, "", `expected empty stderr, got: ${stderr}`);
    }
  });
});

describe("hold policy", () => {
  test("defaults, queries, and field builders", () => {
    assert.ok(HOLD_POLICIES.includes("ask"));
    assert.equal(holdPolicyOf({}), "ask");
    assert.equal(holdPolicyOf({ hold_policy: "bogus" }), "ask");
    assert.equal(holdPolicyOf({ hold_policy: "always_back" }), "always_back");
    assert.equal(holdTimeoutOf({ hold_policy: "ask" }), null);
    assert.equal(holdTimeoutOf({ hold_policy: "ask_timeout" }), HOLD_TIMEOUT_DEFAULT_SEC);
    assert.equal(holdTimeoutOf({ hold_policy: "ask_timeout", hold_timeout_sec: 30 }), 30);
    assert.equal(holdAsks({ hold_policy: "ask" }), true);
    assert.equal(holdAsks({ hold_policy: "ask_timeout" }), true);
    assert.equal(holdAsks({ hold_policy: "auto_policy" }), false);
    assert.deepEqual(holdPolicyFields("ask_timeout", 20), { hold_policy: "ask_timeout", hold_timeout_sec: 20 });
    assert.deepEqual(holdPolicyFields("always_back", 20), { hold_policy: "always_back" });
  });

  test("validates policy and timeout combinations", () => {
    assert.equal(holdPolicyError({ hold_policy: "ask" }), null);
    assert.equal(holdPolicyError({ hold_policy: "ask_timeout", hold_timeout_sec: 60 }), null);
    assert.match(holdPolicyError({ hold_policy: "invalid" }), /hold_policy/);
    assert.match(holdPolicyError({ hold_policy: "ask", hold_timeout_sec: 10 }), /ask_timeout/);
    assert.match(holdPolicyError({ hold_policy: "ask_timeout", hold_timeout_sec: 1 }), /whole number/);
    assert.match(holdPolicyError({ hold_policy: "ask_timeout", hold_timeout_sec: 9999 }), /whole number/);
  });
});

describe("test-paths matcher", () => {
  test("matches conventional test paths and rejects source files", () => {
    for (const p of ["test/a.mjs", "src/__tests__/x.ts", "pkg/foo_test.go", "tests/test_api.py", "a/b.spec.tsx", "spec/x_spec.rb", "src/FooTest.java"]) {
      assert.equal(isTestPath(p), true, `expected test path: ${p}`);
    }
    for (const p of ["src/app.mjs", "src/testing.mjs", "README.md"]) {
      assert.equal(isTestPath(p), false, `expected non-test path: ${p}`);
    }
  });

  test("supports custom globs including trailing slash and leading ./", () => {
    const match = testPathMatcher(["./qa/", "checks/*.mjs"]);
    assert.equal(match("qa/deep/case.js"), true);
    assert.equal(match("checks/smoke.mjs"), true);
    assert.equal(match("src/smoke.mjs"), false);
    assert.ok(globToRe("./foo/").test("foo/bar/baz.txt"));
  });
});

describe("ports registry", () => {
  test("reserves distinct port blocks and reclaims closed-run ports", () => {
    const stateDir = path.join(env.root, "ports-state");
    fs.mkdirSync(stateDir, { recursive: true });
    const tracker = path.join(stateDir, "t1.json");
    fs.writeFileSync(tracker, JSON.stringify({ status: "open", lanes: [{ id: "L-1", status: "running" }] }));

    const p1 = reservePort(stateDir, { run_id: "r1", lane_id: "L-1", tracker });
    const p2 = reservePort(stateDir, { run_id: "r1", lane_id: "L-2", tracker });
    assert.ok(p1 >= PORT_BASE + PORT_STEP);
    assert.notEqual(p1, p2);
    assert.ok(Math.abs(p2 - p1) >= PORT_STEP);
    assert.ok(fs.existsSync(portsFile(stateDir)));

    // Closing the run allows reclaiming p1
    fs.writeFileSync(tracker, JSON.stringify({ status: "closed", lanes: [{ id: "L-1", status: "merged" }] }));
    const tracker2 = path.join(stateDir, "t2.json");
    fs.writeFileSync(tracker2, JSON.stringify({ status: "open", lanes: [{ id: "L-1", status: "running" }] }));
    const p3 = reservePort(stateDir, { run_id: "r2", lane_id: "L-1", tracker: tracker2 });
    assert.equal(p3, p1);
    assert.ok(Array.isArray(freePorts([p1, p2])));
  });
});

describe("native-fs helpers", () => {
  test("resolves symlinks and rejects missing-parent traversal", () => {
    const dir = path.join(env.root, "nfs");
    const realDir = path.join(dir, "real");
    const linkDir = path.join(dir, "link");
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir);
    fs.writeFileSync(path.join(realDir, "a.txt"), "hello");

    assert.equal(nativePath(path.join(linkDir, "future.txt")), path.join(realDir, "future.txt"));
    assert.throws(() => nativePath(`${dir}/missing/../other`), (e) => e.code === "ENOENT");
    assert.throws(() => nativePath(path.join(realDir, "nope.txt"), { mustExist: true }), (e) => e.code === "ENOENT");
    assert.equal(readIfExists(path.join(realDir, "a.txt"), "utf8"), "hello");
    assert.equal(readIfExists(path.join(realDir, "nope.txt"), "utf8"), null);
  });
});

describe("release and safety invariants", () => {
  test("plugin.json and marketplace.json versions agree", () => {
    const plugin = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8"));
    const market = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ".claude-plugin", "marketplace.json"), "utf8"));
    const entry = market.plugins.find((p) => p.name === plugin.name);
    assert.ok(entry, `marketplace entry for ${plugin.name} exists`);
    assert.equal(entry.version, plugin.version);
  });

  test("server and runners never run git push or gh pr create", () => {
    for (const rel of ["server/impl.mjs", ...fs.readdirSync(path.join(TRACKER_ROOT, "server/build")).map((f) => `server/build/${f}`), "bin/lane-iter.mjs", "bin/wave-merge.mjs"]) {
      const src = fs.readFileSync(path.join(TRACKER_ROOT, rel), "utf8");
      const code = src
        .split("\n")
        .filter((l) => !/^\s*\/\//.test(l))
        .join("\n");
      assert.doesNotMatch(code, /\bgit\s+push\b|["']push["']\s*,|\bgh\s+pr\s+(?:create|merge)\b/, `${rel} must not push or open PRs`);
    }
  });
});
