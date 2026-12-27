# Reading, changing and saving one file is one turn

Two people saved a shared value at the same moment. Both saves read all values,
changed their own copy and wrote all of them, so one was lost while both read
"Saved". The settings page did the same with a whole copy of the settings.

`inItemTurn` reads, changes and saves while everybody else who saves the same
file waits, also in another FLUJO with the same folder. A disk without room for
the mark of such a turn, or another FLUJO that never gives its turn back, keeps
nobody from saving. A page sends only what the person changed. When a shared value
looks different by now than the person saw it, they are asked, because an older
value cannot be brought back. A setting is a choice everybody sees, so there
the last one counts.

Enforced by:
- `__tests__/settings/savesAtOnce.test.ts`
- `__tests__/frontend/components/GlobalEnvSettings.test.tsx`
- `inItemTurn` in `src/utils/storage/backend.ts`
