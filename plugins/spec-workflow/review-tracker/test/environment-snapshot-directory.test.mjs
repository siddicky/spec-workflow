import assert from "node:assert/strict";
import { test } from "node:test";
import { mergedCompose } from "../server/environment.mjs";

test("a snapshot repo directory can end in a slash", () => {
  const result = mergedCompose({
    backend: {
      dir: "services/backend/",
      sha256: "a".repeat(64),
      recipe: {
        services: ["app"],
        compose: { services: { app: { env_file: "app.env" } } },
      },
    },
  });

  assert.deepEqual(
    { problems: result.problems, envFile: result.compose.services.app.env_file },
    { problems: [], envFile: "./services/backend/app.env" },
  );
});
