# An older team refresh never undoes a newer action

Team reads carry a monotonic generation. Starting an action invalidates reads
already in flight, and a successful action invalidates reads started while it
was in flight. Only the newest generation may replace the team shown on the
page.

Enforced by:
- `__tests__/frontend/components/UltrateamTeamView.test.tsx`
- `useTeam` in `src/frontend/components/Ultrateam/useTeam.ts`
