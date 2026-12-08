// A deployment's setup output is not taken from the worktree where the tracker ran setup. A deployment snapshot derives it
// from one clean run of the recipe's `setup_cmds` at snapshot time (orbstack.mjs copySetupOutput), so it does not depend on
// the worktree's history: a retried, interrupted or no-op setup, or a file written between attempts, gives the same answer.
// Nothing about setup is recorded in a worktree.

// Run `run` (the setup commands of `trees`, [{dir, secretFiles}]) and return its result. Nothing is observed or recorded:
// what a deployment holds as setup output does not depend on this run. -> run's result
export async function observingSetup(trees, run) {
  return await run();
}
