# Routes read a JSON body only through `readJsonBody`, so a broken body answers 400, not 500

Routes that called `request.json()` inside a catch-all answered an empty or
broken body with 500 (`PUT /api/flow/{id}`, `/api/model/{id}`, tool calls), and
the routes that did catch it each wrote their own message (#1556). Read the body
with `readJsonBody(request)` from `@/utils/http/jsonBody` and return its
`response` when `ok` is false; where a missing or broken body means "no body",
use `readJsonBodyOr(request, fallback)`. Never put `readJsonBody` in a try whose
catch lets the body through: its 400 comes first, so cancelling a meeting with no
body failed until it used `readJsonBodyOr`.

A body that is JSON but no object (`null`, a list) has no fields either and made
routes fail the same way, so `readJsonBody` answers 400 for it too.

Enforced by:
- `flujo/json-body-through-helper`
- `__tests__/utils/jsonBody.test.ts`
- `__tests__/flow/flowRestApi.test.ts`
- `__tests__/model/modelRestApi.test.ts`
- `__tests__/mcp/mcpRestApi.test.ts`
- `__tests__/meetings/personaMeetingActionRoutes.test.ts`
