import fs from "node:fs";
import { checkName, parseRotated } from "./naming.mjs";

// The rotated files of one log: [{ file, stamp, seq, gz }], in directory order.
export function listRotated(dir, name) {
  checkName(name);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => parseRotated(name, entry.name))
    .filter(Boolean);
}
