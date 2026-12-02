import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

// One check per part of the credit rule (leaf, result and directive, name prefix), each on a fixture where P-7.1 and P-7.2
// pass and P-7.3 is the pin under test. Fixture bodies run only when the env var names them.
const fixture = process.env.STUDY_PIN_PARTS_FIXTURE;
const base = () => {
  test("P-7.1 first", () => {});
  test("P-7.2 second", () => {});
};

if (fixture === "parent-passing-child") {
  // leaf: a test() holding a passing subtest is a parent; the child's own name has no pin id
  base();
  test("P-7.3 parent", async (context) => {
    await context.test("child", () => {});
  });
} else if (fixture === "suite-passing-child") {
  base();
  describe("P-7.3 suite", () => {
    test("child", () => {});
  });
} else if (fixture === "parent-and-leaf") {
  // leaf: the child leaf credits the pin by its own name (the parent must match the runner's name pattern to run at all)
  base();
  test("P-7.3 parent", async (context) => {
    await context.test("P-7.3 leaf", () => {});
  });
} else if (fixture === "failing-leaf") {
  // result: a leaf that is not ok never credits
  base();
  test("P-7.3 fails", () => {
    throw new Error("boom");
  });
} else if (fixture === "todo-leaf") {
  // directive: a todo leaf never credits
  base();
  test("P-7.3 todo", { todo: true }, () => {});
} else if (fixture === "skip-leaf") {
  base();
  test("P-7.3 skipped", { skip: true }, () => {});
} else if (fixture === "separators") {
  // name: line separators, NEL and non-ASCII text after the prefix keep the credit
  test("P-7.1 a b", () => {});
  test("P-7.2  ", () => {});
  test("P-7.3 \u0085 café 日本語 \u{1f600}", () => {});
} else if (fixture === "separator-for-space") {
  // name: the prefix needs a space, not another separator
  base();
  test("P-7.3 x", () => {});
} else if (fixture === "other-prefix") {
  // name: the id must start the name, and P-7.30 is not P-7.3
  base();
  test("see P-7.3 later", () => {});
  test("P-7.30 other", () => {});
} else {
  const run = (name) => {
    const runner = fileURLToPath(new URL("./study-pins.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [runner, "P-7", fileURLToPath(import.meta.url)], {
      encoding: "utf8",
      env: { ...process.env, STUDY_PIN_PARTS_FIXTURE: name },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };

  for (const name of ["parent-passing-child", "suite-passing-child", "skip-leaf", "todo-leaf", "separator-for-space", "other-prefix"]) {
    test(`${name}: P-7.3 is reported missing and the run fails`, () => {
      const result = run(name);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /no passing test .*P-7\.3/);
      assert.doesNotMatch(result.stderr, /P-7\.[12]\b/);
    });
  }

  test("failing-leaf: the run fails on the not ok test", () => {
    const result = run("failing-leaf");
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /not ok: P-7\.3 fails/);
  });

  for (const name of ["parent-and-leaf", "separators"]) {
    test(`${name}: all three pins are credited and the run passes`, () => {
      const result = run(name);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.doesNotMatch(result.stderr, /no passing test/);
    });
  }
}
