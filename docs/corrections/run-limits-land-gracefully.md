# A run limit never ends tool work with an error: the run-level limit counts only passes without tool work, grows with the flow, and lands like the step limit with a closing summary and status `capped`

A hidden cap of 150 loop passes counted every tool round (#1701). Long tool
work then failed with "Maximum internal iterations" before the 255-round step
budget could land it, and a Claude subscription step that used all its rounds
failed the run. Run limits now live in
`src/backend/execution/flow/runPassGuard.ts`: passes after tool work restart
the count, the limits scale with the number of steps and their round limits,
a new run starts from zero, and reaching a limit asks the current step once
more, without tools, for a summary (`cappedReason: 'runLimit'`, or
`'maxTurns'` when a runtime ran out of its own rounds). Run history shows
which limit a run reached.

Every runtime counts rounds, which are the AI's answers, never single tool
calls. Antigravity counted tool calls: an answer with ten reads used up ten of
255 rounds, and a healthy run failed after 27 answers.

Enforced by:
- `__tests__/flow/runPassGuard.test.ts` (long tool work without a step limit runs until done, a step limit lands there; steps passing the turn back and forth stop at the run limit with a summary)
- `__tests__/flow/gracefulCapLanding.test.ts`
- `__tests__/model/antigravityAcpTurn.test.ts` (300 tool calls in one answer are one round)
- `__tests__/frontend/components/ExecutionCardCappedRun.test.tsx`
