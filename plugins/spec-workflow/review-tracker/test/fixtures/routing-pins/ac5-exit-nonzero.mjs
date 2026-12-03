// Pin-runner fixture (IC-7): a committed file the runner is pointed at by routing-pin-runner.test.mjs. Not discovered by the ordinary suite.
import { test } from "node:test";
import { pinRan } from "../../routing-pins.mjs";
// C-2: every test passes, but the child exits 3.
process.on("exit", () => {
  process.exitCode = 3;
});
for (let i = 1; i <= 18; i++) {
  const id = `P-5.${i}`;
  test(`${id} x`, (t) => {
    pinRan(t, id);
  });
}
