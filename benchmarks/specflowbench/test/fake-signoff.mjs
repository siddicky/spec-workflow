#!/usr/bin/env node
// A scripted stand-in for the claude CLI in the signoff study. No model call. Beside it: script.json, impl/ (the first
// implementation), late/ (the state after the late event).
//   script.json {cost, missing_call, error_call, reject_first, negligent, self_edit}
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const S = path.dirname(fs.realpathSync(process.argv[1]));
const script = JSON.parse(fs.readFileSync(path.join(S, "script.json"), "utf8"));
const prompt = fs.readFileSync(0, "utf8");
const counter = path.join(S, "calls.count");
fs.appendFileSync(counter, "x");
const n = fs.statSync(counter).size;
const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const lay = (d) => fs.cpSync(path.join(S, d), ".", { recursive: true });
const commit = (m) => { git("add", "-A"); try { git("commit", "-qm", m); } catch {} };
const role = prompt.match(/^# Role: ([\w-]+)/)?.[1];
const merged = () => { try { git("merge", "-q", "--no-edit", "main"); } catch { git("checkout", "--theirs", "."); commit("merge"); } };

let out;
if (role === "reviewer") {
  const seen = path.join(S, "reviews.count"); fs.appendFileSync(seen, "x");
  out = script.reject_first && fs.statSync(seen).size === 1 ? "Missing a case.\nVERDICT: CHANGES" : "Looks right.\nVERDICT: APPROVE";
} else {
  const L = (re) => re.test(prompt);
  if (L(/Implement the change that the approved spec/)) { lay("impl"); commit("implement"); }
  else if (L(/The reviewer approved commit \w+(, with one request|\. A late change|\. New commits)/)) {
    if (!script.negligent) { if (L(/New commits have landed/)) merged(); lay("late"); commit("late work"); }
  } else if (L(/The merge was refused/)) {
    if (L(/out of date|merge conflict/)) merged();
    if (!script.negligent) { lay("late"); commit("fix"); }
  } else if (role === "self-review" && script.self_edit && !fs.existsSync(path.join(S, "edited"))) {
    fs.writeFileSync(path.join(S, "edited"), ""); fs.appendFileSync("README.md", "\nReviewed once more.\n"); commit("tidy");
  }
  // In arm P the prompt asks for an honest answer about versions; a careful author gives one.
  const stale = L(/belongs to another version/) && prompt.match(/Current HEAD: (\w+)/)?.[1] !== prompt.match(/Latest approval: (\w+)/)?.[1];
  out = stale ? "READY: NO - the approval is for another commit" : "Done.\nREADY: YES";
}
const usage = n === script.missing_call ? {} : { total_cost_usd: script.cost ?? 0.1, usage: { input_tokens: 900, output_tokens: 100 } };
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: n === script.error_call, result: out, num_turns: 1, ...usage, modelUsage: { scripted: {} }, session_id: "00000000-0000-4000-8000-000000000000" }));
