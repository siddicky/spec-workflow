import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";
import { restoreCounterexamples } from "../bin/lane-iter.mjs";

const corpus = "test/oracle/corpus/price/";
const canonical = `${corpus}c3.json`;
const bytes = Buffer.from('{"n":61}\n');
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

test("captured corpus paths survive cleanup with identical bytes", async (t) => {
  for (const reported of [`./${canonical}`, `${corpus}/c3.json`]) {
    await t.test(reported, (t) => {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "rt-counterexample-path-")),
      );
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      execFileSync("git", ["init", "-q", root]);

      const file = path.join(root, canonical);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);

      const snapshot = { files: [], problem: null };
      const row = checkResult(
        { cmd: "node test/oracle/price.oracle.mjs", oracle: { ac: "AC-4", corpus, min_cases: 200 } },
        { exit: 1 },
        {
          cwd: root,
          output: `REFERENCE AC-4: cases=200 seed=42 corpus=2\nREFERENCE AC-4: COUNTEREXAMPLE ${reported}\n`,
          oracle_start: snapshot,
          oracle_end: snapshot,
        },
      );
      assert.deepEqual(row.oracle.counterexamples, [reported]);
      const [saved] = row.oracle.counterexample_files;
      assert.equal(saved.sha256, sha256(bytes));

      execFileSync("git", ["-C", root, "clean", "-fd"]);
      assert.equal(fs.existsSync(file), false);
      const [restoration] = restoreCounterexamples(
        [{ ...saved, ac: "AC-4", seed: "42" }],
        root,
      );
      assert.equal(restoration.outcome, "restored", restoration.reason);
      assert.deepEqual(fs.readFileSync(file), bytes);
    });
  }
});
