import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { actionMirrorFindings, recorderPath } from "./guard-first-target.test.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..", "..");
const guardDir = path.join(root, ".claude", "specs", "guard-integrity.guards", "KI-69");

const fakeRecorder = ["alpha line", "beta line", "gamma line"];
const cite = (n, anchor) => `  \\* mirrors: ${recorderPath}:${n} "${anchor}"`;
const malformed = `  \\* mirrors: ${recorderPath} "beta line"`;

const moduleText = (closeMirror, publishCites, initStray = "") => `---- MODULE M ----
VARIABLES a, b
vars == <<a, b>>

Init ==
  /\\ a = "none"
  /\\ b = "open"
${initStray}
Close(r) ==
  /\\ b' = r
${closeMirror}
  /\\ UNCHANGED <<a>>

Publish(r) ==
  /\\ a' = r
${publishCites}
  /\\ UNCHANGED <<b>>

Next ==
  \\/ (\\E r \\in {r1, r2} : Close(r))
  \\/ (\\E r \\in {r1, r2} : Publish(r))
====
`;

test("a malformed mirrors line is flagged on the action that carries it", () => {
  const pub = moduleText(malformed, `${cite(2, "beta line")}\n${cite(3, "gamma line")}`);
  const findings = actionMirrorFindings(pub, fakeRecorder);
  assert.equal(findings.length, 1, `expected one finding, got ${JSON.stringify(findings)}`);
  assert.ok(findings[0].startsWith("Close"), `the finding does not name the action with the malformed line: ${findings[0]}`);
  assert.ok(!findings.some((f) => f.startsWith("Publish")), "Publish was blamed for Close's malformed line");
});

test("a missing mirrors line is not covered by citations elsewhere in the module", () => {
  const pub = moduleText("  /\\ UNCHANGED <<c>>", cite(2, "beta line"), cite(1, "alpha line"));
  const findings = actionMirrorFindings(pub, fakeRecorder);
  assert.equal(findings.length, 1, `expected one finding, got ${JSON.stringify(findings)}`);
  assert.ok(findings[0].startsWith("Close"), `the finding does not name the action without a citation: ${findings[0]}`);
});

test("one well-formed citation per action yields no findings", () => {
  const pub = moduleText(cite(2, "beta line"), cite(3, "gamma line"));
  assert.deepEqual(actionMirrorFindings(pub, fakeRecorder), []);
});

test("every action that Next uses cites the recorder at the bound commit", () => {
  const pub = readFileSync(path.join(guardDir, "Publication.tla"), "utf8");
  const m = /^\\\* bound: ([0-9a-f]{40})\s*$/.exec(pub.split("\n")[0]);
  assert.ok(m, "Publication.tla line 1 is not a \\* bound: line");
  const r = spawnSync("git", ["show", `${m[1]}:${recorderPath}`], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  assert.equal(r.status, 0, `git show at the bound commit failed: ${r.stderr}`);
  assert.deepEqual(actionMirrorFindings(pub, r.stdout.split("\n")), []);
});
