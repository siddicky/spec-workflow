export const PROGRESS = [
  ["Transition table in the tracker", "Under way", "Every status write of a build now goes through one table-driven function; guards get ids next, then the 10,000-line function is split."],
  ["Whole-build model", "First version", "One-task builds fully checked. Larger plans, step-by-step comparison with the real tracker and a TLA+ check come next."],
  ["Plan-review machine", "Under way", "The same treatment for the review gate and its next-step advice."],
  ["Build simulator", "Under way", "Whole builds with stand-in executors, attesters, reviewers and containers, and injected faults."],
  ["Replay of your recorded runs", "Under way", "The command you will run on your computer."],
  ["Adversarial tests", "Under way", "Written by a separate agent from the 33 itemised failures; the builders do not see them."],
  ["Old test suite", "Under way", "The suite removed on 24 December is being made runnable as a regression net."],
  ["Lean proof", "Under way", "One property of the review gate, as a fixed-size trial."],
];
