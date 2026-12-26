# A run never waits for the start barrier that its own parent holds, and a run that has to wait there has not taken a run place yet

A Super-Exclusive automation holds the barrier under its run id. The subflows
and helpers it starts have ids of their own, so they waited for the barrier
their parent held, and the parent waited for them: both stood still until
FLUJO was restarted. Waiting runs also kept run places that the holder's
subflows needed; a place is only given out behind the barrier now, so no caller
can take one first. What the holder starts inherits its way in, also when an
AI process that an earlier request left ready starts it: that process calls
back in the context of the request that uses it, not of the one that left it. A
request it sends to FLUJO over the web address of FLUJO (`/mcp-flows`, `/v1`)
carries a random pass that ends with the barrier; a made-up or old one waits like
any stranger. A
Super-Exclusive Persona run takes the barrier when the mailbox starts it, not
before, because the work ahead of it in the mailbox has to finish first; one that
is also an EMERGENCY has ended everybody else's work and hands the barrier over
without a gap. A run
that is saved and set aside until a person decides (a step with an API model, a
Human step) lets others start; when the person decides, it holds them back again
until it ends. If another such run is at work then, the decision waits for it,
and Stop or deleting the chat ends that wait at once. A run that stays at work
while it asks (Claude, Codex and Antigravity steps, a sub-agent, a question of
the AI) keeps holding others back.

Enforced by:
- `__tests__/flow/cancellationCoordinator.test.ts`
- `__tests__/model/claudeWarmProcess.test.ts` (a sub-agent started by a kept Claude process)
- `__tests__/chat/runFlow.test.ts` (a subflow of the holder and an unrelated run)
- `__tests__/scheduler/personaScheduler.test.ts` (the work ahead in the mailbox)
- `__tests__/scheduler/approvalsRoute.test.ts` (after an approval)
- `__tests__/flow/humanStep.test.ts`, `__tests__/flow/humanStepWaits.test.ts` (an answer given meanwhile)
- `__tests__/scheduler/worksAlone.test.ts` (own web address, places, EMERGENCY with memory, what the person sees)
- `withWorkspaceRunAdmission` in `src/backend/execution/flow/runTurn.ts`
