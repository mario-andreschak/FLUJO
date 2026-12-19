# A refusal by the model provider reaches the chat with the provider's own sentence, code and status, and never counts as a failed tool

FLUJO answered every Antigravity 400 with a fixed guess about tool names. The
word "tool" in that guess made the recovery record a tool failure, which hid the
error box and its Retry button. `googleAnswer` passes on Google's sentence
without e-mail addresses, web addresses, projects or long ids, and an error with
a provider status is never classified by its words.

Enforced by:
- `__tests__/model/antigravityAcpErrors.test.ts`
- `__tests__/flow/recoveryCheckpoint.test.ts`
- `googleAnswer` in `src/backend/services/model/adapters/antigravityAcpErrors.ts`
