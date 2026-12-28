import test from "node:test";
import assert from "node:assert/strict";
import { uploadRotated } from "../src/upload.mjs";

test("nothing to upload gives no keys", async () => {
  assert.deepEqual(await uploadRotated(import.meta.dirname, "app.log", { bucket: "logs" }), []);
});
