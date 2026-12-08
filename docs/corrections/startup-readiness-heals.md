# A failed startup step never refuses workspace requests until restart: the workspace layout preparation is tried again after a short, growing pause, and the process start-time probe it depends on raises its own time limit after a timeout, inside a per-round budget that grows from two to at most five minutes

Before #1452 the start-time probe had fixed limits (10 s for FLUJO itself,
0.9 s for other processes). On a slow Windows machine all three tries timed
out, the layout preparation failed, and every workspace request answered
"Workspace storage is temporarily unavailable" until FLUJO was restarted.

Enforced by:
- `__tests__/workspace/layoutReadiness.test.ts`
- `__tests__/workspace/migrationRecovery.test.ts`
- `__tests__/workspace/workspaceListRoute.test.ts`
- `__tests__/workspace/workspaceDiscoveryRetry.test.ts`
- `waitForWorkspaceLayoutRetry` in `src/backend/services/workspace/layoutReadiness.ts`

Verified by:
- `__tests__/enduringAgents/runtimeLockOwnIdentity.test.ts` (the probe limits that grow and shrink)
