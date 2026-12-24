# A guest from another machine runs as its saved Fleet model, through the same path as a chat with that model

Meetings first got a second way to call a linked machine (`invokeFleetA2A`), with
its own fallback and its own conversation there. It skipped what a Fleet model had
already learned: the machine's own tools, its refusal in its own words, Stop ending
the run there, and waking a sleeping machine. A pick is now resolved to the saved
Fleet model, made as "Use here" makes it when there is none yet, and runs through
`runFlow` like any other turn. A new place that asks another machine's model does
the same instead of calling the machine itself.

Because a pick can add a model, the routes that take one need the same owner mark
as "Use here", and work a linked machine started here can neither add nor run such
a guest.

A guest's machine was switched off in the middle of its answer, and the chat showed "terminated"
as the end of it. A line that breaks is an answer that was cut off, however it breaks. While the
machine is away the guest is waited for, and it gets the same question again once the machine is
back.

Enforced by:
- `__tests__/meetings/fleetParticipants.test.ts`
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/fleet/fleetModelFor.test.ts`
- `__tests__/meetings/linkedMachineMeetings.test.ts`
- `__tests__/meetings/meetingAccessRoutes.test.ts`
- `resolveParticipantModel` in `src/backend/execution/meeting/participantTargets.ts`
