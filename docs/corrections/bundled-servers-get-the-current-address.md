# A bundled server is told FLUJO's address at every launch; the address is never saved on its record

FLUJO used to save `FLUJO_BASE_URL` on the record of each built-in server when it
first made that record. Started later on another port, it handed the `flujo`
server the old address, and every chat that used it failed within seconds with
"Failed to list tools for MCP server 'flujo': fetch failed".
`bundledServerAddress` now decides at launch: an address on this computer is
FLUJO's own from an earlier start and gives way to the current one; any other
address was chosen by a person and is kept. The start-up repair removes the old
copies. `FLUJO_PARENT_DATA_DIR`, `FLUJO_DATA_DIR` and `FLUJO_WORKSPACE` are still
saved, but every launch replaces them. A new value that says where FLUJO runs
belongs at launch too.

Enforced by:
- `__tests__/mcp/bundledServerAddress.test.ts`
- `__tests__/mcp/internalServerMigration.test.ts`
- `bundledServerAddress` in `src/backend/services/mcp/bundledServerAddress.ts`
