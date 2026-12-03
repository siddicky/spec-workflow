import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

const cli = fileURLToPath(new URL("../server/jev-calibrate.mjs", import.meta.url));
const fixturePath = new URL("../server/calibration/routing-fixture.json", import.meta.url);

const sdk = `
  import { appendFileSync } from "node:fs";

  export const score = (instructions, criteria) => ({ criteria });
  export const noul = (instructions, criteria) => ({ criteria });

  export class TypeSafeClient {
    async systemOne({ state, questions }) {
      const receivedExtraField = Object.hasOwn(state, "diff_hunk");
      appendFileSync(process.env.CALIBRATION_TEST_REQUEST_LOG, receivedExtraField ? "extra\\n" : "clean\\n");

      const scored = ({ criteria }) => ({
        type: "score",
        score: 2,
        confidence: 0.9,
        legend: Object.fromEntries(criteria.map((value, i) => [i, value])),
        probabilities: { 0: 0.025, 1: 0.025, 2: 0.9, 3: 0.025, 4: 0.025 },
      });
      return {
        model: "local-test",
        answers: {
          complexity: scored(questions.complexity),
          capability_deserved: scored(questions.capability_deserved),
          needs_deep_reasoning: { type: "noul", noul: 0.1 },
          touches_stakes: { type: "noul", noul: 0 },
        },
      };
    }
  }
`;

test("routing calibration enforces the executor request allow-list", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-calibration-state-"));
  try {
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
    const item = fixture.items[0];

    function run(name, state) {
      const input = path.join(dir, `${name}.json`);
      const log = path.join(dir, `${name}.log`);
      fs.writeFileSync(input, JSON.stringify({ ...fixture, items: [{ ...item, state }] }));
      const result = spawnSync(process.execPath, [
        cli, "--qset", "routing", "--fixture", input,
        "--cache", path.join(dir, `${name}-cache.json`),
        "--out-dir", path.join(dir, `${name}-reports`),
      ], {
        encoding: "utf8",
        env: {
          ...process.env,
          TYPESAFE_API_KEY: "synthetic-test-key",
          REVIEW_TRACKER_JEV_FAKE: "0",
          REVIEW_TRACKER_JEV_TEST: "1",
          REVIEW_TRACKER_ROUTING_SDK_MODULE: `data:text/javascript,${encodeURIComponent(sdk)}`,
          CALIBRATION_TEST_REQUEST_LOG: log,
        },
      });
      assert.ifError(result.error);
      return { result, requests: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim() : "" };
    }

    const baseline = run("valid", item.state);
    assert.equal(baseline.result.status, 0, baseline.result.stderr);
    assert.equal(baseline.requests, "clean");

    const custom = run("custom", { ...item.state, diff_hunk: "synthetic sentinel" });
    const expectedRequests = custom.result.status === 0 ? "clean" : "";
    assert.equal(custom.requests, expectedRequests, "the SDK must never receive the extra field");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  pinRan(t, "R:routing-calibration-request-state");
});
