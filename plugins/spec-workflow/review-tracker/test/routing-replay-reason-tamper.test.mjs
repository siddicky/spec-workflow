import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { BIN, read, setup } from "./routing-ac1011-flow.mjs";
import { setFake, validAnswers } from "./routing-fixtures.mjs";

test("replay detects a changed fallback reason while the choices stay fixed", async () => {
  const { F, root, build, plan } = await setup("replay-reason");
  const b = await build("reason", plan({
    slug: "reason",
    steps: [{ files: "src/a.mjs", check: "test -f README.md" }],
  }), { routing: "live" });

  const invalid = validAnswers();
  delete invalid.complexity.legend;
  setFake({ raw_answers: invalid });
  await F.route(b, ["T-1"]);
  await F.assignIteration(b, "T-1");

  const replay = (file) => spawnSync(process.execPath, [BIN, "replay", file], {
    encoding: "utf8",
  });
  const state = read(b.run.state_file);
  assert.equal(state.routing.decisions.length, 1);
  const [decision] = state.routing.decisions;
  assert.equal(decision.fallback, "invalid answer");
  assert.deepEqual(decision.answers_received, invalid);
  assert.deepEqual(decision.routed, decision.fixed_choice);
  assert.deepEqual(decision.ran, decision.fixed_choice);

  const original = replay(b.run.state_file);
  assert.equal(original.status, 0, original.stderr);
  assert.equal(JSON.parse(original.stdout).agree, 1);

  decision.fallback = "timeout";
  const copy = path.join(root, "tampered.json");
  fs.writeFileSync(copy, JSON.stringify(state));

  const result = replay(copy);
  assert.equal(result.status, 1, result.stdout || result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    decisions: 1,
    agree: 0,
    differ: 1,
    differing_ids: [decision.id],
  });
});
