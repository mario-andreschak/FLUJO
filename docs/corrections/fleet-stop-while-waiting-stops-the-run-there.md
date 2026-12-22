# Stop while a Fleet run waits for this machine stops the run there

A Fleet run that waits for this machine (for the results of the chat's tools,
or for the person's approval) has no open stream to close: Stop here would end
the turn while the run there kept waiting and then went on (#1954). Stop now
cancels the waiting response (`POST /v1/responses/{id}/cancel` through the
relay), which gives up the waiting calls and stops the run there. Only the
machine that asked may cancel it.

Enforced by:
- `__tests__/model/fleetAdapter.test.ts`
- `__tests__/responses/fleetAgent.test.ts`
- `__tests__/responses/previousResponse.test.ts`
