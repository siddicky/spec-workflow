// Pin-runner fixture (IC-7): a committed file the runner is pointed at by routing-pin-runner.test.mjs. Not discovered by the ordinary suite.
import { test } from "node:test";
import { pinRan } from "../../routing-pins.mjs";
// C-7, R-1: two top-level passing tests are titled with P-5.3.
for (let i = 1; i <= 18; i++) {
  const id = `P-5.${i}`;
  test(`${id} x`, (t) => {
    pinRan(t, id);
  });
}
test("P-5.3 second passing test", (t) => {
  pinRan(t, "P-5.3");
});
