#!/usr/bin/env node
// Runs one signoff episode in its own process (the tracker keeps module state). Job on stdin.
import fs from "node:fs";
import { runEpisode } from "../lib/signoff/episode.mjs";
const job = JSON.parse(fs.readFileSync(0, "utf8"));
try { const r = await runEpisode(job); if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(r)); else process.stdout.write(`${JSON.stringify(r)}\n`); process.exit(0); }
catch (e) { console.error(e.stack); process.exit(1); }
