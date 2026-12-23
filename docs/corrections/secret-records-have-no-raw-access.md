# Records that hold secrets are read and saved only by their own routes, which mask the secrets

`/api/storage` handed out models, tool servers, global variables and the
encryption record as they are on disk, and could overwrite them (#1970). A new
`StorageKey` that holds secrets or belongs to a typed route goes into
`RESERVED_INTERNAL_KEYS`. Every answer that carries a tool server's settings goes
through `redactServerConfig`, also the answer to a save.

Enforced by:
- `__tests__/security/storageReservedKeys.test.ts`
- `__tests__/mcp/mcpRestApi.test.ts`
