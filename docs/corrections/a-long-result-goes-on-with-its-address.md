# A result too long for an AI goes to it as a part with the address of the whole

A helper's or workflow's answer was cut at 12,000 characters without a word, so
the chat worked with half an answer. Use `resultForChat`: it follows the tool
result size limit, stores the whole text and names its address.

Enforced by:
- `__tests__/flow/subflowCommunication.test.ts`
- `resultForChat` in `src/backend/execution/flow/stepToolResults.ts`

Prose: other places that hand a text to an AI need the same care.
