# A run nobody watches can always say what blocks it: every AI step of a conversation that began unattended gets the fixed `report_problem` tool, and its reports are kept with the run

Scheduled, triggered, sub-agent, MCP and internal runs had no channel for a
broken setup (#1701): a missing file or a failing sign-in ended in a guess or a
silent "success". `report_problem` (`src/backend/execution/flow/handlers/reportProblemTool.ts`)
is offered by the conversation's first origin, which never changes, so the
tool list never flips; meetings, Persona steps and extension runs keep their
own channels. It has one fixed definition and one fixed reply, masks values
that look like keys, counts repeats, and keeps a bounded list per run that
starts empty every run. A sub-agent's reports reach its parent's result and run.
A saved top-level run files them as one ticket per conversation, rewritten on
repeats; run history keeps them for every scheduled run; a ticket that cannot
be filed never fails the run. Nothing an unattended run says is dropped: a
`question` nobody can answer is kept as a report, and a step that does not
hand off even after its reminder marks the run `stalled` instead of passing
as a success.

Enforced by:
- `__tests__/flow/reportProblemTool.test.ts`
- `__tests__/flow/problemReportTickets.test.ts`
- `__tests__/scheduler/approvalPolicy.test.ts`
- `__tests__/flow/runQuestionTool.test.ts`
- `__tests__/flow/injectedControlMessages.test.ts`
