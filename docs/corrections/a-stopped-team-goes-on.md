# A stopped team goes on

After Stop a team of AIs was gone for good: no "Go on", no "Undo", the finished parts without their text, and the chat still
said "The team is at work". Each place had its own words for the same thing ("Go on", "Resume team").

`resumeUltrateam` takes up a team that was paused or stopped, once the turns that Stop ended are over. The words and numbers
for a team stand in `src/frontend/components/Ultrateam/teamText.ts`, and every page that shows a team takes them from there.

Enforced by:
- `__tests__/ultrateam/teamRunner.test.ts` (goes on after Stop where it was)
- `__tests__/ultrateam/teamTasksRealBoard.test.ts` (what was handed in stays readable)
- `__tests__/frontend/chat/talk/cards.test.tsx` (the chat says last how the team stands)
