# Deleting a Connected App succeeds without a replacement plan and lets leased calls finish

The delete service saves the app and its reference snapshots in the workspace trash, retires it for new calls, and removes it from the app list. Calls that already leased it finish. Agent steps continue without it where they can; automations and Personas keep an explicit need for replacement when required. Package uninstall uses the same entry point and links the app's trash entry to its package.

The raw config removal remains in `src/backend/services/mcp/serverConfigUpdate.ts`. Only the MCP service imports that module, and `mcpService.deleteServerConfig` delegates to the checked deletion entry point.

Enforced by:
- `deleteMcpServerAndMoveUses` in `src/backend/services/mcp/serverDeletion.ts`
- `retireServerWhenIdle` in `src/backend/services/mcp/mcpLeasePool.ts`
- `__tests__/architecture/flowDeleteSingleEntry.test.ts`
- `__tests__/mcp/mcpServerDeleteInUse.test.ts`, `__tests__/mcp/idleToolServerSweep.test.ts`, `__tests__/packages/uninstallPackage.test.ts`
