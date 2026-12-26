import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMutation, mutationsOf } from "../server/mutation-rules.mjs";

const cases = [
  '<?php $s = "{$row["a < b"]}";',
  '<?php $s = "{$row["?>"]}";',
  '<?php $s = "{$obj->method("a < b")}";',
];

for (const prefix of cases) {
  test(prefix, () => {
    const source = `${prefix}\n$x = 7;`;
    const changes = mutationsOf(source, "php");
    assert.deepEqual(changes.map((change) => applyMutation(source, change)), [
      `${prefix}\n$x = 8;`,
      `${prefix}\n$x = 6;`,
    ]);
  });
}
