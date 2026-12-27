# An AI FLUJO offers to load fits the computer and holds 200,000 tokens

The first message of a chat with tools already fills a small AI. FLUJO offers
only AIs from Ollama's own library that hold at least 200,000 tokens in the
memory this computer has. When none fits it says so and shows another way. It
never offers a smaller one, and never loads one with less room than it says.

200,000 is the least, not the size. `withWholeContext` gives an AI as many
tokens as it can hold and the memory of the computer has room for.

Enforced by:
- `__tests__/ollama/capability.test.ts`
- `__tests__/ollama/suggestRoute.test.ts`
- `__tests__/ollama/wholeContext.test.ts`
