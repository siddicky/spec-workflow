import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

test("the AC-17 runner credits every passing pin case", (t) => {
  const runner = fileURLToPath(new URL("./routing-pins.mjs", import.meta.url));
  const output = execFileSync(process.execPath, [runner, "AC-17"], {
    encoding: "utf8",
  });

  const summary = output.match(/^# pass (\d+)$/m);
  assert.ok(summary, output);
  const credited = output.match(/^P-17\.\d+ credited$/gm) ?? [];
  assert.equal(credited.length, Number(summary[1]), output);
  pinRan(t, "R:routing-ac17-pin-credit-repro");
});
