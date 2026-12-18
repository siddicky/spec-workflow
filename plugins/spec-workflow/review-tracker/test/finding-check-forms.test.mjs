// record_wave_gate's finding_checks (slack-relay build, 2026-12-17): a shell one-liner whose first word is an assignment
// with a command substitution (`r=$(mktemp -d) && cp ...`) was refused "the program ... does not resolve", because the
// program was read as the first whitespace word that is not VAR=value (`-d)`). The program is now the first command the
// one-liner runs, read quote- and substitution-aware, and the command must parse as /bin/sh. A program that does not
// resolve is still refused, and the refusal says what form is accepted. A check over 2000 characters is refused with the
// limit and the file form named; the schema says both up front.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, write } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-finding-check-forms-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
installFakeDocker(root, { exec: execRules(claimsOf({ steps: 1 })) });
const D = drivers(tools);

// the commands record_wave_gate refused in the slack-relay build, verbatim
const F006 = "r=$(mktemp -d) && cp -r daemon \"$r\"/ && mkdir -p \"$r\"/mod/hooks && printf '{ \"modules\": [\"./register.tsx\"] }\\n' > \"$r\"/mod/hooks/hooks.json && printf '# notes\\n' > \"$r\"/mod/hooks/README.md && SLACK_RELAY_ROOT=\"$r\" bash scripts/check-readonly.sh";
const F005 = "w=$(mktemp -d) && mkdir -p \"$w\"/sub && : > \"$w\"/sub/empty.test.ts && s=\"$PWD\"/scripts/run-ac.sh && { (cd \"$w\" && bash \"$s\" --any ./sub/empty.test.ts); test $? -eq 1; }";
const F021 = "node --input-type=module -e 'try { process.chdir(\"/app\"); } catch {}\nimport fs from \"node:fs\"; import os from \"node:os\"; import path from \"node:path\"; import { syncBuiltinESMExports } from \"node:module\";\nconst root = process.cwd();\nconst dir = fs.mkdtempSync(path.join(os.tmpdir(), \"v1-\"));\nfs.writeFileSync(path.join(dir, \"events.lock\"), \"999999\");\nconst real = { readFileSync: fs.readFileSync, writeSync: fs.writeSync, ftruncateSync: fs.ftruncateSync };\nconst el = await import(root + \"/daemon/src/event-log.ts\");\nlet A = null, B = null, reads = 0, nested = false;\nfs.readFileSync = function (p, ...rest) {\n  const out = real.readFileSync.call(fs, p, ...rest);\n  if (String(p).endsWith(\"events.lock\") && !nested) { reads++; if (reads === 2) { nested = true; try { A = el.open(dir); } catch { A = null; } nested = false; } }\n  return out;\n};\nsyncBuiltinESMExports();\ntry { B = el.open(dir); } catch { B = null; }\nfs.readFileSync = real.readFileSync; syncBuiltinESMExports();\nconst bothOpen = A !== null && B !== null;\nconst rec = (id) => ({ id, ts: \"1.0\", channel: \"D0AAA\", conv: \"dm\", reasons: [\"dm\"], text: id });\nlet partial = true, peer = null;\nfs.writeSync = function (fd, buf, off, len) { if (partial) { partial = false; return real.writeSync.call(fs, fd, buf, off, Math.min(12, len)); } const e = new Error(\"EIO\"); e.code = \"EIO\"; throw e; };\nfs.ftruncateSync = function (fd, size) { fs.writeSync = real.writeSync; syncBuiltinESMExports(); peer = B.append(rec(\"D0AAA:2.0\")); return real.ftruncateSync.call(fs, fd, size); };\nsyncBuiltinESMExports();\nlet aErr = null; if (bothOpen) { try { A.append(rec(\"D0AAA:1.0\")); } catch (e) { aErr = e.message; } }\nfs.writeSync = real.writeSync; fs.ftruncateSync = real.ftruncateSync; syncBuiltinESMExports();\ntry { A?.close(); } catch {} try { B?.close(); } catch {}\nlet has = false; try { const C = el.open(dir); has = C.has(\"D0AAA:2.0\"); C.close(); } catch {}\nconsole.log(`V1 probe: both_open=${bothOpen} peer_append=${peer} reopen_has=${has} lost=${peer === true && !has}`);\nprocess.exit(bothOpen || (peer === true && !has) ? 1 : 0);\n'";

// a one-step build whose wave 1 merged and whose gate lanes returned a clean review: record_wave_gate is the next call
async function gateReady(name) {
  const repo = makeRepo(root, name, { stateDir });
  const run = await createNewRulesBuild(tools, root, { name, repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  for (const g of gate.gate_lanes ?? []) {
    const prompt = path.join(root, `${name}-gate-${g.lane}.md`);
    write(prompt, g.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const review = `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${g.role === "attack" ? "" : "VERDICT: SHIP\n"}`;
    const a = await D.call("assign_task", { run_id: gate.gate_run_id, lane: g.lane, prompt_file: prompt });
    write(a.output_file, review);
    await D.call("record_result", { run_id: gate.gate_run_id, lane: g.lane, exit_code: 0 });
  }
  return { repo, run };
}
// record_wave_gate throws synchronously: call it inside the try
const refusal = async (call) => {
  try { await call(); } catch (err) { return err; }
  throw new Error("the call was not refused");
};

test("shell one-liners that start with an assignment from a command substitution are accepted as finding checks", async () => {
  const { run } = await gateReady("one-liner");
  const gate = await D.call("record_wave_gate", { run_id: run.run_id, finding_checks: { "F-006": F006, "F-005": F005 } });
  assert.equal(gate.wave, 1);
});

test("a one-liner whose first command's program does not resolve is still refused, naming that program and the accepted form", async () => {
  const { run } = await gateReady("no-program");
  const err = await refusal(() => D.call("record_wave_gate", { run_id: run.run_id, finding_checks: { "F-001": "r=$(mktemp -d) && no-such-program-xyz \"$r\"" } }));
  assert.match(err.message, /finding_checks\.F-001/);
  assert.match(err.message, /no-such-program-xyz/);
  assert.match(err.message, /\/bin\/sh -c/);
});

test("a finding check that does not parse as /bin/sh is refused", async () => {
  const { run } = await gateReady("no-parse");
  const err = await refusal(() => D.call("record_wave_gate", { run_id: run.run_id, finding_checks: { "F-001": "r=$(mktemp -d && test -d \"$r\"" } }));
  assert.match(err.message, /finding_checks\.F-001/);
  assert.match(err.message, /does not parse/);
});

test("a finding check over 2000 characters is refused with the limit and the file form; the schema states both", async () => {
  assert.ok(F021.length > 2000);
  const desc = tools.record_wave_gate.schema.properties.finding_checks.description;
  assert.match(desc, /2000/);
  assert.match(desc, /file/);
  const { run } = await gateReady("too-long");
  const err = await refusal(() => D.call("record_wave_gate", { run_id: run.run_id, finding_checks: { "F-021": F021 } }));
  assert.match(err.message, /finding_checks\.F-021/);
  assert.match(err.message, /2000/);
  assert.match(err.message, /executable file/);
});

test("the form the length refusal recommends is accepted: an executable file under output_dir, by path or through bash", async () => {
  const { run } = await gateReady("file-form");
  const outputDir = (await D.call("impl_status", { run_id: run.run_id })).output_dir;
  const file = path.join(outputDir, "finding-checks", "F-021.sh");
  write(file, `#!/bin/sh\n${F021.replace(/'/g, "'\\''")}\n`);
  fs.chmodSync(file, 0o755);
  const gate = await D.call("record_wave_gate", { run_id: run.run_id, finding_checks: { "F-021": file, "F-022": `bash ${file}` } });
  assert.equal(gate.wave, 1);
});
