# A meeting never waits for somebody whose AI cannot answer now

One AI that had used up its hours kept a whole meeting waiting until it could
answer again. Now, once the others of a round are done, the round waits as long
again as they needed and then goes on without whoever is not asked again before
that. The talk says it in one line, and they are asked again when their AI may be
asked, or when the person lets the meeting go on. While somebody waits, their place among those who work at once
goes to the next one. New work that several do together takes its turns with
`takeTurns` instead of waiting for all of them.

Enforced by:
- `__tests__/meetings/roundTurns.test.ts`
- `__tests__/meetings/MeetingEngine.test.ts`
- `takeTurns` in `src/backend/execution/meeting/roundTurns.ts`
