// Shared fixtures of the routing tests (model-routing plan step 2).
//
//   validRequest(point, overrides)  a complete IC-1/IC-2/IC-3 (and IC-5) request for `decide` at that point
//   validAnswers(overrides)         a complete IC-4 answer set for questions(), scores (2, 2)
//
// Overrides change only the field under test. For `state`, `facts` and `fixed` a plain-object override is merged into the
// default (a key set to `undefined` is missing, a key set to null is null); any other override replaces the value, so
// `{menu: undefined}` is a missing menu and `{menu: null}` a null one. validAnswers merges each question the same way.
// Nothing here is read from the production schema: the values are written out.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server");
const router = await import(path.join(SERVER, "router.mjs"));
const { defaultMenu, questions } = router;

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const merge = (base, over) => {
  const out = { ...base, ...over };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
};

const BUILD_STATE = { task_id: "T-1", title: "Add a thing", step_text: "Add the thing.", files: ["src/a.mjs"], stakes: "never break X", iteration: 1, reviews: 0, streak: 0, integrity_flags: 0 };
const REVIEW_STATE = { lens: null, diffstat: [{ path: "src/a.mjs", added: 3, removed: 0 }], open_findings: { critical: 0, major: 0, minor: 0, note: 0 }, awaiting_attestation: 0, stakes: "never break X" };
const BASE_FACTS = { protected: false, streak: 0, iteration: 1, replan: false, prev_tier: null, min_tier: null, fixed_reason: null, locked_vendor: null, tests_docs_only: false, changed_lines: null };

const DEFAULTS = {
  executor: {
    role: "executor",
    lane: "claude-1",
    fixed: { vendor: "claude", model: null, effort: "xhigh", tier: null },
    facts: { ...BASE_FACTS },
    state: { point: "executor", role: "executor", ...BUILD_STATE },
  },
  attester: {
    role: "attester",
    lane: "codex-1",
    fixed: { vendor: "codex", model: null, effort: "low", tier: null },
    facts: { ...BASE_FACTS },
    state: { point: "attester", role: "attester", ...BUILD_STATE, diffstat: [{ path: "src/a.mjs", added: 3, removed: 0 }], tests_docs_only: false },
  },
  gate: {
    role: "verify",
    lane: "codex",
    cycle: 1,
    fixed: { vendor: "codex", model: null, effort: "low", tier: null },
    facts: { ...BASE_FACTS, iteration: null },
    state: { point: "gate", role: "verify", ...REVIEW_STATE, cycle: 1, landed_tasks: [{ id: "T-1", title: "Add a thing" }], gate_scope: "full" },
  },
  plan_review: {
    role: "verify",
    lane: "codex",
    cycle: 2,
    fixed: { vendor: "codex", model: "gpt-6.2-astra", effort: "medium", tier: null },
    facts: { ...BASE_FACTS, iteration: null },
    state: { point: "plan_review", role: "verify", ...REVIEW_STATE, cycle: 2 },
  },
};

export function validRequest(point, overrides = {}) {
  const d = DEFAULTS[point];
  if (!d) throw new Error(`no fixture for point ${point}`);
  const req = {
    state: structuredClone(d.state),
    facts: structuredClone(d.facts),
    menu: defaultMenu(),
    ceiling: null,
    fixed: structuredClone(d.fixed),
    mode: "live",
    point,
    role: d.role,
    lane: d.lane,
    task_id: "T-1",
    ...(point === "executor" || point === "attester" ? { iteration: 1 } : { cycle: d.cycle }),
  };
  for (const [k, v] of Object.entries(overrides)) {
    if ((k === "state" || k === "facts" || k === "fixed") && isPlain(v)) req[k] = merge(req[k], v);
    else req[k] = v;
  }
  for (const k of Object.keys(req)) if (req[k] === undefined) delete req[k];
  return req;
}

// A complete IC-4 answer set for questions(): Scores (2, 2) at confidence 0.9, reasoning 0.1, stakes 0.
export function validAnswers(overrides = {}) {
  const q = questions();
  const score = (name, position) => ({
    type: "score",
    score: position,
    confidence: 0.9,
    legend: Object.fromEntries(q[name].criteria.map((text, i) => [String(i), text])),
    probabilities: { 0: 0.025, 1: 0.025, 2: 0.9, 3: 0.025, 4: 0.025 },
  });
  const base = {
    complexity: score("complexity", 2),
    capability_deserved: score("capability_deserved", 2),
    needs_deep_reasoning: { type: "noul", noul: 0.1 },
    touches_stakes: { type: "noul", noul: 0 },
  };
  const out = { ...base };
  for (const [k, v] of Object.entries(overrides)) out[k] = isPlain(v) && isPlain(base[k]) ? merge(base[k], v) : v;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

// Answers at the given Score positions (a shorthand over validAnswers).
export const answersAt = (complexity, capability, deep = 0.1, stakes = 0, over = {}) =>
  validAnswers({ complexity: { score: complexity }, capability_deserved: { score: capability }, needs_deep_reasoning: { noul: deep }, touches_stakes: { noul: stakes }, ...over });

// ---- the fake (PD-2), a request log, and a child with no TypeSafe key ----

export const setFake = (cfg) => {
  if (cfg === null || cfg === undefined) delete process.env.REVIEW_TRACKER_ROUTING_FAKE;
  else process.env.REVIEW_TRACKER_ROUTING_FAKE = JSON.stringify(cfg);
};

// Starts a request log in a fresh file under `dir`; returns {count(), lines()}.
let logSeq = 0;
export function startLog(dir) {
  const file = path.join(dir, `requests-${logSeq++}.log`);
  process.env.REVIEW_TRACKER_ROUTING_FAKE_LOG = file;
  const lines = () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { file, count: () => lines().length, lines };
}

// The routing environment of a routing test: the fake on, everything a pin sets off. Call at the top of each test.
export function resetRouting() {
  delete process.env.SPEC_ROUTING;
  delete process.env.REVIEW_TRACKER_ROUTING_FAKE;
  delete process.env.REVIEW_TRACKER_ROUTING_FAKE_LOG;
  delete process.env.REVIEW_TRACKER_JEV_TEST;
  delete process.env.REVIEW_TRACKER_JEV_BASE_URL;
  delete process.env.REVIEW_TRACKER_ROUTING_SDK_MODULE;
  delete process.env.TYPESAFE_API_KEY;
  process.env.REVIEW_TRACKER_JEV_FAKE = "1";
}

// Runs `script` (ES module source) in a fresh node child with no TypeSafe key: HOME an empty directory, no key, the fake off
// (jev.mjs fixes its key file path when it loads). Returns the parsed JSON the script printed.
export function noKeyChild(script, { cwd = os.tmpdir() } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "routing-nokey-"));
  const env = { ...process.env, HOME: home };
  for (const k of ["TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_FAKE", "REVIEW_TRACKER_ROUTING_FAKE", "REVIEW_TRACKER_ROUTING_FAKE_LOG", "REVIEW_TRACKER_JEV_TEST", "SPEC_ROUTING", "NODE_TEST_CONTEXT", "NODE_OPTIONS"]) delete env[k];
  return childJson(script, env, cwd, home);
}

import { spawnSync } from "node:child_process";
function childJson(script, env, cwd, cleanup) {
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env, cwd });
    if (r.status !== 0) throw new Error(`child exited ${r.status}: ${r.stderr}`);
    return JSON.parse(r.stdout);
  } finally {
    if (cleanup) fs.rmSync(cleanup, { recursive: true, force: true });
  }
}

// A keyed child with the fake off, extra environment `extra`, that runs `script` and returns the JSON it printed.
export function keyedChild(script, extra = {}, { cwd = os.tmpdir() } = {}) {
  const env = { ...process.env, TYPESAFE_API_KEY: "synthetic-local-test", ...extra };
  for (const k of ["REVIEW_TRACKER_JEV_FAKE", "SPEC_ROUTING", "NODE_TEST_CONTEXT"]) delete env[k];
  return childJson(script, env, cwd, null);
}

// ---- a local HTTP server in its own process (decide blocks this process's event loop while it waits for the child) ----

const SERVER_SOURCE = `
import http from "node:http";
import fs from "node:fs";
const [bodyFile, logFile] = process.argv.slice(1);
const server = http.createServer((req, res) => {
  let got = "";
  req.on("data", (c) => (got += c));
  req.on("end", () => {
    fs.appendFileSync(logFile, JSON.stringify({ url: req.url, body: got }) + "\\n");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(fs.readFileSync(bodyFile, "utf8"));
  });
});
server.listen(0, "127.0.0.1", () => process.stdout.write("port " + server.address().port + "\\n"));
`;

// {baseUrl, respond(bodyObject), requests(), stop()}: every POST gets the body last given to respond() as JSON.
export async function startHttpServer(dir) {
  const bodyFile = path.join(dir, "http-body.json");
  const logFile = path.join(dir, "http-log.jsonl");
  fs.writeFileSync(bodyFile, "{}");
  fs.writeFileSync(logFile, "");
  const child = spawn(process.execPath, ["--input-type=module", "-e", SERVER_SOURCE, bodyFile, logFile], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((resolve, reject) => {
    let buf = "";
    child.stdout.on("data", (c) => {
      buf += c;
      const m = /port (\d+)/.exec(buf);
      if (m) resolve(Number(m[1]));
    });
    child.on("exit", (code) => reject(new Error(`http server exited ${code}`)));
  });
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    respond: (obj) => fs.writeFileSync(bodyFile, JSON.stringify(obj)),
    requests: () => fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    stop: () => child.kill("SIGKILL"),
  };
}

// Points decide's child at a local server (the test hook of PD-2): a key, the fake off, the base URL.
export function useHttp(baseUrl) {
  delete process.env.REVIEW_TRACKER_JEV_FAKE;
  process.env.TYPESAFE_API_KEY = "synthetic-local-test";
  process.env.REVIEW_TRACKER_JEV_TEST = "1";
  process.env.REVIEW_TRACKER_JEV_BASE_URL = baseUrl;
}
