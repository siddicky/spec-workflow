import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { nodeReportFlags, readTestLines } from "../server/repro-evidence.mjs";

const a = "/repo/test/a.test.mjs";
const b = "/repo/test/b.test.mjs";
const announce = (file) => ({
  type: "test:enqueue",
  data: { file, name: file, nesting: 0, line: 1, column: 1, type: "test" },
});
const summary = (file) => ({ type: "test:summary", data: { file } });

function body(file, name, outcome = "pass") {
  const location = { file, name, nesting: 0, line: 6, column: 32 };
  const error = outcome === "fail" ? {
    code: "ERR_TEST_FAILURE",
    failureType: "testCodeFailure",
    cause: new assert.AssertionError({ actual: 5, expected: 4 }),
  } : undefined;
  return [
    { type: "test:start", data: location },
    { type: `test:${outcome}`, data: { ...location, details: { type: "test", error } } },
  ];
}

async function readEvents(events, named) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twin-entry-report-"));
  try {
    const { files: [file] } = nodeReportFlags(
      dir, "", (p) => pathToFileURL(p).href, path.join, undefined, { testLines: true },
    );
    fs.writeFileSync(file.path, file.source);
    const saved = { argv: process.argv, execArgv: process.execArgv };
    let reporter;
    try {
      process.argv = [process.execPath, ...named];
      process.execArgv = ["--test"];
      ({ default: reporter } = await import(pathToFileURL(file.path).href));
    } finally {
      Object.assign(process, saved);
    }
    let lines = "";
    for await (const line of reporter(events)) lines += line;
    return readTestLines(lines).tests.find(({ name }) => name.endsWith(" gives 4"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("P-3.3 a file that also runs directly cannot lend its pass to an importer", async (t) => {
  const announced = [announce(a), announce(b)];
  for (const [mode, named] of [["explicit entries", [a, b]], ["discovery", []]]) {
    await t.test(`P-3.3 ${mode}`, async () => {
      const control = await readEvents([
        ...announced, ...body(a, "A loads"), summary(a),
        ...body(b, "gives 4"), ...body(b, "B loads"), summary(b),
      ], named);
      const patched = await readEvents([
        ...announced, ...body(b, "gives 4", "fail"), ...body(a, "A loads"),
        summary(a), ...body(b, "B loads"), summary(b),
      ], named);
      assert.equal(control.result, "passed");
      assert.equal(patched.result, "failed");
      assert.ok(
        control.name !== patched.name || control.unknown_entry || patched.unknown_entry,
        `different entry files were both credited as ${patched.name}`,
      );
    });
  }
});
