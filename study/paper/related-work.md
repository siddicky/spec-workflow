# Related work, platform settings, venue and data notes

Compiled 2026-12-28. Tags say how far each source was checked:
`[full]` paper text read; `[page]` web page or document fetched (often only the relevant passages);
`[abs]` abstract only; `[snippet]` search result only; `[measured]` our own spot measurement.
"We found no X" means a handful of web searches found none. It is not a systematic review.

## 0. Blunt summary

- **Already done:** checking that a prior approval and a prior passing check name the exact merged head, and counting why approvals went stale (base merge, rebase, new commit). Manji does this on one private repository (arXiv 2610.28683).
- **Already done:** the "what was approved is not what executed" framing for agents (arXiv 2609.38983, 2609.21081, 2606.02668). None of these is about pull-request merges.
- **Not found:** a multi-repository rate of approved-commit differs from merged-commit, or a controlled agent experiment with a merge-time evidence gate.
- **Biggest threat to our plan is the data, not prior work** (section 5): GH Archive is not a census, and after late October 2026 it has no PushEvents at all in the hours we sampled.

## 1. The two closest papers

### 1.1 Manji, "Who Approved This? Coding Agents, Human Accounts, and Merge-Gate Evidence at a Fintech Startup" (arXiv 2610.28683v1, 19 Oct 2026) [full]

**Questions.** What account records and agent transcripts establish about agents' part in approvals and merges; which merges had approval and required-check evidence on the exact merged revision, and what the others had in common; what the records show about review work.

**Data.** One private repository, three people, all agents Claude Code. 786 pull requests merged 21 Jul to 16 Oct 2026. GitHub API records, saved session transcripts, coordination files, a five-question survey of two engineers. Proprietary data; only aggregates and gate scripts to be released.

**Method.** "Core gate property" (Algorithm 1): a non-author approval naming the final head, not dismissed, plus a successful required check `test` on that head that started and finished before the merge. Agent commands matched to platform events. Periods: setup (to 27 Sep), transition (28 Sep to 2 Oct), enforced (from 3 Oct). The periods are history, not treatments.

**Results.**
- Setup: property held for 103 of 391 non-bot merges (26.3%). 264 had no non-author approval before merge; 22 more had an approval naming an earlier revision.
- Transition: 41 of 59.
- Enforced: 263 of 263 into main; 267 of 273 over all destinations. The 6 failures are stacked branches outside protection.
- 71 of the 263 (27%) rested only on an approval an agent session submitted through the lead's account.
- Gated phase: 106 approvals on 84 of 332 non-bot PRs (25.3%) were dismissed because the head changed; 83 of the 84 were re-approved on the merged head. Of the 106: 29 were base merges, 51 rebases or force-pushes, 26 new commits.
- Failures came from enforcement switched off, a merge script that recorded failed checks as passing, and an agent collapsing a stack through unprotected branches.

**Limits (the author's).** One repository; author is manager and operator; no audit log; unknown split between human and delegated decisions; two-week enforced period; no causal claim.

**Open, and what we would add.** Prevalence outside one team; change over time; comparison with humans; whether changes after approval altered content or behaviour; any controlled intervention. A public census addresses the first three (subject to section 5). The equal-compute experiment addresses the last.

**Overlap to admit.** Our "stale" definition and our `base_merge` / `rebase_same_commits` / `new_commits` labels match his decomposition. Cite him for it. His is computed from dismissal events and the API, so it is more exact than what GH Archive allows.

### 1.2 Wang, "Approval Laundering: Systematizing Approval-Execution Binding Failures in AI Coding-Agent Harnesses" (arXiv 2609.38983v1, 30 Sep 2026, "working draft") [full; sections 4 to 7 skimmed]

**Question.** After a human approves an action in a coding-agent harness, is the dispatched action the same one?

**Data and method.** Claude Code 2.1.197, headless. Six constructed failure classes (scope, argument, temporal, tool, delegation, semantic), N = 19 to 20 runs each, Bound-Gap Rate with Wilson intervals. Defense "Approval Token" (keyed capability over principal, agent, session, tool, arguments, scope, expiry), evaluated by paired replay of 118 runs with McNemar's test.

**Results.** Scope, temporal and delegation at BGR >= 0.94; argument 0.45 (95% CI 0.258 to 0.658); tool substitution 0.00 across tool identities and 1.00 by PATH substitution. The token removes delegation and (for a seeded session-mismatch construction) temporal failures; it does nothing for scope and no significant good for argument.

**Limits (the author's).** One harness and model; previous-session summaries leaked into every main-study trace; semantic class uses a lexical proxy; key stored in a same-user-readable file.

**Relation to us.** Different boundary: a tool call, not a merge. No census, no code review, no test evidence. Nothing planned by us is done there. Its lesson does apply: a gate that binds only recorded fields cannot see changed effects, so our receipts must say what they cannot see (environment, network, untracked inputs).

## 2. Other prior work

### Agent approvals and binding
1. **Kumar, "Loopjacking"** (arXiv 2609.21081) [abs]. Human approves A, implementation uses the decision for B; includes post-approval state substitution in released agent products. We study merges and test evidence.
2. **Weng, "What You Approve Is What Executes"** (arXiv 2606.02668) [abs]. Argues the approved action must be rendered from the real action and bound to what executes. Same principle, different layer.
3. **Bishop and Dilger, "Checking for Race Conditions in File Accesses"** (Computing Systems 9(2), 1996) [page]. Classic time-of-check-to-time-of-use: a checked property is assumed to still hold at use. Stale sign-off is this at merge time, so the framing is borrowed.
4. **Kainan and Hershman, "Agentic process evidence"** (arXiv 2610.40071) [abs]. Proposes attested records of agent sessions tied to delivery. It records what an agent did; we decide whether evidence still covers the merged revision.

### Review, approvals, and agents
5. **Sadowski et al., "Modern code review: a case study at Google"** (ICSE-SEIP 2018) [abs]. 9 million reviewed changes on motivations and practice. The abstract does not treat post-approval change.
6. **Li, Zhang, Hassan, "AIDev"** (arXiv 2602.09185) [abs]. 932,791 agent-authored PRs from five agents, 116,211 repositories; curated subset of 33,596 PRs with reviews and commits. A ready source to cross-check our agent labels and rates.
7. **Duma et al., "These Aren't the Reviews You're Looking For"** (arXiv 2605.02273, EASE 2026) [abs]. Most AI-generated PRs in AIDev get no review; reviews are mostly by agents. So our approved-PR population is a selected minority of agent PRs; report that share.
8. **Chung and Hassan, "Collaborator or Assistant?"** (arXiv 2605.08017) [abs]. 29,585 PR lifecycles by who initiates and who approves; merge governance stays mostly human. No commit-level binding.
9. **GitHub, "Copilot code review can now approve pull requests"** (changelog, 1 Sep 2026) [page]. Off by default; when enabled the approval counts, and is dismissed on new commits "just like a human reviewer's". The census must separate bot approvals.
10. **Gerrit label documentation** [page]. `copyCondition` controls which votes carry to a new patch set (e.g. `changekind:TRIVIAL_REBASE`, `NO_CODE_CHANGE`); uncopied votes become outdated. A platform that already encodes "which change invalidates approval", finer than GitHub's two switches.
11. **GitLab approval settings documentation** [page]. Approvals are removed by default when changes are added, and `git patch-id` is used to identify diffs. Stale-approval removal by diff identity is existing product behaviour.

### Branch protection and CI security
12. **OpenSSF Scorecard, Branch-Protection check** (checks.md) [page]. Scores whether projects use protection; says `DismissStaleReviews`, `RequireLastPushApproval`, `UpToDateBeforeMerge` and others need an admin token under classic protection but are accessible via Repo Rules. It measures settings, not merges that went through stale. Useful for our settings join.
13. **Zahan et al., "OpenSSF Scorecard"** (arXiv 2208.03412; IEEE S&P magazine 2023) [abs]. Applies Scorecard to npm and PyPI. We found no peer-reviewed study of the effect of these settings on stale merges.
14. **Pan et al., "Ambush from All Sides"** (arXiv 2401.17606) [abs]. Large measurement of CI/CD attack surfaces over 320,000+ repositories. Pipeline compromise, not approval or evidence staleness.
15. **Cider Security, bypassing required reviews with GitHub Actions** [snippet]. A workflow token could supply the approval. Shows the gate can be satisfied without a person; a different bypass from staleness.

### Merge conflicts and merge queues
16. **Brun et al., "Proactive detection of collaboration conflicts"** (ESEC/FSE 2011) [abs]. Conflicts in nine systems appear not only as textual overlaps but as later build and test failures. The reason evidence on the branch head may not hold after merging.
17. **Da Silva et al., "Detecting Semantic Conflicts with Unit Tests"** (arXiv 2310.02395) [abs]. Textual merge succeeds while behaviour conflicts; generated tests detect some. Motivates testing the merged tree.
18. **Ananthanarayanan et al., "Keeping Master Green at Scale"** (EuroSys 2019) [abs]. Uber's SubmitQueue guarantees build steps pass at every commit point. Solves test freshness, not approval binding.

### Attestation and supply chain
19. **SLSA v1.2 source requirements** [page]. Protected-branch changes need two trusted persons; "if additional changes are made during the review process, those changes MUST be reviewed as well." Our property is a requirement of an existing standard, not a new one. We measure how often public merges miss it and test a gate for it.
20. **Torres-Arias et al., "in-toto"** (USENIX Security 2019) [abs]. Signed metadata verifies the supply chain end to end. Our receipts should be an in-toto predicate, not a new format.
21. **Newman, Meyers, Torres-Arias, "Sigstore"** (CCS 2022) [abs]. Keyless signing with identity and transparency logs. Reusable for signing receipts.
22. **RFC 9943, SCITT architecture** (June 2026) [page]. Signed statements registered with a transparency service. A place to publish receipts; says nothing about their freshness.
23. **Lamb and Zacchiroli, "Reproducible Builds"** (IEEE Software 2022; arXiv 2104.06020) [abs]. Independent rebuilds give bit-for-bit identical artifacts. An analogue: verify instead of trusting the producer; test results are generally not reproducible in this strong sense.

### Test selection by file dependencies (prior art for receipts)
24. **Gligoric, Eloussi, Marinov, "Ekstazi"** (ISSTA 2015) [abs]. Tracks each test's dynamic file dependencies and skips unaffected tests. **This is the core of "a receipt lists every file the test read". Do not claim it.**
25. **Bazel remote caching documentation** [page]. Action cache keyed by action hash, with declared inputs; outputs reused when the action matches. Reuse of results by input hash is standard.
26. **Buck2 "Why Buck2"** [page, introduction only]. Meta's build system over a dependency graph with remote execution. Cite only as the same family.
27. **Memon et al., "Taming Google-scale continuous testing"** (ICSE-SEIP 2017) [abs]. Controls test workload using correlations between code, tests and change history. Selection at scale, not a security check.

### Mining validity and ethics
28. **Kalliamvakou et al., "The promises and perils of mining GitHub"** (MSR 2014) [abs]. Classic perils; e.g. almost 40% of pull requests that were merged do not appear as merged. Same kind of hazard as ours.
29. **GH Archive issues 310, 320, 326** [page]. Unofficial reports of large event loss (section 5).
30. **Gold and Krinke, "Ethical Mining"** (MSR 2020) [abs]. Mining repository data is research involving human subjects.

### AI control and equal-compute comparisons
31. **Greenblatt et al., "AI Control"** (arXiv 2312.06942) [abs]. Protocols with trusted and untrusted models that stay safe under intentional subversion. Our gate is a non-model trusted check; we should say whether agents in our study are adversarial (as designed, not).
32. **Tran and Kiela** (arXiv 2604.02460) [abs]. With equal thinking-token budgets, single agents match or beat multi-agent systems on multi-hop reasoning. An equal-compute baseline is now expected.
33. **Mohammadabadi, "PACE"** (arXiv 2611.17610) [abs]. Credit a gain only against a baseline given at least as much of the declared resources. Adopt this rule and state the resource vector.
34. **Koran et al., "Ensemble Monitoring for AI Control"** (arXiv 2605.15377) [abs]. Diverse monitors beat more copies of one. Related compute-controlled oversight; not merge evidence.

## 3. GitHub's own settings (docs.github.com, fetched 2026-12-28)

Sources: PB = https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches ;
RS = https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets ;
MQ = https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue ;
MQ2 = https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue

### Wording
- (a) Dismiss stale approvals (PB, RS): "dismiss stale pull request approvals when commits are pushed that affect the diff". "If the diff changes from this state (for example, because a contributor pushes new changes to the pull request branch or clicks Update branch, or because a related pull request is merged into the target branch), the approving review is dismissed as stale".
- (a) and (b) (PB): "approving reviews will be dismissed as stale if the merge base introduces new changes after the review was submitted."
- (b) (PB): "the most recent reviewable push must be approved by someone other than the person who pushed it". With it, stale reviews are not dismissed; the docs add that if you fear hijacking "it is safer to dismiss stale reviews."
- (c) Strict status checks (PB): "The branch must be up to date with the base branch before merging." Loose: "Status checks may fail after you merge your branch if there are incompatible changes with the base branch."
- Merge queue (MQ): the PR must pass required checks "when applied to the latest version of the target branch and any pull requests already in the queue". CI must handle `merge_group`.
- Required checks (troubleshooting page): "Required checks must pass on the latest commit SHA. Checks from earlier commits don't satisfy the requirement." A required check may also be `skipped` or `neutral` (PB).

### What each catches and misses

| Case after approval | (a) dismiss stale | (b) last-push approval | (c) up to date | Merge queue |
|---|---|---|---|---|
| New commit changing the diff | caught | needs approval by non-pusher | not approval; checks rerun on new head | not approval |
| Update branch (merge) button | caught if diff or merge base changes (docs name Update branch) | "reviewable push" not defined for this case: **test it** | forces this step; says nothing about approval | tests merged result, no update needed |
| Rebase / force-push, same diff | docs: merge-base changes dismiss; a 2023 changelog says approvals are preserved "in most situations where no new changes are introduced". Since 6 Oct 2026, stack "Rebase stack" preserves them | **test it** | no | no |
| Base moves, PR diff unchanged | caught only when the merge base gets new changes | same | catches for tests only | catches for tests only |
| Approval submitted on an already-outdated commit | **not documented: test it** (dismissal is described as triggered by later changes) | partly: any eligible non-pusher approval must cover the latest push | no | no |
| Admin or bypass actor | skipped by default under classic protection | same | same | same; also "jump the queue" (reorders, does not skip checks) |
| Stale test evidence | no | no | yes, forces checks on an up-to-date head | yes, checks the merge group |
| Branch not covered by any rule (stack branches) | no | no | no | no |

- PB: "By default, the restrictions of a branch protection rule don't apply to people with admin permissions". Rulesets use explicit bypass lists instead.
- A community report (discussion 210986, Oct-Nov 2026) says stacked PRs still lose approvals after base changes with unchanged diffs [page, user report].
- None of these checks that the tests which ran were meaningful or unchanged by the PR.

### Defaults, plans, cost
- Defaults: all of (a), (b), (c) and merge queue are opt-in; a repository has no protection rule until someone creates one. Once "require status checks" is on, strict is the documented default.
- Protected branches and rulesets: on GitHub Free only for **public** repositories; private ones need Pro, Team or Enterprise Cloud.
- Merge queue: public repositories **owned by an organization**, or private ones in organizations on Enterprise Cloud. Personal-account repositories cannot use it. MQ also says it cannot be used with wildcard branch protection patterns.
- Re-review cost: (a) re-review on every diff or merge-base change. (b) re-approval only after the latest push, by a non-pusher. (c) no re-review by itself, but the required update can trigger (a); and more CI runs ("More builds may be required"). Queue: more CI builds, no re-review. One measured cost: 25.3% of PRs had a dismissal (Manji, one repo).
- Push of a new commit to a queued PR: MQ2 lists removal for CI failure, timeout, user request, or "Branch protection failure"; it does not say what a new push does. Test it.

### Consequence for the study
Settings (a) and (c) together are free for public repositories and close most of the gap on covered branches. A rate over all public repositories mostly measures who has not switched them on. The gate has to be compared against those settings, on the cases they miss or charge for: unchanged-diff re-reviews, already-outdated approvals, bypass, unprotected branches, test evidence.

## 4. Venue and ethics

### ACM CCS 2027 (official: https://www.sigsac.org/ccs/CCS2027/cfp.html) [page]
Confirmed. Conference 11 to 15 October 2027, Atlanta. All deadlines 23:59 AoE.

| | Cycle A | Cycle B |
|---|---|---|
| Abstract | 11 Jan 2027 | **12 Apr 2027** |
| Paper | 15 Jan 2027 | **19 Apr 2027** |
| Artifact upload | 18 Jan | 22 Apr |
| Early reject | 3 Mar | 2 Jun |
| Rebuttal | 15 to 22 Mar | 21 to 28 Jun |
| Notification | 14 Apr | 14 Jul |
| Camera ready | 5 Jul | 8 Aug |

The owner's draft dates match cycle B.

- Format: ACM `sigconf`, unaltered; 12 double-column pages excluding bibliography, marked appendices and supplement; camera ready at most 15 pages total.
- Anonymity: full, including supplement and artifacts; own prior work in third person. This affects how AIGov and SpecFlow are named.
- Open Science appendix required, listing artifacts and anonymous access; unshared artifacts must be justified; link in paper and HotCRP by the paper deadline (three-day upload grace). Artifact evaluation optional after acceptance. This conflicts with keeping confirmatory tasks unreadable: plan a justified partial release.
- Ethics: an "Ethical Considerations" appendix for work involving human subjects, user data or real-world vulnerability analysis; follows the USENIX Security '26 policy; IRB approval alone is not enough.
- LLM use: writing help needs no disclosure; AI that affects research conclusions (e.g. producing artifacts) must be described in methods; AI cannot be an author; authors answer for accuracy, fabricated references or data may be desk-rejected. **Our extraction code, labels and agent runs are AI-produced: describe this.**
- Submission cap: 7 papers per author per cycle. Track candidates: Software Security, or Security Usability and Measurement.
- The page was read through a summarising fetch; re-read it before submitting.

### NeurIPS 2027
We found no official dates. Third-party trackers only estimate them [snippet]. Do not plan on them.

### Ethics of mining public repositories
- GitHub Acceptable Use Policies, section 7 [page]: "Researchers may use public, non-personal information from the Service for research purposes", with open-access publication required; no spam; comply with the Privacy Statement. https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies
- USENIX Security ethics guidance (the '25 companion page was read; the '26 page was not found) [page]: stakeholder analysis under the Menlo principles; justify any terms-of-service violation; disclose vulnerabilities.
- For us: report aggregates; do not publish logins, emails or commit messages; do not name individual repositories as having merged unreviewed code, or notify them first; do not contact people harvested from the data; ask the institution about ethics review; state open-access publication.

## 5. GH Archive

### Documented payload change [page]
https://github.blog/changelog/2025-08-08-upcoming-changes-to-github-events-api-payloads/ : announced 8 Aug 2025, brownout 8 Sep, in force 7 Oct 2025. Pull request events lose "fields that are slow to generate"; push events lose "commit summaries and counts"; `author_association` removed. GitHub says removed data stays available through REST. The post does not list every field.

Seen in the files [measured, single hours 2025-10-15, 2026-07-15, 2026-12-16]:
- PushEvent payload is only `before, head, push_id, ref, repository_id`.
- `payload.pull_request` is only `url, id, number, head, base`. There is **no author, body, `merged` or `merged_at`**. The merge is the action `merged`.
- Review objects keep `commit_id`, `state`, `submitted_at`, `user`.
- Consequence for `census/DEFINITION.md`: agent detection by PR author or body cannot read `pull_request` after Oct 2025. Use the `opened` event's actor and `head.ref`.

### Volume loss
[measured] One hour (15:00 UTC) per date from data.gharchive.org:

| Date | MB | events | PushEvent | PullRequest | Review |
|---|---|---|---|---|---|
| 2025-05-21 | 143 | 267,188 | 160,196 | 19,156 | 8,137 |
| 2025-05-28 | 87 | 160,989 | 94,266 | 11,407 | 4,867 |
| 2025-09-17 | 92 | 164,002 | 98,270 | 12,639 | 4,890 |
| 2025-10-15 | 38 | 143,453 | 95,425 | 9,139 | 3,677 |
| 2026-01-14 | 37 | 145,914 | 102,440 | 8,949 | 2,868 |
| 2026-03-11 | 27 | 157,644 | 125,481 | 3,323 | 1,099 |
| 2026-07-15 | 22 | 165,161 | 147,065 | 268 | 81 |
| 2026-09-16 | 27 | 62,583 | 40,601 | 6,626 | 1,859 |
| 2026-10-21 | 12 | 61,207 | 47,285 | 1,306 | 337 |
| 2026-10-28 | 3.0 | 3,004 | 0 | 1,043 | 484 |
| 2026-11-18 | 4.2 | 4,500 | 0 | 1,914 | 615 |
| 2026-12-16 | 4.5 | 4,364 | 0 | 1,733 | 396 |
| 2026-12-16, OpenDigger mirror | 490 | 741,432 | 282,671 | 152,298 | 45,150 |

So the size drop has two different causes: smaller payloads (Oct 2025: size falls much more than event count) and lost events (several steps).

### Explanation, as far as it goes
- No statement from GitHub or GH Archive maintainers was found. The causes below are users' analyses [page].
- Issue 326 (30 Oct 2026): ties a 42% fall on 2025-05-24 to a crawler change (`PAGE_LIMIT` 100 to 500 while the API clamps to 100 and one page is fetched); non-push events collapse in Feb-Mar 2026; near-total collapse from 27 Oct 2026. https://github.com/igrigorik/gharchive.org/issues/326
- Issue 310: event-ID gaps show only a fraction of events stored; commenters point to fetching only page 1; data fell sharply on 9 Oct 2025. https://github.com/igrigorik/gharchive.org/issues/310
- Issue 320: WatchEvent capture under 20% of stargazer records in 2026. https://github.com/igrigorik/gharchive.org/issues/320
- Best reading: the collector polls too little of a much larger public feed and appears unmaintained. The mirror's volume for the same hour shows the events still exist upstream. Why PushEvents vanish completely after 27 Oct 2026 is **unexplained**.
- Issue 323: OpenDigger runs a GH Archive-compatible archive since 6 Sep 2026 (`https://gharchive.open-digger.net/`), with its own stated gaps and one outage. https://github.com/igrigorik/gharchive.org/issues/323

### What this means for the census
- It is a **sample with unknown, time-varying, event-type-dependent inclusion**, not a census. Loss is documented from May 2025; event-ID gaps suggest it was never complete.
- A missing later approval makes a fresh merge look stale, and a missing push breaks cause labels. The coverage estimate in DEFINITION.md handles only reviews.
- Do not draw a time trend across mid-2025 onward without correction. Validate a random sample of PRs against the REST API (which paper 1 shows is exact) and report precision of the "stale" flag by month. Treat Nov 2026 on as unusable from GH Archive; consider OpenDigger from Sep 2026 and record it as a definition change.

## What is new, honestly

### Claims that can survive
1. **Scale and time.** A multi-repository measurement of how often public GitHub PRs were approved at one commit and merged at another, 2020 onward, humans, bots and declared agents apart. We found none. Survives only if stated as a sample, with API-validated precision and coverage bounds.
2. **What GitHub's free settings leave open, measured.** For stale merges, which would (a), (b), (c) or a queue have stopped, at what re-review and CI cost, against a merge-time gate. We found no such measurement. Survives only if settings behaviour is tested on real repositories (the "test it" cells) and settings are known for the analysed repositories (public rulesets, or a controlled replay).
3. **Controlled equal-compute experiment.** Coding agents with and without an independent evidence gate, on tasks the builders never saw, equal declared resources, outcome = defective or unreviewed code merged, plus cost. We found nothing that does this. Survives only if pre-registered and the gate's own compute is counted.

A smaller, conditional one: **carrying test evidence across a change** using read-file receipts as a security decision. Only if we show, on real merges, how often it safely avoids a rerun or re-review that (a) or (c) forces, and where read-sets are unsound.

### Claims to drop
- "First to identify" or "first to check" that the approved revision equals the merged one (Manji; SLSA already requires it).
- The cause split into base merge, rebase, new commit as a contribution (Manji).
- "Approval-execution binding" or TOCTOU framing as new (Bishop and Dilger; Wang; Kumar; Weng).
- Receipts listing files a test read as a new technique (Ekstazi, Bazel).
- A new signed attestation format or transparency idea (in-toto, Sigstore, SCITT).
- "GitHub cannot catch this" without qualification: dismiss-stale plus strict checks catch much of it on protected branches.
- "Census" and "all public merges since 2020".
- Any rate for late 2026 from GH Archive.
- "Agents cause stale merges" from the observational data; agent detection is declared-only and author fields are gone from PR payloads.
