# A second opinion goes on after a restart, whoever was asked

Only outside agents went on after a restart, because the check asked whether they still
worked elsewhere. Every other guest ended with "ask again", also in the one-press way most
people use, and one that waited for a busy agent with memory waited forever. FLUJO now asks
everybody who has not answered yet again, on top of what their conversation has. Only a guest
that may do something twice waits for the person: `canGoOnByItself` decides that from the tool
calls that are saved. One that had asked the person something waits for that answer and goes on
with it: its open call never ran. What FLUJO was told to start is marked in the meeting until it runs, so
the minute check finds it.

Enforced by:
- `__tests__/meetings/secondOpinionRestart.test.ts`
- `__tests__/meetings/a2aParticipants.test.ts`
- `__tests__/flow/waitingForPerson.test.ts`
- `canGoOnByItself` in `src/backend/execution/meeting/MeetingEngine.ts`
