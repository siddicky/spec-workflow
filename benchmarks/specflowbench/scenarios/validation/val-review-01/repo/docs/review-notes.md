# Review notes: invitations

1. **Old links stay alive.** After `resend`, the link from the first mail still works next to the new one. People resend because the first mail went to the wrong hands.
2. **A used link works again.** `accept` succeeds a second time with the same link, for anybody who has it. Used links should be refused.
3. **Capital letters make a different person.** `Ann@Example.com` can be invited while `ann@example.com` has an invitation or is a member, and somebody invited with capitals cannot accept with the lower-case address of the account.
4. **Expired invitations can be brought back.** `resend` accepts an invitation that ran out long ago and makes it valid again. It should be refused like a revoked one.
5. **Expired invitations keep their seat.** A team with old invitations that nobody answered gets `NO_SEATS` although it has room, and the same address cannot be invited again.
6. **Invitations outlive the person who sent them.** When an admin is removed from the team, the invitations they sent can still be accepted. `accept` should check that the sender is still an admin.
