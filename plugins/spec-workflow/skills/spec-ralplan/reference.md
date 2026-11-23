# Review-loop reference for spec-ralplan

Vendored from the `adversarial-iteration-review` skill (sections: Dispatch model, Lanes, Run spec, Run tracking without campaign mode, Output contracts, Loop mechanics). Where it differs from `SKILL.md`, `SKILL.md` wins: it was checked against the live tracker. Tool names below use the short form `mcp__review-tracker__*`; in this plugin they are `mcp__plugin_spec-workflow_review-tracker__*`. Paths under `~/.zcode` describe the original ZCode install: here `assign_task` returns ready commands that point at the companions bundled in `review-tracker/companions/`, so never resolve a companion path yourself.

## Dispatch model: direct background tasks, NOT subagent lanes

**Inside Rex.** When this session runs in a Rex terminal, the tracker's lane commands start each Claude or Codex lane as a live interactive session in a Rex block: one tab per run (`review <name>`, `build <slug> w<n>`, `gate <slug> w<n>`), lanes tiled, focus left where it is. The block is recorded on the lane's result as `rex` (`status`, `impl_status`). Launch, wait for and record lanes exactly as described here: the command still writes the answer file and exits when the lane's first turn ends. Do not type into a lane's block, close it, or read it while the lane runs. The session stays open after its answer for the operator. Grok and Muse lanes still run headless. `REVIEW_TRACKER_REX=0` turns this off.

The invoker (main session) launches every lane itself as a background Bash
task; ZCode notifies on completion. Never route lanes through Agent-tool
subagents. Two reasons, each of which cost failed cycles:

1. **The plan caps Agent-tool concurrency at 3, server-side** — a 4th
   launch dies ~1.5s in with "user concurrency limit exceeded" and no local
   override exists. Background Bash tasks are local processes: no cap, so
   all four lanes run at once.
2. **Model-mediated forwarders idle out** ("launched in background, will
   report on completion") and their completion never propagates — observed
   on Codex AND Muse wrappers. Direct dispatch deletes that layer entirely
   and its token cost.

Under the hood each lane runs its **companion script** — deterministic
local Node, not a model, so none of the wrapper failure modes apply. It
carries the hard-won per-CLI mechanics: read-only flag combos, a 30-min
internal timeout with process-group kill (macOS has no `timeout` command),
codex `--json` final-message extraction, and session state for `--resume-last`.
Invoke it with an **absolute path** — `$ZCODE_PLUGIN_ROOT` is unset outside
plugin subagents. Resolve the latest cached version dynamically:

```bash
CLAUDE_MJS=$(ls -d ~/.zcode/cli/plugins/cache/siddicky-zcode-helpers/claude/*/scripts/claude-companion.mjs | sort -V | tail -1)
```

**Per-lane launch** — foreground companion *inside* the background Bash
task, so the completion notification fires only when the CLI actually
finishes (do NOT use the companion's own background mode). Write each
lane's self-contained prompt to a file and redirect stdout/stderr to stable
per-lane paths:

```bash
mkdir -p review-run/c1/prompts
# (write review-run/c1/prompts/claude-c1.md, then for each lane:)
node "$CLAUDE_MJS" task "$(cat review-run/c1/prompts/claude-c1.md)" --read-only \
  > review-run/c1/claude.md 2> review-run/c1/claude.err
```

Launch all four in one message (`run_in_background: true` each). Each
launch returns its task output-file path; a `<task-notification>` fires as
each completes. The `.md` file holds the final answer verbatim; `.err`
holds banners/warnings; nonzero exit = failure or timeout (check `.err`).

## Lanes (4 available; select per run — see Run spec)

| Lane | Companion → CLI | Read-only mechanics | Default lens |
|---|---|---|---|
| Claude | `claude-companion.mjs` → `claude -p --output-format json` | `--permission-mode plan` + `--disallowed-tools Edit,Write,NotebookEdit` | engineering-bug hunt |
| Codex | `codex-companion.mjs` → `codex exec --json --skip-git-repo-check` | `--sandbox read-only` (config override on resume) | spec/doc-consistency audit; independently recomputes arithmetic |
| Muse | `muse-companion.mjs` → `muse exec` | `--approval-mode never --user-input-auto-resolve --disable-write` (no `--trust-workspace`) | architecture/protocol semantics; strictest verdict reading — will REJECT on unmet criteria even at zero C/M |
| Grok | `grok-companion.mjs` → `grok -p` (prompt via temp `--prompt-file`) | `--deny Write --deny Edit` — NOT `--sandbox read-only` (docker.sock bug breaks it on this Mac) | independent adversarial (operator-style); framing-attack license: challenges the ledger's questions, not just its answers |

Different lenses find different bugs — that's the point. If a lane dies
(timeout, classifier, missing binary), it is re-run once; a second failure
hands its lens to the lane's declared `backup` automatically (v1.9). Only a
lane with no backup moves in-session, and the gate lists it under
`coverage_not_independent`. codex lanes also get an idle heartbeat
(`--idle-timeout-sec 900`): a CLI that prints nothing for 15 minutes is
stopped instead of burning the whole wall-clock timeout.

Raw-CLI fallback if a companion path is missing (cache cleaned or plugin
updated): use the flags in the table directly. Grok sessions: `-s <uuid>`
names a NEW session and errors on existing ids — resume is `-r <uuid>`;
muse resumes with `--session-id <uuid>`.

## Run spec (choose lanes, stances, mode; record it in the synthesis file)

**Stance** is *how a lane stands*; **lens** is *where it looks*. Assign both
explicitly — they were one prompt before and the bundling caused the
anchoring and verdict-fitting problems above.

| Stance | Sees | Produces | Votes | Observed fit in this project (not a model property) |
|---|---|---|---|---|
| `verify` | artifact + fix-ledger | per-fix GENUINE / PARTIAL / COSMETIC + any new findings | yes | Muse has read strictest here (catches cosmetic fixes); Codex recomputes arithmetic |
| `discover` | artifact + constraints ONLY — **blind**: no ledger, no prior findings | findings with severity + ref + fix; CRITICAL/MAJOR carry the triggering condition; **zero supported findings is a valid result** | yes | Claude on engineering bugs; any fresh invocation in cycle 2+ |
| `attack` | the position / plan / question set | top-5 attacks ranked by damage × likelihood in production, each with `Realism: EXPECTED\|EDGE` and the cheapest settling experiment; no verdict | never | Grok has taken the framing license best here |

Legacy role names still work: `adversary` = verify, `advisory` = attack.
The "fit" column records what these CLIs did under *these* prompts and
versions; re-check it rather than treating it as fixed disposition.

- **Lane ids** are `<cli>` or `<cli>-<tag>` (`claude-fresh`, `codex-blind`) —
  one CLI can run several stances/lenses, and a blind lane need not be a
  different vendor: a fresh invocation with the ledger withheld is blind.
  Whether several lenses on one model beat one lens on several models is
  **untested either way** (the Self-MoA result suggests repeated samples of
  the strongest model can beat a mixed ensemble) — vary it deliberately at
  matched cost and record which won.
- **Routing** — pick 2–3 lanes by artifact type instead of always four:
  code → discover + verify; protocol/spec → verify (Muse) + discover;
  arithmetic/claims → verify (Codex); plans and conclusions → attack.
  **Always keep one attack lane**: it is the only stance that catches a
  wrong question. Spend the saved slot on a **fresh-eyes discover lane in
  cycle 2+** (`add_lane`) — one that never saw cycle 1 and cannot anchor on
  the ledger. Below three lanes, say so in the synthesis.
- **Modes**:
  - `adversary` (default): voting stances only (verify/discover), gated loop
    over a fix-ledger. Used before executing expensive one-shot work.
  - `advisory`: attack stance only — "here is our position, break it". No
    gate; findings feed the operator's decision. Used when the question is
    "is this conclusion justified", not "is this artifact ready".
  - `combo`: voting lanes + ≥1 attack lane. The gate reads only the voting
    lanes; the attack lane's CRITICAL/MAJOR must be ADOPTED or
    ADJUDICATED-INVALID before the gate closes (STALE is insufficient).
    Observed need: the operator's own reviews found what three ledger-bound
    lanes missed — the attack lane is that coverage, institutionalised.
- **Gate rule** (per run, recorded at `create_run`):
  - `consensus` (default): finding-level. All voting lanes final; every
    CRITICAL/MAJOR adjudicated; every ADOPTED one has a landed fix **and a
    FIXED attestation from a lane that did not author the fix**. Declared
    verdicts never decide — if they disagree with the gate, that is a
    calibration warning for the synthesis.
  - `verdict` (legacy): ≥2/3 SHIP among voting lanes, dead lanes shrink the
    denominator. Runs created before v1.3 keep this rule automatically.
- **Pipeline**: gate the **plan** (advisory, cheap — plans are short and
  design errors are the expensive ones) before gating the **artifact**
  (adversary/combo). Fewer artifact cycles because structural mistakes never
  get implemented.

## Run tracking (review-tracker MCP)

A purpose-built local server (`server/review-tracker.mjs` next to this
skill, zero-dep Node, registered as `review-tracker` in
`~/.zcode/cli/config.json` mcp.servers) tracks runs and assigns lane
tasks. It never launches lanes itself — dispatch mechanics above are
unchanged; it is the bookkeeper and the gate calculator.

Per **run**: `create_run` once (mode, lanes with stances, `gate_rule`; pass
`base_dir` explicitly, session cwd is not the project — each lane comes
back with `prompt_guidance` for its stance). Per **cycle**:

1. write the per-lane prompt files → `assign_task` per lane (returns the
   ready-to-run companion command) → launch as background Bash tasks → on
   each `<task-notification>` `record_result` (output parsed; verdict line
   required under the `verdict` rule, optional calibration under `consensus`);
2. `ledger_add` every finding with its lane;
3. **cross-examine**: `assign_task kind=attest finding_ids=[…]` per lane
   with the *other* lanes' findings → `record_result kind=attest` parses the
   `ATTEST F-NNN: CONFIRM|REFUTE|CANNOT-VERIFY — evidence` lines (or
   `attest` manually when the lens ran in-session) → `apply_consensus`
   (`dry_run` first): corroborated → ADOPTED, refuted-with-evidence by two
   lanes → ADJUDICATED-INVALID, contested/uncorroborated → `adjudicate`
   yourself — that residue is the only judgment left to the orchestrator;
4. apply fixes (`adjudicate … cycle_fixed=N`); when a fix fails or exceeds
   you, `assign_task kind=propose` to an expert lane — the patch comes back
   as text, you apply it, and a **different** lane must attest `FIXED`
   (`PARTIAL`/`NOT-FIXED` hold the gate);
5. `gate_status` BEFORE executing → `next_cycle` (a cycle that did not
   reduce new must-fixes switches the next cycle to the propose strategy by
   itself; past `cycle_cap` it refuses) → `add_lane` a fresh-eyes discover
   lane → repeat; `close_run reason=…` ends the run. `next_action` returns
   the next step from the run's state at any point (v1.9).

Read path: `status` (board + consensus counts + convergence), `get_run`
(full dump), `list_runs`, and `lane_stats` — per-lane **adjudicator
acceptance rate**, independent re-discoveries, attestation agreement,
verdict calibration. Descriptive only: it measures what the orchestrator
accepted, not what was true; missed defects never enter the denominator;
routing on it would teach the loop to distrust whichever lane the
orchestrator misunderstands. Ground truth needs independently resolved
outcomes (seeded defects, post-execution failures). Once ZCode has
restarted since registration the tools are live in-session as
`mcp__review-tracker__*`.

The server encodes this skill's rules so they can't drift: the gate rule
per run (consensus by default); attack lanes never vote; combo requires
every attack-lane CRITICAL/MAJOR ADOPTED or ADJUDICATED-INVALID (STALE is
insufficient); a lane cannot CONFIRM/REFUTE its own report, cannot attest
a fix it proposed (self-preference guard), REFUTE needs evidence; explicit
verdicts and must-fix counts are cross-checked against the output file
(mismatch needs force=true, recorded); a no-output exit-0 result enters a
re-assignable `violated` status; re-runs are budgeted at one per lane per
cycle, then the declared backup takes over; `abandon_lane` retires a lane;
`next_cycle` refuses past the cap; a cycle that adopted new must-fixes
holds the gate for a confirmation cycle; adopting a CRITICAL/MAJOR needs
evidence; state persists in `<base_dir>/review-run/tracker.json` as the
audit record. Tests: `server/test-v14.sh`, `server/test-v13.sh`,
`server/test-close-run.sh`. If the server is unavailable, run exactly as
documented below — manual bookkeeping, same mechanics.

## Output contracts (embed in every prompt file; structure beats persona)

"You are a hostile senior reviewer" moves a model less than "list the
conditions under which this fails and the input that triggers each". The
role label sets the stance; the output structure decides what it produces.

- **verify / discover lanes**: findings ranked by severity
  (CRITICAL/MAJOR/MINOR/NOTE), each with line/section ref and a concrete
  one-line fix. **CRITICAL/MAJOR must state the triggering condition or a
  reproduction** — an un-evidenced must-fix is not a finding. **Ranked
  with overflow, not capped**: full detail on the top ~8, then one line
  each for the rest — a hard cap hides defects, ranking plus disclosure
  does not (role compliance has no natural stopping point; the evidence
  requirement is the filter). **"No supported findings" is a valid
  result** — say so in the prompt, or the lane invents some. Verify lanes
  additionally tag each ledger item GENUINE / PARTIAL / COSMETIC. Length
  ~80 lines. Verdict line (`VERDICT: SHIP` | `VERDICT: FIX-FIRST (N
  must-fix)`): required under the `verdict` rule; under `consensus` ask
  for it only as the lane's calibrated call — recorded, never gating.
- **attack lanes**: exactly the top-5 attacks ranked by damage × likelihood
  in production, each with its realism (EXPECTED or EDGE) and the cheapest
  experiment that would settle it. No verdict line.
- **every lane, spec-workflow 0.7.0**: each finding carries `Realism:
  EXPECTED|EDGE`. Only EXPECTED findings (or ones with Stakes damage) are
  recorded CRITICAL/MAJOR; EDGE ones are recorded MINOR and go to the
  known-issues file (SKILL.md section 3, "Realism").
- **attest (cross-examination) tasks**: one line per finding,
  `ATTEST F-NNN: CONFIRM|REFUTE|CANNOT-VERIFY — evidence` for open
  findings, `ATTEST F-NNN: FIXED|PARTIAL|NOT-FIXED — evidence` for adopted
  fixes. REFUTE without evidence is discarded by the server.
- **propose tasks**: the patch as text (unified diff or exact replacement
  blocks) per finding — the lane stays read-only; the operator applies it.

A result missing its contract is re-run once, then the lens goes to the lane's backup (in-session only when it has none).

## Loop mechanics

1. **Round 1 — independent.** Dispatch all lanes concurrently (no
   concurrency cap — see Dispatch model). Lanes must NOT see each other:
   independence is what makes agreement in round 2 meaningful. Wait for
   ALL results before touching the ledger — partial merges cause churn.
2. **Ledger.** `ledger_add` every finding with its lane. When a second
   lane reports the *same* defect from round 1, record it as
   `duplicate_of` the original — that is an **independent re-discovery**,
   the strongest corroboration there is, and it is kept apart from the
   prompted CONFIRMs of round 2 (a lane agreeing after being shown a claim
   is conditioned on it). Duplicates are signal, not noise. With many
   findings, run `jev_find_duplicates` and `link_duplicate` the ones you
   agree with instead of matching by eye.
3. **Round 2 — cross-examine selectively.** Send the CRITICAL/MAJOR and
   anything disputed to the *other* lanes for CONFIRM / REFUTE-with-
   evidence / CANNOT-VERIFY; skip MINOR/NOTE (cost grows with lanes ×
   findings — this round is cheap only when targeted). Then
   `jev_check_evidence`, then `apply_consensus require_jev_evidence=true`
   (`dry_run` first): a must-fix adopts only on an
   independent re-discovery or an evidenced CONFIRM; double-refuted →
   ADJUDICATED-INVALID; contested, uncorroborated and unevidenced-confirm
   must-fixes stay with you. Adjudicate that residue in the synthesis file
   (`review-synthesis-c<N>.md`) as ADOPTED / ADJUDICATED-INVALID / STALE
   (already answered empirically) — a reproducible failure settles a
   finding regardless of how many lanes agreed, and an unresolved
   contradiction stays unresolved. Pure debate — lanes seeing each other
   from the start — is worse: it herds toward a confident wrong answer.
4. **Fix.** Merge must-fixes; batch MINOR/NOTE into a separate pass. If a
   must-fix fails verification once, or the fix is beyond you, stop
   re-reviewing: `propose` it to an expert lane, apply the patch, and have
   a **different lane** attest FIXED — never the proposing lane (prefer a
   different vendor; the server enforces the lane rule). Expert patches can
   be wrong too: the attestation is the check, not the authorship.
5. **Next cycle.** `next_cycle` with the new `snapshot` (commit hash),
   then re-dispatch on it: verify lanes WITH the updated ledger
   ("GENUINE / PARTIAL / COSMETIC per fix"), discover lanes BLIND, plus a
   fresh-eyes discover lane that never saw cycle 1. Fresh prompts always —
   never resume old sessions for verification (stale context re-reports
   fixed findings); `--resume-last` is for open-ended follow-ups only.
6. **Gate.** `gate_status snapshot=<revision>` before executing; execute
   only on OPEN. Never execute between a fix and its attestation. A
   CRITICAL fixed this cycle must be attested on the gated revision (a
   MAJOR only warns). A cycle that adopted new must-fixes holds the gate:
   their fixes need one blind review round. A dead lane shrinks the quorum
   — say so in the synthesis.
7. **Stop on convergence, not on a count.** Stop when the gate opens. When
   a cycle fails to reduce new must-fixes, that is "stuck": `next_cycle`
   switches to the propose strategy (expert-authored fixes, then a narrow
   review). At the cap `next_cycle` refuses and the run closes HELD with
   its residue (`close_run reason=…`); no in-session decision is needed.

