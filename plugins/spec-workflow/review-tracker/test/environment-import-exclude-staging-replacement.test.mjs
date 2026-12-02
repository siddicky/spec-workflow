import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { applyExcludePlan } from "../server/environment.mjs";

test("a replacement staging symlink cannot change a source file", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".exclude-stage-replacement-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = path.join(root, "source");
  const target = path.join(root, "target");
  fs.mkdirSync(source);
  fs.mkdirSync(target);
  const secret = path.join(source, "credential");
  const exclude = path.join(target, "exclude");
  const original = Buffer.from("source fixture bytes\n");
  const existing = Buffer.from("# original exclude\n");
  fs.writeFileSync(secret, original);
  fs.writeFileSync(exclude, existing);

  const writeFileSync = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (file, data, options) => {
    const result = writeFileSync(file, data, options);
    if (typeof file === "string" && path.dirname(file) === target &&
        file !== exclude && options?.flag === "wx") {
      fs.unlinkSync(file);
      fs.symlinkSync(secret, file);
    }
    return result;
  });

  try {
    applyExcludePlan({
      file: exclude,
      existing,
      mode: null,
      content: Buffer.from("# original exclude\n/.spec-ralph/\n"),
    });
  } catch {
    // A refusal is acceptable. The source bytes must survive either outcome.
  }
  assert.deepEqual(fs.readFileSync(secret), original);
});
