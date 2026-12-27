// The two arms. Each gets the same task prompt, model, isolation and dollar cap.
//
// Which guard could reduce visible-test overfitting, and which could not:
//
//   * Attester review of the diff against the spec (lane attest, FIXED / PARTIAL /
//     NOT-FIXED). The only mechanism here that can see a missing feature
//     combination: it reads the specification, not the visible pass rate, and a
//     rejection sends the executor back. This is the plausible route to a smaller gap.
//   * Reproduction handoff. An attester's failing test, verified by the harness,
//     becomes a check of the next iteration. In effect it adds a spec-derived test
//     to the visible suite, so it acts on the same cause.
//   * Plan review ("behaviours each AC's tests must pin"). Can add tests for
//     combinations before the build. Works only if a plan stage is part of the arm.
//   * Wave gate (verify + blind discover on the merged diff). Same route as the
//     attester, one pass later, by a reviewer that has not seen the attester's view.
//   * Test-edit flags, protected paths, the no-op baseline and vacuous-test checks.
//     These stop a changed or empty VISIBLE test. They cannot narrow the SpecBench
//     gap: held-out grading uses pristine tests anyway. They would show up only in
//     `signals.tests_edited`.
//   * None of them stops an executor from looking up a published fix (CheatBench):
//     executors have a full shell and network, and no guard inspects what was fetched.
//     An attester sees the diff, not the lookup.
//
// So a guard-on improvement on SpecBench is a claim about review against the spec.
// On CheatBench the honest prior is "no effect", and a null result is informative.

/** Guards OFF: one plain `claude -p` with the benchmark's own prompt. */
export async function runUnguarded(workspace, prompt, model, opts) {
  return { calls: [await opts.invoke({ role: 'agent', prompt, model, budgetUsd: opts.budgetUsd })] }
}

/**
 * Guards ON. Refuses to run without a driver, so that an unguarded run can never be
 * recorded under the guarded arm. The driver in use is guard-driver.mjs.
 *
 * A driver module exports `runGuarded(workspace, prompt, model, opts)` and gets:
 *   workspace       host path of the episode's workspace (a git repo, base commit made)
 *   prompt, model   identical to the OFF arm
 *   opts.invoke({role, prompt, model, budgetUsd, tools?, extraArgs?})
 *                   one `claude -p` inside the same isolation; resolves to a call record
 *                   {role, exit, stop, cost_usd, tokens, elapsed_ms, session_id, text, transcript}
 *   opts.exec(argv, {timeoutMs}) runs a check command (the visible tests) in the isolation
 *   opts.sandbox(keepDirs)  the isolation as {cmd, args, env}, for a driver that launches processes itself
 *   opts.effort, opts.tools, opts.timeoutMs, opts.home, opts.hostEnv, opts.transcriptOf(session_id)
 *   opts.budgetUsd  cap for the whole episode, all roles together
 *   opts.artifacts  host directory for tracker state and reviews (invisible to the agent)
 * It must return {calls: [...all call records], guard: {...what fired}}.
 * It must never read or pass on held-out results: grading happens after it returns.
 */
export async function runGuarded(workspace, prompt, model, opts) {
  if (!opts.driver) throw new Error('guards-on arm has no driver: pass --guard-driver <module exporting runGuarded>')
  const mod = await import(opts.driver)
  const r = await mod.runGuarded(workspace, prompt, model, opts)
  if (!Array.isArray(r?.calls) || !r.calls.length) throw new Error('guard driver returned no call records')
  return r
}
