#!/usr/bin/env node
// Runs one episode in its own process (the tracker keeps module state). Job on stdin, result file as the argument.
import fs from "node:fs";
import { runEpisode } from "../lib/episode.mjs";
const job = JSON.parse(fs.readFileSync(0, "utf8"));
try { fs.writeFileSync(process.argv[2], JSON.stringify(await runEpisode(job))); process.exit(0); } catch (e) { console.error(e.stack); process.exit(1); }
