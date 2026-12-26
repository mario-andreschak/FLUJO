# An app that cannot answer the question of the newer protocol is asked in the older way, whatever it answered

Older web apps answer `server/discover` with HTTP 500, with nothing, with a page or by
closing the connection. The SDK gives up on most of these. FLUJO tries the classic
handshake once, shows its message when that fails too, and remembers what worked.

Enforced by:
- `noteConnectFailure` in `src/backend/services/mcp/versionNegotiation.ts`
- `__tests__/mcp/protocolNegotiationWebApps.test.ts`
