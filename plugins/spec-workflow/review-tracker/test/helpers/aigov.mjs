// A small stand-in for AIGov Core over HTTP, and hand-written tracker state, for the aigov.mjs tests. The stand-in only
// mimics what those tests read: idempotency by event_id, a promotion gate on the same run id, and a verdict. The real
// service is exercised by test/aigov-real-service.mjs.
import http from "node:http";
import crypto from "node:crypto";

export const KEY = "test-key-never-stored-4c1f";
export const commitOf = (letter) => letter.repeat(40);

export async function startFakeAigov() {
  const runs = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw });
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { ok: false, message: "bad key" });
      if (req.method === "POST" && req.url === "/evidence") {
        const e = JSON.parse(raw);
        const list = runs.get(e.run_id) ?? [];
        const known = list.find((x) => x.event_id === e.event_id);
        if (known) return JSON.stringify(known) === raw ? send(200, { ok: true, duplicate: true, record_hash: hash(raw) }) : send(409, { ok: false, message: "DUPLICATE_EVENT_ID" });
        if (e.event_type === "model_promoted") {
          if (!list.some((x) => x.event_type === "evaluation_reported" && x.payload.passed)) return send(400, { ok: false, message: "policy_violation: model_promoted requires prior evaluation_reported with passed=true" });
          if (!list.some((x) => x.event_type === "human_approved" && x.event_id === e.payload.approved_human_event_id)) return send(400, { ok: false, message: "policy_violation: no matching human_approved" });
        }
        runs.set(e.run_id, [...list, e]);
        return send(200, { ok: true, record_hash: hash(raw) });
      }
      const m = req.url.match(/^\/compliance-summary\/(.+)$/);
      if (req.method === "GET" && m) {
        const list = runs.get(decodeURIComponent(m[1]));
        if (!list) return send(404, { ok: false, error: "run_not_found" });
        const last = list.findLast((x) => x.event_type === "evaluation_reported");
        const verdict = last && !last.payload.passed ? "INVALID" : list.some((x) => x.event_type === "model_promoted") ? "VALID" : "BLOCKED";
        return send(200, { ok: true, verdict, reason_codes: [] });
      }
      send(404, { ok: false });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, runs, requests, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}
const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");

export const envFor = (url) => ({ REVIEW_TRACKER_AIGOV_URL: url, REVIEW_TRACKER_AIGOV_API_KEY: KEY, REVIEW_TRACKER_AIGOV_TIMEOUT_MS: "2000" });

// Tracker state with one lane: `tested` is the commit its receipt names, `reviewed` the commit its attestation names.
export function stateFor({ mode = "enforce", runId = "i-test", tested = commitOf("a"), reviewed = tested, passed = true, stance = "FIXED", status = "done" } = {}) {
  return {
    run_id: runId,
    plan_sha256: "f".repeat(64),
    created_at: "2026-12-01T00:00:00.000Z",
    aigov: { mode, sent: {}, problems: {}, gates: [] },
    tasks: [{ id: "T-1" }],
    lanes: [{
      id: "L-1", task_id: "T-1", status, last_head_sha: reviewed,
      history: [
        { iter: 1, ts: "2026-12-01T00:01:00.000Z", head_sha: tested, all_passed: passed, failing: [], result_sha256: "0".repeat(64), result_path: "/nonexistent/result.json" },
        { attest: stance, by: "codex", ts: "2026-12-01T00:02:00.000Z", snapshot: reviewed, summary: "read the diff" },
      ],
    }],
  };
}
