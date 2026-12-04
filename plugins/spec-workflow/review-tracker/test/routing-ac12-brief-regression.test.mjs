import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const runPinWithRoutingLine = `
  import assert from "node:assert/strict";
  import fs from "node:fs";
  import path from "node:path";

  const skill = path.resolve("plugins/spec-workflow/skills/spec-flow/SKILL.md");
  const read = fs.readFileSync;
  const template = read(skill, "utf8");
  const routingLine = /^Routing: <stages 2 and 3:[^\\n]*$/m;
  assert.match(template, routingLine);
  const changed = template.replace(routingLine, process.argv[1]);
  fs.readFileSync = (file, ...options) => file === skill ? changed : read(file, ...options);
  await import("./plugins/spec-workflow/review-tracker/test/routing-ac12.test.mjs");
`;

function assertPinRejects(line) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_COMPILE_CACHE;
  delete env.ROUTING_PIN_LOG;
  const result = spawnSync(process.execPath, [
    "--test-reporter=tap", "--input-type=module", "--eval", runPinWithRoutingLine, line,
  ], { encoding: "utf8", env });
  if (result.error) throw result.error;
  assert.match(result.stdout, /^not ok \d+ - P-12\.1 /m, result.stdout + result.stderr);
  assert.equal(result.status, 1);
}

test("P-12.1 rejects an incorrect review floor in the brief", () => {
  assertPinRejects(
    'Routing: <stages 2 and 3: "off" | "shadow: menu resolved, vendor map resolved, review floor quick" | "live: menu resolved, vendor map resolved, review floor quick">',
  );
});

test("P-12.1 requires the approved live menu slot", () => {
  assertPinRejects(
    'Routing: <stages 2 and 3: "off" | "shadow: menu resolved, vendor map resolved, review floor standard" | "live: vendor map resolved, menu resolved, review floor standard">',
  );
});
