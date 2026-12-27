import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { mutationsOf } from "../server/mutation-rules.mjs";
import { judgeChange, judgeOriginal } from "../../skills/spec-guard/scripts/mutation-judge.mjs";

test("tool diagnostics invalidate both partial and full replay traces", async (t) => {
  const env = setupTestEnv("rt-mutation-replay-errors-");
  t.after(env.cleanup);
  const { modelDir, view } = createMutationGuard(path.join(env.root, "repo"));
  const file = "Budget.tla";
  const mutation = mutationsOf(fs.readFileSync(path.join(modelDir, file), "utf8"), "tla")
    .find(({ before, after }) => before.includes("Level == IF left <= 1") && after.includes("Level == IF left < 1"));
  assert.ok(mutation);

  const runs = [[
    { action: "Init", inputs: {}, state: { left: 4, refills: 0, Level: "ok" } },
    { action: "Spend", inputs: { amount: 2 }, state: { left: 2, refills: 0, Level: "ok" } },
  ]];
  const options = { modelDir, runs, view };
  const clean = "Model checking completed. No error has been found.\n"
    + "9 states generated, 4 distinct states found, 0 states left on queue.";
  const finished = "Finished in 00s at (2026-12-26 10:00:00)";

  for (const diagnostic of [
    "Error:Disk I/O error accessing the file for states.",
    'Exception in thread "TLCWorker" java.lang.OutOfMemoryError: Java heap space',
  ]) {
    await t.test(diagnostic, () => {
      const bin = fs.mkdtempSync(path.join(env.root, "bin-"));
      fs.writeFileSync(path.join(bin, "java"), String.raw`#!/bin/sh
case "$*" in
  -version) printf '%s\n' 'openjdk version "17.0.1"' >&2; exit 0 ;;
  *"-config Normal.cfg"*) printf '%s\n' '${clean}' '${finished}'; exit 0 ;;
  *"-config Witness.cfg"*) printf '%s\n' 'Error: Invariant NotWitness is violated.' '${finished}'; exit 12 ;;
  *"-config Broken.cfg"*) printf '%s\n' 'Error: Invariant NeverOverdrawn is violated.' '${finished}'; exit 12 ;;
  *"-config GR_Trace.cfg"*)
    marker=$(sed -n 's/^GR_Seen == PrintT(<<"\([^"]*\)".*/\1/p' GR_Trace.tla)
    [ -n "$marker" ] || exit 2
    printf '<<"%s", 1, 0>>\n<<"%s", 1, 1>>\n' "$marker" "$marker"
    if grep -Fq 'Level == IF left <= 1' Budget.tla; then
      printf '<<"%s", 1, 2>>\n' "$marker"
    fi
    printf '%s\n' '${clean}' '${finished}'
    printf '%s\n' '${diagnostic}' >&2
    exit 0
    ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });

      const previous = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${previous}`;
      try {
        const changed = judgeChange({ ...options, change: { file, ...mutation } });
        const original = judgeOriginal(options);
        assert.deepEqual(
          { caught: changed.outcome === "caught", original },
          { caught: false, original: false },
          JSON.stringify(changed),
        );
      } finally {
        process.env.PATH = previous;
      }
    });
  }
});
