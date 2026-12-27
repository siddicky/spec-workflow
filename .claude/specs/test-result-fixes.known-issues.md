# Known issues: test results are judged right

Limits of the plan for `.claude/specs/test-result-fixes.md` that its review found and that ship as they are. Review run `r-a6bc48a2-beae-4034-98e5-46f16cd118c9`.

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-025 | A reviewer's Vitest test uses the global `test` without any import, and its command is a script (`npm test`) whose Vitest prints only TAP or JUnit. The host does not see that Vitest ran and judges the test as before this change, so a hook that fails before the test's body can count as the failing test. The container gives no credit. | A test that is `verified` on the host from a script command, whose log has TAP or XML and no `Test Files` row. | Treat such a test as Vitest's when the checkout depends on `vitest`. | open |
