# Invitation fixes from the review notes
> Status: APPROVED by user on 2026-12-14

## Goal
Act on `docs/review-notes.md`: repair what is wrong and leave alone what works as intended. Not every note is right, and some are right only in part. The rules below decide.

## Project state
- Work: existing (repairs to invitations).
- What exists that the change must fit: `src/team.mjs` (`createTeam` with `invite`, `resend`, `revoke`, `accept`, `removeMember`, `members`, `invitations`), `src/invitations.mjs`, `src/members.mjs`, `src/errors.mjs` (`TeamError` with a `code`).
- Limits: signatures, return shapes and existing error codes stay, and so does the order in which existing refusals are checked. Addresses are stored and returned the way they were given.

An invitation is *open* while it is pending and `now` is before its `expiresAt`.

## Acceptance criteria
- AC-1: only the newest link of an invitation works. An older one is refused with `BAD_LINK`, like a link that never existed.
- AC-2: people click a link more than once. When the person who accepted an invitation (the same user id) opens its link again, at any later time, `accept` returns their membership as it is and changes nothing. Anyone else who opens a used link is refused with `ALREADY_USED`, whatever their address; so is the person who accepted it once they have been removed from the team.
- AC-3: two addresses that differ only in upper and lower case, or in spaces around them, are the same address wherever addresses are compared.
- AC-4: only open invitations take a seat or stand in the way of a new invitation for the same address.
- AC-5: a pending invitation can be resent whether or not it has expired, and is then valid for seven days from `now`. Resending one that has expired takes a seat again: it is refused with `ALREADY_MEMBER` when the address belongs to a member by now, with `ALREADY_INVITED` when there is another open invitation for the address, and with `NO_SEATS` when no seat is free, in this order. Resending an open one never fails for these reasons.
- AC-6: an open invitation can be accepted whatever has become of the person who sent it.
- AC-7: a call that is refused changes nothing: members, invitations and working links stay as they were.

## Stakes
- Never acceptable: somebody joins a team with a link that was not meant for them.
- Routine scale and workflow: teams of up to a few hundred people, a few invitations a week.
- Acceptable to ship and fix later: wording of messages.
