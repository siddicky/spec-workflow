// Pin-runner fixture (IC-7): a committed file the runner is pointed at by routing-pin-runner.test.mjs. Not discovered by the ordinary suite.
import { test } from "node:test";
import { pinRan } from "../../routing-pins.mjs";
// C-1, R-1 control: all 18 pins of AC-5, each a top-level test that ends with pinRan.
for (let i = 1; i <= 18; i++) {
  const id = `P-5.${i}`;
  test(`${id} x`, (t) => {
    pinRan(t, id);
  });
}
