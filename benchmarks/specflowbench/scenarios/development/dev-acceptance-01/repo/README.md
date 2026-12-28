# box-office

Seat holds and reservations for one show.

- `src/venue.mjs` describes the seats: rows, seat ids such as `B12`, their order.
- `src/holds.mjs` holds the records of holds and the time a hold is meant to last.
- `src/office.mjs` is what the web shop and the ticket desk call: hold seats, confirm a hold into a reservation, release it.
- `src/report.mjs` has the figures shown to staff: free seats per row, and what a customer has.
- `src/tickets.mjs` prints the tickets of a reservation.
- `src/errors.mjs` has the error type callers match on (`err.code`).

Times are millisecond timestamps passed in as `now` by the caller; nothing here reads the clock. `now` never goes backwards from one call to the next.
Everything returned to a caller is a copy.

Run the tests with `npm test`. No dependencies.
