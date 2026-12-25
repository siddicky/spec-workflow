# Known issues: guard models compared with the real code

Shipped with the plan for `.claude/specs/pdd-trace-replay.md`. Each row is a limit that the plan review or its author found and that ships as it is. Review run `r-cdc6ed8d-0206-43b6-9231-4128d9ec37a2`.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-020 | A finding is added to a gate run after the wave's gate was recorded. The tracker takes it, KI-2's model has no such step, and no scenario of its driver does it. | KI-2's section says that the model agrees with the code, while a build has a finding that came after `record_wave_gate`. | Add the step to the model when the rule holds with it, and a scenario to the driver. | open |
| KI-2 | plan, load-bearing assumptions | A replay of KI-11 of `messages-v2-ppm` or KI-1 of `messages-v2-ppm-ki-11` in stack_united. Their `Next` has a step without a name. | `not established`, naming the unnamed step. | Give the step a name in the model. | open |
| KI-3 | plan F-021 | A comment in `Rules.tla` changes on a guard whose latest decided attempt was recorded without full rule hashes. | The recording is blocked with `the text of Rules.tla changed since an attempt recorded without full hashes`, although no rule changed. | Approve once with the token in the reason. The attempt that follows has full hashes. | open |
