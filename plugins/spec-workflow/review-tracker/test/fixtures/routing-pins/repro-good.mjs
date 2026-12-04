// Pin-runner fixture (IC-7): a committed file the runner is pointed at by routing-pin-runner.test.mjs. Not discovered by the ordinary suite.
import { test } from "node:test";
import { pinRan } from "../../routing-pins.mjs";
// C-9 control: a reproduction file with one marked test. The file name has no .test.mjs, so IC-7's marker is the whole name.
test("repro", (t) => {
  pinRan(t, "R:repro-good.mjs");
});
