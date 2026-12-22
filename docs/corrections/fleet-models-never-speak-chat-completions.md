# Fleet models never speak Chat Completions

With the desktop app, models from Fly machines were still added and called as
Chat Completions, the legacy protocol, and their cards warned that tool calls
were unsupported (#1954). Mario, twice: "do not use chatcompletions endpoints.
responses or messages". A Fleet model now talks to its machine over
`/v1/responses` only: its relay is `/api/fleet/machines/[machineId]/v1/responses`,
there is no Chat Completions relay, and `/v1/chat/completions` never runs a
model as this machine's agent for a linked machine. Code about Fleet models
that names Chat Completions fails the check; code that uses it for something
else (`fleet_ask`) is listed there with its reason.

Enforced by:
- `__tests__/fleet/fleetNoChatCompletions.test.ts`
- `__tests__/fleet/fleetRelayAdmission.test.ts`
