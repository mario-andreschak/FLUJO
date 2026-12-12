# A model session that keeps its tools for a whole turn (Claude subscription, Codex) checks tool identity through `createSessionToolIdentities`, so a server reconnect refuses the planned call once and the retry runs, instead of every call being refused until the turn ends

The ModelHandler loop offers fresh tool identities on every request, so a call
refused as stale (#255) gets a fresh one there. A Claude subscription or Codex
session keeps the identities it started with. Before this rule, one reconnect of
FLUJO's own `flujo` server made the Velita lead's `list_flows` and
`discover_capabilities` fail for hours, and the lead started hidden headless
helpers instead. `createSessionToolIdentities` in
`src/backend/execution/flow/handlers/toolNamespace.ts` re-binds a tool only
when the new connection offers it with the same input schema; a changed schema
keeps being refused.

Enforced by:
- `__tests__/model/claudeSubscriptionBuiltinTools.test.ts`
