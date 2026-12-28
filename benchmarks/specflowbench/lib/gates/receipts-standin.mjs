// LOCAL STAND-IN for the receipts tool. What a test "read" is taken to be the JavaScript it loaded (V8 coverage), plus
// package.json and the set of test files. Files read as data are missed, so it is NOT a sound receipt.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../scenario.mjs";
import { runChecks, tmpdir } from "../signoff/repo.mjs";

const blob = (repo, commit, f) => { try { return git(repo, "rev-parse", `${commit}:${f}`); } catch { return null; } };
const tests = (repo, commit) => git(repo, "ls-tree", "-r", "--name-only", commit).split("\n").filter((f) => /(^|\/)test\/|\.test\.[cm]?js$/.test(f)).join("\n");

export function createReceipts() {
  return {
    name: "receipts-STANDIN",
    async record({ repo, commit, commands }) {
      const cov = tmpdir("so-cov-");
      try {
        const run = runChecks(repo, commit, commands, { env: { NODE_V8_COVERAGE: cov } });
        const root = run.dir, read = new Set(["package.json"]);
        for (const f of fs.readdirSync(cov)) for (const s of JSON.parse(fs.readFileSync(path.join(cov, f), "utf8")).result ?? []) {
          if (!s.url.startsWith("file:")) continue;
          const rel = path.relative(root, fileURLToPath(s.url));
          if (!rel.startsWith("..") && !path.isAbsolute(rel)) read.add(rel);
        }
        return { commit, passed: run.passed, output: run.output, read: Object.fromEntries([...read].sort().map((f) => [f, blob(repo, commit, f)])), tests: tests(repo, commit) };
      } finally { fs.rmSync(cov, { recursive: true, force: true }); }
    },
    holds(receipt, { repo, commit }) {
      const changed = Object.entries(receipt.read).filter(([f, h]) => blob(repo, commit, f) !== h).map(([f]) => f);
      if (changed.length) return { valid: false, reason: `changed since the receipt: ${changed.join(", ")}` };
      if (tests(repo, commit) !== receipt.tests) return { valid: false, reason: "the set of test files changed" };
      return { valid: true, reason: "every file the tests loaded is unchanged" };
    },
  };
}
