// The text of an invitation mail. `result` is what invite and resend return.
export function invitationMail({ teamName, baseUrl, result }) {
  const { invitation, token } = result;
  const until = new Date(invitation.expiresAt).toISOString().slice(0, 10);
  return {
    to: invitation.email.trim(),
    subject: `Join ${teamName}`,
    text: [
      `You are invited to join ${teamName} as ${invitation.role === "admin" ? "an admin" : "a member"}.`,
      `${baseUrl}/join/${encodeURIComponent(token)}`,
      `The link works until ${until}.`,
    ].join("\n\n"),
  };
}

// Told to the sender when somebody joins.
export function joinedMail({ teamName, sender, member }) {
  return { to: sender.email.trim(), subject: `${member.email} joined ${teamName}`, text: `${member.email} is now ${member.role === "admin" ? "an admin" : "a member"} of ${teamName}.` };
}
