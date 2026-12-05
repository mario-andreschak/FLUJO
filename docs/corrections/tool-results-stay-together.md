# Tool results stay right after their tool calls, and a provider refusal keeps its own status

When Codex looked at several images at once, the Responses translation put an
image message after each tool result. Claude then saw only the first result next
to the calls, refused the request, and FLUJO reported the refusal as a server
error. Codex retried the same broken request forever as "high demand" (#1514).

Enforced by:
- `__tests__/responses/requestToChat.test.ts`
- `__tests__/model/generateChatCompletion.test.ts`
- `__tests__/model/adapterTranslate.test.ts`
- `flushToolImages` in `src/shared/openaiResponses/requestToChat.ts`
- `providerHttpError` in `src/backend/services/model/index.ts`
