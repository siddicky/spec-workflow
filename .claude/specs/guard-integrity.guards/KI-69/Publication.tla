\* bound: 4e6ce2fc58083927104b0aee94af86bb684e69be
---- MODULE Publication ----
EXTENDS Naturals, Sequences

CONSTANTS Recorders, Outcomes, WriteAhead

VARIABLES attempts, section, status, lock, phase, witnessed
vars == <<attempts, section, status, lock, phase, witnessed>>

\* attempts: one record per attempt dir on disk, in attempt order; persisted
\* says the attempt's result.json is final. section: the entry's "Current
\* result" cell; status: the entry's Status cell. status collapses every
\* non-pass Status the recorder writes (guard failed, guard stale, guard
\* blocked) into one value "guard blocked": the rule reads only guarded or not.
\* lock: the publication lock holder ("none", or a recorder). phase: how far
\* each recorder has taken its single recording; the crashed values record
\* whether it stopped before or after its result.json was persisted.
\* witnessed: history flag, set by the publication that completes after the
\* other recorder died in its persist-to-publish window.

CrashedValues == {"crashed", "crashedPersisted"}
Terminal == {"finished", "crashed", "crashedPersisted"}
NoCrashYet == \A r \in Recorders : phase[r] \notin CrashedValues

RECURSIVE LastPersisted(_)
LastPersisted(i) == IF i = 0 THEN "none"
                    ELSE IF attempts[i].persisted THEN attempts[i].outcome
                    ELSE LastPersisted(i - 1)
LastPersistedOutcome == LastPersisted(Len(attempts))

LatestIsPersistedPass == Len(attempts) > 0 /\ attempts[Len(attempts)].outcome = "pass" /\ attempts[Len(attempts)].persisted

Init ==
  /\ attempts = <<>>
  /\ section = "none"
  /\ status = "open"
  /\ lock = "none"
  /\ phase = [r \in Recorders |-> "idle"]
  /\ witnessed = FALSE

TakeLock(r) ==
  /\ lock = "none"
  /\ phase[r] = "idle"
  /\ lock' = r
  /\ phase' = [phase EXCEPT ![r] = "locked"]
  /\ UNCHANGED <<attempts, section, status, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:1807 "holder = acquireLock(lockFile);"

\* The write-ahead: a blocked recheck is published before the checker runs,
\* so a recorder that dies later leaves a non-pass showing.
DemoteStatus(r) ==
  /\ phase[r] = "locked"
  /\ WriteAhead
  /\ status' = IF status = "guarded" THEN "guard blocked" ELSE status
  /\ phase' = [phase EXCEPT ![r] = "demoted"]
  /\ UNCHANGED <<attempts, section, lock, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:2253 "nextStatus(was, [...history, pending], fixSlug);"

WriteAheadSection(r) ==
  /\ phase[r] = "demoted"
  /\ WriteAhead
  /\ section' = "blocked"
  /\ phase' = [phase EXCEPT ![r] = "waSectioned"]
  /\ UNCHANGED <<attempts, status, lock, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:2277 "publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts: [...history, pending]"

\* The attempt dir exists and the checker has spoken: the attempt's outcome is
\* fixed, its result.json not yet written.
CreateAttempt(r, o) ==
  /\ phase[r] = IF WriteAhead THEN "waSectioned" ELSE "locked"
  /\ o \in Outcomes
  /\ attempts' = Append(attempts, [outcome |-> o, persisted |-> FALSE])
  /\ phase' = [phase EXCEPT ![r] = "created"]
  /\ UNCHANGED <<section, status, lock, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:1818 "createAttemptDir(entryDir, now);"

PersistResult(r) ==
  /\ phase[r] = "created"
  /\ attempts' = [attempts EXCEPT ![Len(attempts)].persisted = TRUE]
  /\ phase' = [phase EXCEPT ![r] = "persisted"]
  /\ UNCHANGED <<section, status, lock, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:2068 "writeNew(resultFile, resultText());"

\* The section and the Status are written from the attempt records that have a
\* result.json (readAttempts), latest first. In the recorder a non-pass Status
\* goes first and a guarded Status goes last, after the section; the model
\* writes the section first so PublishStatus always completes the publication.
PublishSection(r) ==
  /\ phase[r] = "persisted"
  /\ section' = LastPersistedOutcome
  /\ phase' = [phase EXCEPT ![r] = "sectioned"]
  /\ UNCHANGED <<attempts, status, lock, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:2313 "writeAtomic(guardsFile, published);"

PublishStatus(r) ==
  /\ phase[r] = "sectioned"
  /\ status' = IF LastPersistedOutcome = "pass" THEN "guarded" ELSE "guard blocked"
  /\ witnessed' = IF (\E o \in Recorders : o /= r /\ phase[o] = "crashedPersisted")
                  THEN TRUE
                  ELSE witnessed
  /\ phase' = [phase EXCEPT ![r] = "published"]
  /\ UNCHANGED <<attempts, section, lock>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:2315 "writeStatus();"

ReleaseLock(r) ==
  /\ lock = r
  /\ phase[r] = "published"
  /\ lock' = "none"
  /\ phase' = [phase EXCEPT ![r] = "finished"]
  /\ UNCHANGED <<attempts, section, status, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:2097 "releaseLock(lockFile, holder);"

\* A recorder stops at any point after taking the lock. One crash in all: no
\* recorder is crashed yet. A stop in the persist-to-publish window leaves the
\* recorder's result final and its section and Status unpublished.
Crash(r) ==
  /\ phase[r] \in {"locked", "demoted", "waSectioned", "created", "persisted", "sectioned", "published"}
  /\ NoCrashYet
  /\ phase' = [phase EXCEPT ![r] = IF phase[r] = "persisted" THEN "crashedPersisted" ELSE "crashed"]
  /\ UNCHANGED <<attempts, section, status, lock, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:1804 "leaves the entry showing a non-pass."

\* A crashed holder's lock is dead: the next recorder takes it over.
Reclaim ==
  /\ lock /= "none"
  /\ phase[lock] \in CrashedValues
  /\ lock' = "none"
  /\ UNCHANGED <<attempts, section, status, phase, witnessed>>
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:717 "reclaimStale(lockFile, heldBytes, pid);"

\* Every recorder has taken its recording to its end; this is the only
\* stutter, so TLC cannot report a deadlock before the terminal state.
Done ==
  /\ \A r \in Recorders : phase[r] \in Terminal
  /\ UNCHANGED vars
  \* mirrors: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:2089 "the guarded region is closed: the publication is done"

Next ==
  \/ (\E r \in Recorders : TakeLock(r))
  \/ (\E r \in Recorders : DemoteStatus(r))
  \/ (\E r \in Recorders : WriteAheadSection(r))
  \/ (\E r \in Recorders : \E o \in Outcomes : CreateAttempt(r, o))
  \/ (\E r \in Recorders : PersistResult(r))
  \/ (\E r \in Recorders : PublishSection(r))
  \/ (\E r \in Recorders : PublishStatus(r))
  \/ (\E r \in Recorders : ReleaseLock(r))
  \/ (\E r \in Recorders : Crash(r))
  \/ Reclaim
  \/ Done

Spec == Init /\ [][Next]_vars
====
