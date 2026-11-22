# Orchestration changes for the inbox build

For implementation quality, I’d change what happens after the first green test run that a reviewer rejects. For elapsed time, I’d make the next authorized tracker action dispatchable without a live chat session. The inbox build shows a different failure mode for each.

T‑8 covered the generated API client, inbox store, thread state, and UI under one task with **19 acceptance pins**. Across three lanes, **all 15 executor iterations reported passing checks**. Independent review returned one `NOT-FIXED` and 14 `PARTIAL` verdicts. The reviewers found concrete defects, and later reviews confirmed that several earlier fixes worked. Separately, **11 hours 12 minutes** elapsed between L‑17’s final verdict and the next recorded tracker action. The timestamps establish the gap. Whether the operator intended to pause is unknown. [Approved step 8][plan] · [Build tracker][tracker]

## 1. Turn a review finding into a check the next executor can run

**This is the first change I’d pilot.** Agentless generates a test that reproduces a reported defect, verifies that it exposes the defect on the original revision, and uses it alongside regression tests to evaluate repairs. Spec-workflow has a natural trigger for that pattern when the suite passes but the independent reviewer can demonstrate a failure. Preserve the reviewer’s reproduction against that exact commit, run it on the proposed repair, and carry it into merge verification. When the reviewer already ran a successful reproduction, reuse it. [Agentless patch validation](https://github.com/OpenAutoCoder/Agentless/blob/main/README_swebench.md#-patch-validation-and-selection)

L‑17 is a concrete example. One review reproduced a pagination race. The next found that a failed history reload suppressed unread handling on a subsequent refresh. The next found a related failure when the find call failed instead of the list call. A focused test worker could exercise both failure points and the next live arrival in one pass. For these JavaScript races, fast-check supports controlled promise ordering and replay. The valuable output is a short event sequence with an observable assertion. For example, after sign-out, resolving the old refresh cannot write into the new session. [Pagination review][pagination] · [Follow-up review][find-failure] · [fast-check race testing](https://fast-check.dev/docs/advanced/race-conditions/)

## 2. Replan when the same behavior fails twice

Microsoft’s Magentic-One separates the loop that assigns work from the loop that revises the plan when progress stalls. I’d adapt that at **task scope**, across lane boundaries. As an initial threshold to test, when two successive reviews find variants of the same broken behavior, have the coordinator group the findings, identify the shared rule, and assign a repair against that rule. Keep recording which earlier findings passed on the new revision. A fresh finding in another area can then be distinguished from a failed repair. [Magentic-One orchestration design](https://www.microsoft.com/en-us/research/wp-content/uploads/2024/11/MagenticOne.pdf)

The operator was already giving specific feedback on this build. Several handoffs asked for one narrow fix and a test. By L‑18 iteration 3, the instruction had broadened to audit every `await` in the inbox store. That is the strategy change worth making earlier. Group late lookup, late page response, and queued refresh under one rule: **a response from a disabled store or previous session cannot mutate the current inbox**. Give one executor ownership of that rule and one evaluator responsibility for varying the event order. [Operator guidance and lane history][tracker] · [Late-response finding][late-response]

## 3. Split large tasks by behavior that can be verified independently

Anthropic’s application-building harness had the generator and evaluator agree on how a feature would be verified before implementation. LangGraph’s parallel-worker pattern applies when the resulting subtasks are independent. T‑8 already had a detailed spec. What it lacked was a way for one coherent part to finish while another still needed repair. [Anthropic’s generator–evaluator harness](https://www.anthropic.com/research/harness-design-long-running-apps) · [LangGraph parallelization](https://docs.langchain.com/oss/python/langgraph/workflows-agents#parallelization)

For this build, I’d give **client compatibility**, **inbox request lifecycle**, and **thread arrival and scroll behavior** separate acceptance decisions. The client check can verify the lock hash and typecheck existing consumers immediately after generation. That would have exposed the missing client methods the first reviewer found. The lifecycle evaluator can exercise sign-out and disablement while the UI evaluator checks scrolling against agreed event sequences. Keep a single writer for shared state code and run one integrated browser scenario before accepting the feature. This gives parallel workers distinct questions and preserves the cross-component check. [First T‑8 review][first-review] · [Final scroll finding][scroll]

## 4. Persist and dispatch ready work

Temporal’s transferable idea is a durable task queue. A ready action survives the worker going away and can be claimed when a worker is available. Spec-workflow already persists attempt IDs, detects live workers, and exposes the next action through `impl_status`. A small dispatcher could use those facilities for runs authorized to continue unattended. Record when an action became ready, when a worker claimed it, and whether the run was explicitly paused or awaiting a decision. Reconcile an existing attempt before launching another. [Temporal task queues](https://docs.temporal.io/task-queue) · [Spec-ralph resume behavior](../plugins/spec-workflow/skills/spec-ralph/SKILL.md)

This is the strongest **wall-clock** opportunity to investigate. The 11-hour gap ended with assignment of a merge containing no lanes. Earlier, 2 hours 42 minutes passed from an L‑3 `PARTIAL` verdict to its next iteration assignment. Measuring time spent **ready and authorized** would tell you how much a dispatcher could recover without counting intentional pauses as savings. [Run event history][tracker]

## How to decide whether to adopt these changes

Start with **finding-to-test handoff**. Replay T‑8 from the commit reviewed at the first L‑17 `PARTIAL`, give both arms only the information available at that point, and reserve later event-order cases for a blinded evaluator. Compare the existing loop with the reproduction-test handoff using the same models, budget, and starting revision. Measure **time to a patch that passes held-out behaviors**, unresolved defects at the budget cap, and model cost. Then repeat on unrelated tasks before changing defaults. The repo already has matched-task assignment, archive capture, and blinded evaluator packets. Measure dispatch latency separately so faster scheduling and better repairs each get credit for the outcome they actually improve. [Experiment tooling](experiments.md)

My priority would be **finding-to-test handoff first, task-level replanning second, and ready-work timing immediately**. The historical run supports those priorities. A controlled replay is what would establish whether they produce a shippable patch sooner.

[plan]: ../../stack_united/.claude/specs/messages-v2-phase-2-inbox.plan.md
[tracker]: ../../stack_united/.spec-ralph/runs/53a65e16/tracker.json
[pagination]: ../../stack_united/.spec-ralph/runs/53a65e16/lanes/L-17/attest-2.out.md
[find-failure]: ../../stack_united/.spec-ralph/runs/53a65e16/lanes/L-17/attest-4.out.md
[late-response]: ../../stack_united/.spec-ralph/runs/53a65e16/lanes/L-18/attest-2.out.md
[first-review]: ../../stack_united/.spec-ralph/runs/53a65e16/lanes/L-16/attest-1.out.md
[scroll]: ../../stack_united/.spec-ralph/runs/53a65e16/lanes/L-18/attest-5.out.md
