# A wait for the calling app's tool result heals itself

A model turn or flow run that waits for an app to run one of its tools must never
block a slot, a conversation or memory until a restart. The wait ends after the live
approval wait, when more turns wait than the machine has GiB of memory (the oldest
goes first), when another run needs the run slot a waiting flow run holds, on Stop
and when FLUJO shuts down. The app's late result is then answered from the
conversation it sends, as a new turn, so letting a wait go loses nothing
(`docs/features/caller-tools.md`).

Enforced by:
- `__tests__/model/clientToolTurns.test.ts`
- `__tests__/flow/callerToolsInRuns.test.ts`
- `parkedTurnCap` in `src/backend/services/model/clientTools/clientToolTurns.ts`
- `onRunSlotsFull` in `src/backend/execution/flow/runAdmission.ts`
