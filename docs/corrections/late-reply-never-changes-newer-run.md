# A chat reply about an earlier run never changes the view of the newer run: every call that starts or resumes a run takes a `RunRequest`, and `handleApiResponse` applies only the newest one

The same race came back three times. A late tool-approval reply brought an
answered card back (#1284). The final reply of a run started before the
debugger was armed disarmed it (#577). Then the Reject reply of the last run
landed after the person armed the debugger and sent the next question, and
closed the debugger the new run paused in (#1451). `handleApiResponse` now
takes the request a reply belongs to instead of a conversation id, so a caller
cannot apply a reply without saying which request it answers.

Enforced by:
- `__tests__/frontend/components/ChatDebuggerLateReply.test.tsx`
- `RunRequests` in `src/frontend/components/Chat/runRequests.ts`
