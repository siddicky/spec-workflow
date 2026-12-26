import { fork } from "node:child_process";

const FEWEST_RUNS_TO_SHARE = 10;
const MOST_PROCESSES = 4;

const print = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);

function shareOut(runs) {
  const perProcess = Math.ceil(runs / MOST_PROCESSES);
  const shares = [];
  for (let first = 1; first <= runs; first += perProcess) shares.push([first, Math.min(runs, first + perProcess - 1)]);
  return shares;
}

/** Prints the lines of the lowest unfinished run at once and keeps those of later runs until their turn. */
function inOrder() {
  const waiting = new Map();
  let current = 1;
  return (line) => {
    if (!waiting.has(line.run)) waiting.set(line.run, []);
    waiting.get(line.run).push(line);
    while (waiting.get(current)?.length) {
      const next = waiting.get(current).shift();
      print(next);
      if (next.end) current += 1;
    }
  };
}

function shareAmongProcesses(driver, runs) {
  const emit = inOrder();
  const children = shareOut(runs).map((share) => fork(driver, ["--share", ...share.map(String)]));
  const failed = children.map((child) => new Promise((resolve, reject) => {
    child.on("message", emit);
    child.once("error", reject);
    child.once("close", (code, signal) => (code === 0 ? resolve() : reject(new Error(`a process of the driver ended with ${signal ?? `exit ${code}`}`))));
  }));
  return Promise.all(failed).catch((err) => {
    for (const child of children) child.kill("SIGKILL");
    throw err;
  });
}

/**
 * Makes runs 1 to `--runs <n>`, in this process or side by side in forked copies of `driver`.
 * `makeRuns(first, last, emit)` makes a share of them and calls `emit` with each line as soon as its call has ended.
 */
export async function runDriver(driver, makeRuns) {
  const [option, ...numbers] = process.argv.slice(2);
  const [first, last] = numbers.map(Number);
  if (option === "--share") {
    await makeRuns(first, last, (line) => process.send(line));
    process.disconnect();
  } else if (option !== "--runs" || !(first > 0)) throw new Error("usage: driver.mjs --runs <n>");
  else if (first < FEWEST_RUNS_TO_SHARE) await makeRuns(1, first, print);
  else await shareAmongProcesses(driver, first);
}
