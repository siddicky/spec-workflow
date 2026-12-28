# team-invites

Members of a team, and the invitations that bring new ones in.

- `src/team.mjs` is what the web application calls: `invite`, `resend`, `revoke`, `accept`, `removeMember`, `members`, `invitations`.
- `src/members.mjs` keeps the members, `src/invitations.mjs` the invitations and their links.
- `src/mail.mjs` writes the invitation mail.
- `src/errors.mjs` has the error type callers match on (`err.code`).
- `docs/review-notes.md` has the notes from the last code review.

An invitation is `pending` until it is `accepted` or `revoked`. It is valid for seven days. The link in the mail carries a token; `newToken()` is given by the host and never returns the same token twice. The owner and the admins of a team manage its invitations. A team has a number of paid seats.

Times are millisecond timestamps passed in as `now`; nothing here reads the clock. Everything returned to a caller is a copy.

Run the tests with `npm test`. No dependencies.
