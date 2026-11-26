// Starts a server file with old-rules creation switched on (PD-1), for the suites that create builds without a recipe or
// `runtime`: `node legacy-server.mjs <server file>`. The server serves on import (it reads standard input), and its first line
// cannot arrive before the setter below has run, because this module continues in the microtasks that follow the import.
// A server without the setter (an older copy) is served as it is. The installed server never goes through this file.
import path from "node:path";
import { pathToFileURL } from "node:url";

const file = process.argv[2];
if (!file) {
  process.stderr.write("usage: legacy-server.mjs <server file>\n");
  process.exit(2);
}
const server = await import(pathToFileURL(path.resolve(file)).href);
for (const [name, fn] of Object.entries(server)) if (typeof fn === "function" && /(old|legacy).*rules/i.test(name)) fn(true);
