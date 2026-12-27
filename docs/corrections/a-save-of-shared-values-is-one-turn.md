# Reading, changing and saving one file is one turn

Two people saved a shared value at the same moment. Both saves read all values,
changed their own copy and wrote all of them, so one was lost while both read
"Saved". The settings page did the same with a whole copy of the settings.

`inItemTurn` reads, changes and saves while everybody else who saves the same
file waits, including another FLUJO process sharing the workspace. Its turn is
held by a workspace filesystem lock, not only an in-process queue. A page sends
only what the person changed. When a shared value
looks different by now than the person saw it, they are asked, because an older
value cannot be brought back. A setting is a choice everybody sees, so there
the last one counts.

Enforced by:
- `__tests__/settings/savesAtOnce.test.ts`
- `__tests__/frontend/components/GlobalEnvSettings.test.tsx`
- `inItemTurn` in `src/utils/storage/backend.ts`
