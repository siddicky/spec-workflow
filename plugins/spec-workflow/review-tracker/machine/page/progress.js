export const PROGRESS = [
  ["Transition table in the tracker", "Working", "All state changes in one table; the 10,000-line function is 21 modules; every edge checks its evidence, and a test removes each piece from each edge."],
  ["Whole-build model", "Working", "One-task builds fully checked and compared with the real tracker. Larger plans and the TLA+ check are next."],
  ["Plan-review machine", "Under way", "Table and fixes are in; the deep call generator is running."],
  ["Build simulator", "First version", "Whole builds run with faults. Its faults were too mild and are being hardened, so there is no abort rate from it yet."],
  ["Replay of your recorded runs", "Ready to run", "Tried on states from three older versions; it has not seen your runs."],
  ["Adversarial tests", "Under way", "Written by a separate agent from the 33 itemised failures; the builders do not see them."],
  ["Old test suite", "Working", "Runs as a regression net; 47 of its behaviours are now small permanent tests."],
  ["Lean proof", "Done", "The review gate never opens on an unresolved must-fix finding, apart from the exceptions the code makes on purpose. Not worth extending to the whole tracker."],
];
