# Property

An earlier test flag is never cleared unless a later review itself answered OK.

Bounds: one flag, up to two later reviews, of one lane or of two; each review answers OK, PROBLEM or not at all, and may also quote an OK line in a code span, a fence, an image description, a link text or a title; the lanes land in one wave or in two.
Assumptions: only the review of a lane's last iteration counts; a quoted line is the only OK line that is not the reviewer's own.
Not modeled: a quoted OK line in the running text, in bold or italics, between quotation marks or between inline HTML tags, which still counts and which the spec build-close-fixes-ki-2 accepts by name; the operator's accept_test_flags; a lane that landed only through a conflict lane (KI-5); a stray backtick (KI-4); an OK line behind the ATTEST line; a flag that the task's own review answered.
Rules: NoClearWithoutOwnOk
