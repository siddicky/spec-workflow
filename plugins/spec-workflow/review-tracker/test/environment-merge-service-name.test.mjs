import assert from "node:assert/strict";
import { test } from "node:test";
import { mergedCompose } from "../server/environment.mjs";

test("the merged Compose model retains an explicitly defined service named __proto__", () => {
  const service = { image: "example:1" };
  const merged = mergedCompose({
    api: {
      dir: "services/backend",
      sha256: "a".repeat(64),
      recipe: {
        services: ["__proto__"],
        compose: { services: { ["__proto__"]: service } },
      },
    },
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(merged.compose)).services,
    { ["__proto__"]: service },
  );
});
