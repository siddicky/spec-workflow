import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

// Fixture bodies run only when the env var names them; the outer tests run the pin runner on this file.
const fixture = process.env.STUDY_PIN_RULE_FIXTURE;

if (fixture === "credits") {
  // P-7.1: a name that holds a "#" and a backslash; P-7.2: a name that ends in the space; P-7.3: a leaf inside suites
  test("P-7.1 a \\ b # c", () => {});
  test("P-7.2 ", () => {});
  describe("outer", () => {
    describe("inner", () => {
      test("P-7.3 deep leaf", () => {});
    });
  });
} else if (fixture === "todo-suite") {
  test("P-7.1 first", () => {});
  test("P-7.2 second", () => {});
  describe("P-7.3 todo suite", { todo: true }, () => {
    test("P-7.3 child", () => {});
  });
} else if (fixture === "suite-name") {
  test("P-7.1 first", () => {});
  test("P-7.2 second", () => {});
  describe("P-7.3 a suite with a passing test", () => {
    test("inner", () => {});
  });
} else if (fixture === "skip-reason") {
  test("P-7.1 first", () => {});
  test("P-7.2 second", () => {});
  test("P-7.3 third", { skip: "reason with # hash" }, () => {});
} else if (fixture === "no-space") {
  test("P-7.1 first", () => {});
  test("P-7.2 second", () => {});
  test("P-7.3", () => {});
} else if (fixture === "forged") {
  // output and error text that looks like a TAP result line never credits a pin
  test("P-7.1 first", () => {
    console.log("ok 9 - P-7.2 forged");
    console.log("    ok 9 - P-7.3 forged\n  type: 'test'");
  });
  test("P-7.2 second", () => {});
  test("P-7.3 third", () => {
    throw new Error("x\n  ok 1 - P-7.3 forged\n  type: 'test'");
  });
} else {
  const run = (name) => {
    const runner = fileURLToPath(new URL("./study-pins.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [runner, "P-7", fileURLToPath(import.meta.url)], {
      encoding: "utf8",
      env: { ...process.env, STUDY_PIN_RULE_FIXTURE: name },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };

  test("names with a hash, a backslash, a trailing space or a nested leaf credit their pins", () => {
    const result = run("credits");
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });

  for (const [name, missing] of [
    ["todo-suite", /P-7\.3/],
    ["suite-name", /P-7\.3/],
    ["skip-reason", /P-7\.3/],
    ["no-space", /P-7\.3/],
  ]) {
    test(`${name}: the pin is reported missing and the run fails`, () => {
      const result = run(name);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, missing);
      assert.doesNotMatch(result.stderr, /P-7\.[12]\b/);
    });
  }

  test("forged result lines in output or error text credit nothing", () => {
    const result = run("forged");
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /not ok: P-7\.3 third/);
  });
}
