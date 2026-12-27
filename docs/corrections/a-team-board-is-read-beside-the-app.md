# A team's board is read beside the thread that answers everybody, and one look opens it once

The board of an AI team is a file. A look at a team opened it for the tasks, for the
workers, for the status and again for every member, all in the thread that answers
everybody. On the network disk of a rented machine all of FLUJO stood still for up to
eight seconds, and linked computers gave up asking (#1972).

`BesideTeam` of `flujo-factory/team` works in a thread of its own. `overview()` reads
everything a page or a machine description needs at once, however many messages there
are, and an unchanged board is not read again. `events({ last })` gives the newest
events; reading from the beginning until a time limit runs out showed the oldest ones.
What `BesideTeam` does not offer yet is added to flujo-factory. Opening the board in FLUJO
itself, with `FactoryWorkflow` or SQLite, holds up everybody again.

Enforced by:
- `@typescript-eslint/no-restricted-imports` for `FactoryTeam`, `FactoryWorkflow` and `node:sqlite` in `eslint.config.mjs`
- `__tests__/ultrateam/teamLooksRealBoard.test.ts`
- `__tests__/ultrateam/testRunOnBusyBoard.test.ts`
