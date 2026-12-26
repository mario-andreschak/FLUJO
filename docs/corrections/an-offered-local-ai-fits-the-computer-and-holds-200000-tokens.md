# An AI FLUJO offers to load fits the computer and holds 200,000 tokens

The first message of a chat with tools already fills a small AI. FLUJO offers
only AIs from Ollama's own library that hold at least 200,000 tokens in the
memory this computer has. When none fits it says so and shows another way. It
never offers a smaller one, and never loads one with less room than it says.

Enforced by:
- `__tests__/ollama/capability.test.ts`
- `__tests__/ollama/suggestRoute.test.ts`
