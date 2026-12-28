# Warn on a one-sided check written as `if ... fi`

> Status: APPROVED by user on 2026-12-28

## Goal
`oneSided` in `review-tracker/server/orbstack.mjs` warns when a check prints its expected line only behind `&& echo`. The
same shape written as `if ...; then echo ...; fi` gets no warning (KNOWN-ISSUES, "FIXED attestations", item 2).

## Acceptance criteria
- AC-1: a command ending in `if COND; then echo EXPECTED; fi` (or `printf`), with no `else` or `elif`, is one-sided.
- AC-2: an `if` with an `else` or `elif`, an `if` that echoes another line, an `if` followed by another command, and a
  command that prints its state in both outcomes are not.
- AC-3: the `&&` shape is judged as before.
