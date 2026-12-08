# A Gemini API key reaches agy as `GEMINI_API_KEY` in its own profile's process, not inside `authenticate`: a key in `authenticate` makes agy start every conversation worker before it knows the conversation, and the worker leaves FLUJO's tools out

With the key in `authenticate _meta`, agy 1.5.22 replays `authenticate` to each
new worker, the worker starts its backend early, and the session's MCP server
is "not added to its configuration": the model gets no FLUJO tools (newer
releases only offer them through the lazy `call_mcp_tool`). The key goes only
to the agy of its own key profile; the account profile never gets one.

Enforced by:
- `__tests__/model/antigravityAcpConnection.test.ts`
- `__tests__/model/antigravityAcpProfile.test.ts`
- `__tests__/model/antigravityCliIntegration.test.ts`
