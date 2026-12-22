import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  fileSha256,
  replayTrace,
  runResult,
} from "../../skills/spec-guard/scripts/conformance/replay.mjs";
import {
  FIXTURE_FILES,
  loadFixture,
} from "../../skills/spec-guard/scripts/conformance/traces.mjs";

test("AC-2 invalid attempt storage is a discrepancy at the observed step", async (t) => {
  const { fixture, problems } = loadFixture(FIXTURE_FILES["Normal.cfg"]);
  assert.deepEqual(problems, []);
  const trace = fixture.traces[0];
  assert.equal(fixture.edges[trace.edges[0]].action, "TakeLock");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-invalid-state-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const recorderPath = path.join(dir, "invalid-attempt-layout.mjs");
  fs.writeFileSync(recorderPath, `
import fs from "node:fs";
import path from "node:path";

const [specs, slug, entry] = process.argv.slice(2);
const lock = path.join(specs, slug + ".guards.lock");
const fd = fs.openSync(lock, "wx");
fs.writeSync(fd, process.pid + " " + Date.now() + " 000000000000\\n");
fs.closeSync(fd);

const evidence = path.join(specs, slug + ".guards.evidence");
fs.mkdirSync(evidence, { recursive: true });
fs.writeFileSync(path.join(evidence, entry), "invalid attempt layout\\n");

const guards = path.join(specs, slug + ".guards.md");
fs.writeFileSync(guards + ".tmp", "stand-in\\n");
fs.renameSync(guards + ".tmp", guards);
`);

  const record = await replayTrace({
    trace, fixture, recorderPath, expectedSha256: fileSha256(recorderPath),
  });
  assert.equal(record.result, "discrepancy");
  assert.equal(record.discrepancies[0].step, 1);
  assert.ok(record.discrepancies[0].fields.includes("attempts"));
  assert.match(runResult([record]), /^not established: /);
});
