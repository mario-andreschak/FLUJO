# Compatibility API refusals use the wire shape

A refusal can happen before an AI request reaches its route, for example at sign-in, permission, workspace selection or encryption. Those early answers still use the public API's error shape: Anthropic for Messages and OpenAI for Responses.

Enforced by:
- `__tests__/security/ownerAccess.test.ts`
- `__tests__/api/v1Errors.test.ts`
- `compatibilityErrorResponse` in `src/app/v1/_errors.ts`
