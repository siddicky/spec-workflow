import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("rt-status-baseline-");
const bin = path.join(env.root, "bin");
fs.mkdirSync(bin);
function stub(name, body) {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}
stub("sha256sum", 'echo "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  $1"');
stub("docker", "exit 1");
stub("java", String.raw`
if [ "$1" = "-version" ]; then
  echo 'openjdk version "21.0.1" 2023-10-17' >&2
  exit 0
fi
violated() {
  printf '%s\n' "Error: Invariant $1 is violated." "Error: The behavior up to this point is:" \
    "State 1: <Initial predicate>" '/\ left = 4' "" \
    "3 states generated, 2 distinct states found, 1 states left on queue." "Finished in 00s"
  exit 12
}
case " $* " in
  *" Witness.cfg "*) violated NotWitness ;;
  *" Broken.cfg "*) violated NeverOverdrawn ;;
esac
[ "$NORMAL" = crash ] && exit 1
printf '%s\n' "Model checking completed. No error has been found." \
  "3 states generated, 2 distinct states found, 0 states left on queue." "Finished in 00s"
`);
const jar = path.join(env.root, "stub.jar");
fs.writeFileSync(jar, "stub\n");
const script = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/guard-record.mjs");

for (const outcome of ["blocked", "interrupted"]) {
  test(`a ${outcome} reset leaves the last-pass requirement in force`, () => {
    const { specsDir, modelDir, repo } = createReplayGuard(path.join(env.root, outcome));
    const entry = path.join(specsDir, "demo.guards.evidence", "KI-1");
    const childEnv = cleanChildEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, TLA2TOOLS_JAR: jar });
    for (const key of ["TLC_CMD", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW"]) delete childEnv[key];
    function record({ flags = [], preload = [], normal = "" } = {}) {
      const run = spawnSync(process.execPath,
        [...preload, script, specsDir, "demo", "KI-1", modelDir, "--commit", repo.head(), ...flags],
        { encoding: "utf8", env: { ...childEnv, NORMAL: normal } });
      assert.ifError(run.error);
      return { status: run.status, output: run.stdout + run.stderr };
    }

    for (let n = 0; n < 2; n++) {
      const pass = record();
      assert.equal(pass.status, 0, pass.output);
    }
    const [older, newer] = fs.readdirSync(entry).sort();
    const oldResult = path.join(entry, older, "result.json");
    fs.writeFileSync(oldResult, JSON.stringify({ ...JSON.parse(fs.readFileSync(oldResult, "utf8")), date: "2000-01-01" }));
    fs.renameSync(path.join(entry, newer), path.join(env.root, `${outcome}-pass`));
    fs.renameSync(path.join(specsDir, "demo.guards.md"), path.join(env.root, `${outcome}-guards.md`));

    const refusal = record();
    assert.equal(refusal.status, 3, refusal.output);
    assert.match(refusal.output, /the history of KI-1 is missing: every decided attempt/);
    const token = /--approve-property ([0-9a-f]{64})/.exec(refusal.output)?.[1];
    assert.ok(token, refusal.output);
    const stopAtChecker = `
      import cp from "node:child_process";
      import { syncBuiltinESMExports } from "node:module";
      const spawn = cp.spawnSync;
      cp.spawnSync = (command, ...args) => command === "sh" ? process.exit(9) : spawn(command, ...args);
      syncBuiltinESMExports();
    `;
    const preload = outcome === "interrupted"
      ? ["--import", `data:text/javascript,${encodeURIComponent(stopAtChecker)}`] : [];
    const reset = record({ flags: ["--approve-property", token, "--go", "Approve a new baseline"], preload, normal: "crash" });
    assert.equal(reset.status, outcome === "interrupted" ? 9 : 2, reset.output);

    const retry = record();
    assert.equal(retry.status, 3, retry.output);
    assert.match(retry.output, /the history of KI-1 is missing: every decided attempt/);
  });
}
