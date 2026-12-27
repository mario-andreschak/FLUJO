# An AI says where it answers, not only where it is asked

Ollama also offers models that run in its own cloud ("gemma4:cloud", or any
name somebody gave one). They are asked on this computer and answered on the
internet. Ask `connectionOf` where an AI runs and `passedOnTo` who answers
behind an Ollama; an address on this computer alone never means that a chat
stays here or that it costs nothing.

Enforced by:
- `__tests__/ollama/wholeContext.test.ts`
- `__tests__/frontend/models/modelFacts.test.ts`
- `__tests__/frontend/chat/setup/localAis.test.tsx`
