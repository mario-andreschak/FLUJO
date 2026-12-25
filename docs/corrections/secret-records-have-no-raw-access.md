# Records that hold secrets are read and saved only by their own routes, which mask the secrets

`/api/storage` handed out models, tool servers, global variables and the
encryption record as they are on disk, and could overwrite them (#1970). It now serves
only the few records in `PAGE_KEYS` that the page itself keeps; a new `StorageKey` is
closed until somebody adds it there. Every answer that carries a tool server's settings goes
through `redactServerConfig`, also the answer to a save: it masks secret headers and
the OAuth client secret and leaves out the saved sign-in. Secret environment values
of local apps are sent as they are stored, encrypted.

Enforced by:
- `__tests__/security/storageReservedKeys.test.ts`
- `__tests__/mcp/mcpRestApi.test.ts`
