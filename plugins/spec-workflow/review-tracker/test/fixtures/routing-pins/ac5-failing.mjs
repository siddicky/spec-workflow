// Pin-runner fixture (IC-7): a committed file the runner is pointed at by routing-pin-runner.test.mjs. Not discovered by the ordinary suite.
import { test } from "node:test";
import { pinRan } from "../../routing-pins.mjs";
// C-3: P-5.3 fails.
for (let i = 1; i <= 18; i++) {
  const id = `P-5.${i}`;
  test(`${id} x`, (t) => {
    if (id === "P-5.3") throw new Error("boom");
    pinRan(t, id);
  });
}
