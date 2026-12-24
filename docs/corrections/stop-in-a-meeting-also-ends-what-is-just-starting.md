# Stop in a meeting also ends what is just starting, and never what comes after it

Stop paused the teams that were saved at that moment, so a team that was still being
set up went to work for a stopped meeting. The stopped round, as it ended, stopped the
meeting once more, also when the person had continued it by then. And an outside A2A
agent kept the task that Stop had just cancelled, so that agent could refuse every later turn.
When the disk could not be read while a stopped run was ending, Continue waited for that
ended run again and again, and all of FLUJO froze. A Stop right after Continue was undone
for the teams, because Continue resumed them without looking at the meeting again. And a
meeting continued while its finished run was still cleaning up stayed paused with nothing running.

Something that takes time to start is saved first and then looks at the meeting again.
A run that ends takes over the result of its own Stop instead of stopping again, and it is
forgotten however its clean-up went, so Continue waits for it once at most. A task
of another agent is forgotten before the turn that answers it, and only that turn's
success says whether a task still waits. Continue resumes a team only while its meeting is
not stopped, and changes a meeting only once its finished run is over. A team that Stop
could not pause is paused by the next sweep, except one started or resumed after that Stop.

Enforced by:
- `__tests__/meetings/meetingTeams.test.ts`
- `__tests__/meetings/a2aParticipants.test.ts`
- `pauseTeamOfStoppedMeeting`, `unpauseTeamOfContinuedMeeting` and `wasMissedByStop` in `src/backend/services/ultrateam/meetingSink.ts`
- `resume`, `start` and `endCancelledRun` in `src/backend/execution/meeting/MeetingEngine.ts`
