# A chat that goes on after a restart has the apps it began with, also one that was deleted meanwhile

Deleting an app only moves it to the trash, so work that still needs it takes it
from there. The agent goes on without an app that is gone for good, see
[An agent goes on without an app](an-agent-goes-on-without-an-app.md).

Enforced by:
- `__tests__/flow/waitingForPerson.test.ts`
- `__tests__/mcp/processMcpNodes.test.ts`
