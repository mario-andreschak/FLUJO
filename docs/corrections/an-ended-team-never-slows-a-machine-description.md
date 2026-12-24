# An ended team never slows a machine description

When an AI team finishes or stops, save its Fleet summary before its board
closes, but after what the person waits for: the answer in the chat, or the end
of every running turn. Machine descriptions must use that saved summary without
reopening the board. Save it only when the board was really read; a team
without a saved summary is read once by the next description. An ended team has
no working members, also while its last turn still runs.

Enforced by:
- `ultrateamFleetSummary` in `src/backend/services/ultrateam/teamRunner.ts`
- `__tests__/ultrateam/teamRunner.test.ts`
