import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildMutant, RECORDER_SOURCE } from "../../skills/spec-guard/scripts/conformance/mutants.mjs";

const addedImport = "./replay-verdict.mjs";
const escapedImport = String.raw`\x2e/replay-verdict.mjs`;
const cases = [
  ["static import with an inline comment", 'import { driverFilesOf } from /* replay helper */ "./replay-verdict.mjs";'],
  ["bare import with an inline comment", 'import /* replay helper */ "./replay-verdict.mjs";'],
  ["dynamic import with an inline comment", 'const replayHelper = () => import(/* replay helper */ "./replay-verdict.mjs");'],
  ["dynamic import with a grouped specifier", 'const replayHelper = () => import(("./replay-verdict.mjs"));'],
  ["bare import with an escaped specifier", 'import "' + escapedImport + '";'],
];

for (const [name, statement] of cases) {
  test("P-12.2 refuses and names an unlisted " + name, (t) => {
    const read = fs.readFileSync;
    const recorder = read(RECORDER_SOURCE, "utf8");
    const source = path.join(os.tmpdir(), "rt-t13-virtual-recorder.mjs");
    const outDir = path.join(os.tmpdir(), "rt-t13-virtual-mutant");
    const text = recorder.replace('import path from "node:path";', 'import path from "node:path";\n' + statement);
    assert.notEqual(text, recorder);
    t.mock.method(fs, "readFileSync", (file, ...args) => file === source ? text : read(file, ...args));
    t.mock.method(fs, "mkdirSync", () => undefined);
    t.mock.method(fs, "writeFileSync", () => undefined);
    assert.throws(
      () => buildMutant("M1", outDir, { source }),
      (err) => err.message.includes(addedImport) || err.message.includes(escapedImport),
    );
  });
}
