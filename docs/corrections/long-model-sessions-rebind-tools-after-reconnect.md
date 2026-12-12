# Anything that keeps a step's tool map for a whole turn or run (Claude subscription, Codex, their `call_tool` and code mode, Ultracode workflow scripts) checks tool identity through `liveSessionToolIdentities`, so a server reconnect refuses the planned call once and the retry runs, instead of every call being refused until the turn ends

The ModelHandler loop offers fresh tool identities on every request, so a call
refused as stale (#255) gets a fresh one there. A Claude subscription or Codex
session keeps the identities it started with, and so does a workflow run. Before
this rule, one reconnect of FLUJO's own `flujo` server made the Velita lead's
`list_flows` and `discover_capabilities` fail for hours, and the lead started
hidden headless helpers instead. On main the same happened through `call_tool`,
which the first fix had missed. `liveSessionToolIdentities` in
`src/backend/execution/flow/handlers/liveToolIdentities.ts` re-binds a tool only
when the new connection offers it with the same input schema; a changed schema
keeps being refused. A new path that keeps a tool map for longer than one model
request passes it to `invokeStepTool` as `identities`.

Enforced by:
- `__tests__/model/claudeSubscriptionBuiltinTools.test.ts`
- `__tests__/flow/callToolApproval.test.ts`
