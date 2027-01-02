\* bound: f2e12a666387535520df29a34db5256f94356827
---- MODULE EarlierFlag ----
EXTENDS Naturals

CONSTANTS MaxReviews, QuotesIgnored

\* One open test flag of a finished task, and later lanes that change the same file. Each review of such a lane is
\* asked about the flag. asked: reviews assigned so far. lane[l]: "idle", "asked" (its review is out), "reviewed"
\* or "landed". own[l]: the answer that the review of the lane's last iteration gives itself. quote[l]: where that
\* review also quotes an OK line as an example. stored[l]: the answer that the tracker reads from it.
\* wave[l]: the wave that landed the lane, 0 before. waves: the waves merged so far.
\* QuotesIgnored: the places in which a quoted OK line is no answer: "all" (a code span, a fence, an image description, a
\* link text and a title, as readEarlierAnswers does), "span_fence" (as it did before build-close-fixes-ki-2), or "none"
\* (the guard removed).
VARIABLES asked, lane, own, quote, stored, wave, waves
vars == <<asked, lane, own, quote, stored, wave, waves>>

Lanes == 1..2
Answers == {"OK", "PROBLEM", "NONE"}
Places == {"none", "span", "fence", "image", "link", "title"}

Ignored == IF QuotesIgnored = "all" THEN Places
           ELSE IF QuotesIgnored = "span_fence" THEN {"none", "span", "fence"}
           ELSE {"none"}

\* The answer that readEarlierAnswers gives for a review: a PROBLEM counts in any place, an OK line counts when it
\* stands in no place that is ignored.
Read(o, q) == IF o = "PROBLEM" THEN "PROBLEM"
              ELSE IF o = "OK" \/ q \notin Ignored THEN "OK"
              ELSE "NONE"
\* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:2023 "if (child.type === EARLIER_OK_START && openLinks === 0) oks.add("
\* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:2035 ".filter(({ line, at }) => !EARLIER_OK_RE.test(line) || (at < verdictAt && inText.has(at)))"
\* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:2041 "if (problem) return { ...flag, answer: "PROBLEM", words: problem[1] || null };"

\* clearedByLaterReview: of the landed lanes whose review has an answer, all of the newest wave say OK.
Counted == {l \in Lanes : lane[l] = "landed" /\ stored[l] # "NONE"}
Newest(l) == \A k \in Counted : wave[k] <= wave[l]
Cleared == Counted # {} /\ \A l \in Counted : Newest(l) => stored[l] = "OK"
\* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:3878 "return landed.length > 0 && landed.every(({ answer, wave }) => wave !== newest || answer === "OK");"

Init == /\ asked = 0
        /\ lane = [l \in Lanes |-> "idle"]
        /\ own = [l \in Lanes |-> "NONE"]
        /\ quote = [l \in Lanes |-> "none"]
        /\ stored = [l \in Lanes |-> "NONE"]
        /\ wave = [l \in Lanes |-> 0]
        /\ waves = 0

\* assign_lane_attest asks about the flag only while it is open.
Ask(l) == /\ lane[l] = "idle"
          /\ asked < MaxReviews
          /\ ~Cleared
          /\ asked' = asked + 1
          /\ lane' = [lane EXCEPT ![l] = "asked"]
          /\ UNCHANGED <<own, quote, stored, wave, waves>>
          \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9671 ".flatMap((t) => openTestFlags(s, t))"

\* record_lane_attest stores the answer that it reads from the review.
Review(l, o, q) == /\ lane[l] = "asked"
                   /\ lane' = [lane EXCEPT ![l] = "reviewed"]
                   /\ own' = [own EXCEPT ![l] = o]
                   /\ quote' = [quote EXCEPT ![l] = q]
                   /\ stored' = [stored EXCEPT ![l] = Read(o, q)]
                   /\ UNCHANGED <<asked, wave, waves>>
                   \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10199 "...(earlierFlags.length ? { earlier_flags: earlierFlags } : {}),"

\* The lane gets another iteration: the review of the earlier one no longer counts.
Iterate(l) == /\ lane[l] = "reviewed"
              /\ asked < MaxReviews
              /\ lane' = [lane EXCEPT ![l] = "idle"]
              /\ own' = [own EXCEPT ![l] = "NONE"]
              /\ quote' = [quote EXCEPT ![l] = "none"]
              /\ stored' = [stored EXCEPT ![l] = "NONE"]
              /\ UNCHANGED <<asked, wave, waves>>
              \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:3868 "return coversLatest ? review : null;"

\* A wave merge lands one or more reviewed lanes.
Land(S) == /\ S # {}
           /\ \A l \in S : lane[l] = "reviewed"
           /\ waves' = waves + 1
           /\ lane' = [l \in Lanes |-> IF l \in S THEN "landed" ELSE lane[l]]
           /\ wave' = [l \in Lanes |-> IF l \in S THEN waves + 1 ELSE wave[l]]
           /\ UNCHANGED <<asked, own, quote, stored>>
           \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:3875 "return counts ? [{ answer: said.answer, wave: landingWave(s, lane) }] : [];"

\* Nothing is under way and no review can be asked any more. The stutter is gated on this terminal state.
Done == /\ \A l \in Lanes : lane[l] \in {"idle", "landed"}
        /\ asked = MaxReviews \/ Cleared
        /\ UNCHANGED vars

Next == \/ \E l \in Lanes : Ask(l)
        \/ \E l \in Lanes, o \in Answers, q \in Places : Review(l, o, q)
        \/ \E l \in Lanes : Iterate(l)
        \/ \E S \in SUBSET Lanes : Land(S)
        \/ Done

Spec == Init /\ [][Next]_vars
====
