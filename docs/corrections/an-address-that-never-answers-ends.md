# An address that takes a question and never answers ends

A test of an AI waited for almost 25 days, also after its window was closed, and
the look for a local AI never came to an end. A test asks through `answerInTime`,
which ends when the person leaves and says so when no answer came. Looking for
Ollama has a limit of its own and is repeated by the page. A chat is different:
there the person waits for the answer and has Stop.

Enforced by:
- `__tests__/model/testThatNeverAnswers.test.ts`
- `__tests__/frontend/models/useModelTest.test.tsx`
- `__tests__/ollama/wholeContext.test.ts`
