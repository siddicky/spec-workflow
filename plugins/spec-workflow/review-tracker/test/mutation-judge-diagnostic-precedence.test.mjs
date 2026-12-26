import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { mutationsOf } from "../server/mutation-rules.mjs";
import { judgeChange, judgeOriginal } from "../../skills/spec-guard/scripts/mutation-judge.mjs";

const tlcBug = "TLC Bug: error while parsing ?";
const outOfMemory = "Error: Java ran out of memory.";

test("checker failures take precedence over endings and time limits", async (t) => {
  const env = setupTestEnv("rt-mutation-diagnostic-precedence-");
  t.after(env.cleanup);
  const { modelDir, view } = createMutationGuard(path.join(env.root, "repo"));
  const file = "Budget.tla";
  const mutation = mutationsOf(fs.readFileSync(path.join(modelDir, file), "utf8"), "tla")
    .find(({ before, after }) => before.includes("Level == IF left <= 1") &&
      after.includes("Level == IF left < 1"));
  assert.ok(mutation);

  const rulesFile = path.join(modelDir, "Rules.tla");
  fs.writeFileSync(rulesFile, fs.readFileSync(rulesFile, "utf8")
    .replace("Witness ==", "FewRefills == refills <= 3\n\nWitness =="));
  for (const config of ["Normal.cfg", "Broken.cfg"]) {
    fs.appendFileSync(path.join(modelDir, config), "\nINVARIANT FewRefills\n");
  }
  fs.writeFileSync(path.join(modelDir, "Broken.FewRefills.cfg"),
    fs.readFileSync(path.join(modelDir, "Normal.cfg"), "utf8").replace("MaxRefills = 3", "MaxRefills = 4"));

  const options = {
    modelDir,
    view,
    runs: [[
      { action: "Init", inputs: {}, state: { left: 4, refills: 0, Level: "ok" } },
      { action: "Spend", inputs: { amount: 2 }, state: { left: 2, refills: 0, Level: "ok" } },
    ]],
    limitSec: 1,
  };

  const configs = ["Normal.cfg", "Witness.cfg", "Broken.cfg", "Broken.FewRefills.cfg", "GR_Trace.cfg"];
  const cases = configs.flatMap((config) => [
    { config, mode: "ending", diagnostic: tlcBug },
    { config, mode: "timeout", diagnostic: outOfMemory },
  ]);
  cases.push({ config: "GR_Trace.cfg", mode: "normal timeout", diagnostic: outOfMemory });

  for (const { config, mode, diagnostic } of cases) {
    await t.test(`${config} with ${mode}`, () => {
      const targetReply = {
        ending: "",
        timeout: "exec sleep 5",
        "normal timeout": "exit 1",
      }[mode];
      const normalDelay = mode === "normal timeout" ? "exec sleep 5" : "";
      const bin = fs.mkdtempSync(path.join(env.root, "bin-"));
      fs.writeFileSync(path.join(bin, "java"), String.raw`#!/bin/sh
if [ "$1" = "-version" ]; then
  printf '%s\n' 'openjdk version "17.0.1"' >&2
  exit 0
fi
while [ "$#" -gt 0 ] && [ "$1" != "-config" ]; do shift; done
cfg=$2
if [ "$cfg" = '${config}' ]; then
  printf '%s\n' '${diagnostic}' >&2
  ${targetReply}
fi
original=no
if grep -Fq 'Level == IF left <= 1' Budget.tla; then original=yes; fi
clean() {
  printf '%s\n' 'Model checking completed. No error has been found.' \
    '9 states generated, 4 distinct states found, 0 states left on queue.'
  status=0
}
violated() {
  printf 'Error: Invariant %s is violated.\n' "$1"
  status=12
}
case "$cfg" in
  Normal.cfg)
    ${normalDelay}
    if [ "$cfg" = '${config}' ] && [ "$original" = no ]; then violated NeverOverdrawn; else clean; fi ;;
  Witness.cfg|Broken.cfg|Broken.FewRefills.cfg)
    if [ "$cfg" = '${config}' ] && [ "$original" = no ]; then
      clean
    else
      case "$cfg" in
        Witness.cfg) violated NotWitness ;;
        Broken.cfg) violated NeverOverdrawn ;;
        *) violated FewRefills ;;
      esac
    fi ;;
  GR_Trace.cfg)
    marker=$(sed -n 's/^GR_Seen == PrintT(<<"\([^"]*\)".*/\1/p' GR_Trace.tla)
    [ -n "$marker" ] || exit 2
    printf '<<"%s", 1, 0>>\n<<"%s", 1, 1>>\n' "$marker" "$marker"
    if [ "$cfg" != '${config}' ] || [ "$original" = yes ]; then
      printf '<<"%s", 1, 2>>\n' "$marker"
    fi
    clean ;;
  *) exit 2 ;;
esac
printf '%s\n' 'Finished in 00s at (2026-12-26 10:00:00)'
exit "$status"
`, { mode: 0o755 });

      const previousPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
      try {
        const changed = judgeChange({ ...options, change: { file, ...mutation } });
        const original = judgeOriginal(options);
        assert.deepEqual(
          { outcome: changed.outcome, by: changed.by, hasDiagnostic: changed.detail?.includes(diagnostic), original },
          { outcome: "open", by: "checker", hasDiagnostic: true, original: false },
          JSON.stringify({ changed, original }),
        );
      } finally {
        process.env.PATH = previousPath;
      }
    });
  }
});
