// Codes in use: FORBIDDEN, BAD_ROLE, BAD_EMAIL, ALREADY_MEMBER, ALREADY_INVITED, NO_SEATS, NO_INVITATION, NO_MEMBER,
// NOT_PENDING, BAD_LINK, REVOKED, EXPIRED, WRONG_EMAIL, ALREADY_USED.
export class TeamError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TeamError";
    this.code = code;
  }
}
