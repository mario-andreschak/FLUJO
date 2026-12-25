# Long work takes short turns, also when a lot of it runs at once

Work that stopped every few milliseconds still held everybody up for 100 ms and
more: twenty of them came right after one another, and hundreds of calls to
apps and machines began in one go. A loop over everything of a kind awaits
`shortTurn()` before each step, and calls in the background start with
`inTurn()`. Both share one clock, so nobody waits longer when more is going on.

Enforced by:
- `__tests__/utils/shortTurn.test.ts`
- `__tests__/mcp/appStatusesOnce.test.ts`
