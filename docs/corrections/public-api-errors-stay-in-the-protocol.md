# Public API errors stay in the protocol

A compatibility client cannot use an HTML error page. Every unknown address under `/v1`, including `/v1` itself, returns a short JSON error. A known OpenAI or Anthropic compatibility address also returns the matching protocol error for a method it does not accept.

Enforced by:
- `__tests__/api/v1Errors.test.ts`
- `src/app/v1/[[...path]]/route.ts`
- `src/app/v1/_errors.ts`
