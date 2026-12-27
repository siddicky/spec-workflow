import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { mutationsOf } from "../server/mutation-rules.mjs";
import { judgeChange } from "../../skills/spec-guard/scripts/mutation-judge.mjs";

const clean = "Model checking completed. No error has been found.\n"
  + "9 states generated, 4 distinct states found, 0 states left on queue.";
const violated = (rule) => `Error: Invariant ${rule} is violated.`;
const finished = "Finished in 00s at (2026-12-26 10:00:00)";

test("a tool failure leaves the change open even with a matching exit code and result lines", async (t) => {
  const env = setupTestEnv("rt-mutation-checker-errors-");
  t.after(env.cleanup);
  const { modelDir, view } = createMutationGuard(path.join(env.root, "repo"));
  const file = "Budget.tla";
  const model = fs.readFileSync(path.join(modelDir, file), "utf8");
  const mutation = mutationsOf(model, "tla").find(({ before, after }) =>
    before.includes("Level == IF left <= 1") && after.includes("Level == IF left < 1"));
  assert.ok(mutation);

  const cases = [
    ["Normal.cfg", violated("NeverOverdrawn"), 12, "Error: Disk I/O error accessing the file for states."],
    ["Witness.cfg", clean, 0, 'Exception in thread "TLCWorker" java.lang.OutOfMemoryError: Java heap space'],
    ["Broken.cfg", clean, 0, "Error:Disk I/O error accessing the file for states."],
  ];

  for (const [config, output, status, error] of cases) {
    await t.test(config, () => {
      const replies = {
        "Normal.cfg": [clean, 0, ""],
        "Witness.cfg": [violated("NotWitness"), 12, ""],
        "Broken.cfg": [violated("NeverOverdrawn"), 12, ""],
        [config]: [output, status, error],
      };
      const bin = fs.mkdtempSync(path.join(env.root, "bin-"));
      const branches = Object.entries(replies).map(([name, [report, exit, diagnostic]]) => `
  *"-config ${name}"*)
    printf '%s\\n' '${report}' '${finished}'
    printf '%s\\n' '${diagnostic}' >&2
    exit ${exit}
    ;;
`).join("");
      fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
case "$*" in
  -version) printf '%s\\n' 'openjdk version "17.0.1"' >&2; exit 0 ;;
${branches}
  *) exit 1 ;;
esac
`, { mode: 0o755 });

      const previous = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${previous}`;
      try {
        const answer = judgeChange({ modelDir, view, runs: [], change: { file, ...mutation } });
        assert.equal(answer.outcome, "open", JSON.stringify(answer));
      } finally {
        process.env.PATH = previous;
      }
    });
  }
});
