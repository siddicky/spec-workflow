import fs from "node:fs";
import path from "node:path";
import { putObject } from "./bucket-client.mjs";
import { listRotated } from "./files.mjs";

// Copies the rotated files of a log to the bucket. Resolves to the object keys.
export async function uploadRotated(dir, name, { bucket, prefix = "" }) {
  const keys = [];
  for (const { file } of listRotated(dir, name)) {
    const key = `${prefix}${file}`;
    await putObject({ bucket, key, body: fs.readFileSync(path.join(dir, file)) });
    keys.push(key);
  }
  return keys;
}
