# Long work takes short turns, also when a lot of it runs at once

Work that stopped every few milliseconds still held everybody up for 100 ms and
more: twenty of them came right after one another, and hundreds of calls to
apps and machines began in one go. A loop over everything of a kind awaits
`shortTurn()` before each step, and calls in the background start with
`inTurn()`. Of all the work that waits, each goes on in a turn of its own, so
nobody waits longer when more is going on. The test counts only the time its own
steps take: on a real clock, a busy computer looks like long work.

Enforced by:
- `__tests__/utils/shortTurn.test.ts`
- `__tests__/mcp/appStatusesOnce.test.ts`
- `__tests__/backend/services/goOnAfterRestartInShortTurns.test.ts`
- `__tests__/fleet/fleetDescribe.test.ts`
