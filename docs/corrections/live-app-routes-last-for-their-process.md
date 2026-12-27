# Live App routes last for their process

A running App sidecar must not lose its route because other sidecars register
after it. Runtime registrations last until their connection lease is revoked.
Unused registration capabilities expire on their own, and a disconnected or
replaced App releases its registration through the lease cleanup path.

Enforced by:
- `revokeMcpAppRuntimeBrokerLease` in `src/backend/mcpApps/runtimeBroker.ts`
- `__tests__/mcp/runtimeBroker.test.ts`
