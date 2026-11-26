import assert from "node:assert/strict";
import { test } from "node:test";
import { mergedCompose } from "../server/environment.mjs";

test("a relative build context resolves inside its snapshot repo", () => {
  const merged = mergedCompose({
    api: {
      dir: "services/backend",
      sha256: "a".repeat(64),
      recipe: {
        services: ["api"],
        compose: { services: { api: { build: { context: "docker" } } } },
      },
    },
  });

  assert.deepEqual(merged.problems, []);
  assert.equal(merged.compose.services.api.build.context, "./services/backend/docker");
});
