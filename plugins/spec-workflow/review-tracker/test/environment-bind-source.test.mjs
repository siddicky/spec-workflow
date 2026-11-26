import assert from "node:assert/strict";
import { test } from "node:test";
import { mergedCompose } from "../server/environment.mjs";

test("a long-form bind source resolves inside its snapshot repo", () => {
  const result = mergedCompose({
    backend: {
      dir: "services/backend",
      sha256: "a".repeat(64),
      recipe: {
        services: ["app"],
        compose: {
          services: {
            app: {
              image: "example:1",
              volumes: [{ type: "bind", source: "fixtures", target: "/fixtures" }],
            },
          },
        },
      },
    },
  });

  assert.deepEqual(result.problems, []);
  assert.equal(result.compose.services.app.volumes[0].source, "./services/backend/fixtures");
});
