// Pin-runner fixture (IC-7): a committed file the runner is pointed at by routing-pin-runner.test.mjs. Not discovered by the ordinary suite.
import { test } from "node:test";
import { pinRan } from "../../routing-pins.mjs";
// C-11: a reproduction file with one test that never calls pinRan.
test("repro", () => {});
