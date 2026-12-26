import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { cleanChildEnv, initGitRepo } from "./env.mjs";

const realCache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");

/** The pinned jar, found from the real home folder when this module is loaded, so import it before a test replaces HOME. */
export const CHECKER_JAR = path.resolve(process.env.TLA2TOOLS_JAR || path.join(realCache, "tlc", "tla2tools-1.7.4.jar"));
process.env.TLA2TOOLS_JAR = CHECKER_JAR;

const CODE = {
  "src/spend.mjs": `export function spend(account, amount) {
  if (amount > account.left) return false;
  account.left -= amount;
  return true;
}
`,
  "src/refill.mjs": `export const LIMIT = 4;

export const open = () => ({ left: LIMIT, refills: 0 });

export function refill(account) {
  if (account.left === LIMIT) return false;
  account.left = LIMIT;
  account.refills += 1;
  return true;
}

export const level = (account) => (account.left <= 1 ? "low" : "ok");
`,
};

const MODEL = {
  "Budget.tla": `---- MODULE Budget ----
EXTENDS Integers

CONSTANTS Limit, MaxRefills, CheckFunds

VARIABLES left, refills
vars == <<left, refills>>

Amounts == 1..3
Level == IF left <= 1 THEN "low" ELSE "ok"
Overdrawn == left < 0

Init == left = Limit /\\ refills = 0

Spend(amount) == /\\ CheckFunds => amount <= left
                 /\\ left' = left - amount
                 /\\ UNCHANGED refills

Refill == /\\ left # Limit
          /\\ refills < MaxRefills
          /\\ left' = Limit
          /\\ refills' = refills + 1

Done == left = 0 /\\ refills = MaxRefills /\\ UNCHANGED vars

Next == \\/ \\E amount \\in Amounts : Spend(amount)
        \\/ Refill
        \\/ Done

Spec == Init /\\ [][Next]_vars
====
`,
  "Rules.tla": `---- MODULE Rules ----
EXTENDS Budget

NeverOverdrawn == ~Overdrawn

Witness == left = 0 /\\ refills > 0
====
`,
  "Normal.cfg": `SPECIFICATION Spec
CONSTANTS
  Limit = 4
  MaxRefills = 3
  CheckFunds = TRUE
INVARIANT NeverOverdrawn
`,
  "Broken.cfg": `SPECIFICATION Spec
CONSTANTS
  Limit = 4
  MaxRefills = 3
  CheckFunds = FALSE
INVARIANT NeverOverdrawn
`,
  "Property.md": `# Property

An account never spends more than it has left.

Bounds: one account with a limit of 4, amounts of 1 to 3, at most 3 refills.
Assumptions: one caller at a time.
Rules: NeverOverdrawn
`,
};

const coverage = (synced) => ({
  schema_version: 1,
  repos: { repo: { synced } },
  items: [
    { repo: "repo", path: "src/spend.mjs", symbol: "spend", definition: "^export function spend\\(", lines: [1, 5] },
    { repo: "repo", path: "src/refill.mjs", symbol: "refill", definition: "^export function refill\\(", lines: [5, 10] },
    { repo: "repo", path: "src/refill.mjs", symbol: "level", definition: "^export const level = ", lines: [12, 12] },
  ],
});

const DRIVER = `import path from "node:path";
import { pathToFileURL } from "node:url";

const code = (file) => import(pathToFileURL(path.resolve(file)));
const { spend } = await code("src/spend.mjs");
const { open, refill, level } = await code("src/refill.mjs");

const STEPS = [
  { action: "Spend", inputs: { amount: 2 }, take: (account) => spend(account, 2) },
  { action: "Spend", inputs: { amount: 1 }, take: (account) => spend(account, 1) },
  { action: "Spend", inputs: { amount: 3 }, take: (account) => spend(account, 3) },
  { action: "Refill", inputs: {}, take: (account) => refill(account) },
];
const STEPS_PER_RUN = 5;

const print = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const runs = Number(process.argv[process.argv.indexOf("--runs") + 1]);

for (let run = 1; run <= runs; run++) {
  const account = open();
  const state = () => ({ left: account.left, refills: account.refills, Level: level(account) });
  print({ run, action: "Init", inputs: {}, state: state() });
  for (let n = 0; n < STEPS_PER_RUN; n++) {
    const { action, inputs, take } = STEPS[Math.floor(run / STEPS.length ** n) % STEPS.length];
    const taken = take(account);
    print({ run, action, inputs, state: state(), ...(taken ? {} : { refused: true }) });
  }
  print({ run, end: true });
}
`;

const VIEW = ["left", "refills", "Level"];

const CONFORMANCE = {
  "driver.mjs": DRIVER,
  "replay.json": `${JSON.stringify({ schema_version: 1, driver: ["node", "driver.mjs"], timeout_sec: 600, runs: 120, control_runs: 20, view: VIEW }, null, 2)}\n`,
  "edit.json": `${JSON.stringify({
    edits: [{ file: "src/spend.mjs", before: "if (amount > account.left) return false;", after: "if (amount < 1) return false;" }],
  }, null, 2)}\n`,
};

function writeFiles(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
}

/**
 * A git repo in `dir` with real code (`src/`), a guard of it (`demo` KI-1) and the driver, view and edit of its replay.
 * `drive(count)` runs the driver on the code as it is in the repo and gives the runs in the form `judge` takes.
 */
export function createReplayGuard(dir) {
  const repo = initGitRepo(dir, CODE);
  const specsDir = path.join(repo.dir, ".claude", "specs");
  const modelDir = path.join(specsDir, "demo.guards", "KI-1");
  const conformanceDir = path.join(specsDir, "demo.conformance", "KI-1");
  writeFiles(specsDir, {
    "demo.md": "# Demo\n> Status: APPROVED by user\n",
    "demo.known-issues.md": "# Known issues\n\n| ID | Issue | Status |\n|---|---|---|\n| KI-1 | An account can be overdrawn | open |\n",
  });
  writeFiles(modelDir, { ...MODEL, "Coverage.json": `${JSON.stringify(coverage(repo.head()), null, 2)}\n` });
  writeFiles(conformanceDir, CONFORMANCE);
  repo.git("add", "-f", ".claude");
  repo.git("commit", "-qm", "Add the guard");

  const drive = (count) => {
    const out = execFileSync(process.execPath, [path.join(conformanceDir, "driver.mjs"), "--runs", String(count)], {
      cwd: repo.dir, encoding: "utf8", env: cleanChildEnv(),
    });
    const lines = out.trim().split("\n").map((line) => JSON.parse(line)).filter((line) => !line.end);
    return Array.from({ length: count }, (_, n) => lines.filter((line) => line.run === n + 1));
  };
  return { repo, specsDir, slug: "demo", id: "KI-1", modelDir, conformanceDir, view: VIEW, drive };
}
