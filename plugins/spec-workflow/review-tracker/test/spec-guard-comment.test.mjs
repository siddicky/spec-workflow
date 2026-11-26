import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const fixtures = fileURLToPath(new URL("./fixtures/tlc/", import.meta.url));
const record = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("a passing guard records only the active invariant in Normal.cfg", (t) => {
  const specs = fs.mkdtempSync(path.join(os.tmpdir(), "guard-comment-"));
  t.after(() => fs.rmSync(specs, { recursive: true, force: true }));
  const model = path.join(specs, "demo.guards", "KI-1");
  fs.mkdirSync(model, { recursive: true });
  fs.cpSync(path.join(fixtures, "checkout"), model, { recursive: true });
  fs.appendFileSync(
    path.join(model, "Normal.cfg"),
    "\n(* A candidate rule for a later check\nINVARIANT FutureRule\n*)\n",
  );
  fs.writeFileSync(
    path.join(model, "replay.map"),
    "Normal.cfg pass-normal\nWitness.cfg witness-reached\nBroken.cfg broken-violated\n",
  );
  const tracker = path.join(specs, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement",
    slug: "demo",
    status: "closed",
    outcome: "complete",
  }));
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), [
    "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
    "|---|---|---|---|---|---|",
    "| KI-1 | plan F-001 | retry | double charge | reuse the key | open |",
    "",
  ].join("\n"));

  const run = spawnSync(process.execPath, [record, specs, "demo", "KI-1", model, tracker], {
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: specs,
      TLC_CMD: path.join(fixtures, "fake-tlc.sh"),
      FAKE_FIXTURES: path.join(fixtures, "captured"),
    },
  });
  assert.equal(run.status, 0, run.stderr);
  const guards = fs.readFileSync(path.join(specs, "demo.guards.md"), "utf8");
  assert.match(guards, /^- Result: pass$/m);
  const rule = guards.match(/^- Rule: .*$/m)?.[0] ?? "";
  assert.match(rule, /AtMostOneCharge/);
  assert.doesNotMatch(rule, /FutureRule/);
});
