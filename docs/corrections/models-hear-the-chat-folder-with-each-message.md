# Every AI hears the chat's folder from FLUJO, in one way, and never works in the folder its CLI runs in

Codex, Claude Code and Antigravity run in a folder of FLUJO's own and tell their
model so. A GPT model then searched that folder instead of the person's project.
The folder of the chat is saved on the user message as `workingFolder` and sent
after its text, like the time (changing-values-go-in-new-messages.md). An adapter
adds no folder text of its own: it switches off the CLI's folder line where that
is possible, else it sends `RUNTIME_FOLDER_NOTE` with the instructions. A model
that works on another computer (`worksOnAnotherComputer`) gets no such line: the
folder does not exist there.

Enforced by:
- `__tests__/flow/clockedHistoryAppendOnly.test.ts`
- `__tests__/model/codexStandIn.test.ts`
- `__tests__/model/claudeCodeStandIn.test.ts`
- `__tests__/model/nativeCompactionCarry.test.ts`
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/model/a2aAdapter.test.ts`
- `tellWorkingFolder` in `src/backend/execution/flow/workingFolder.ts`
