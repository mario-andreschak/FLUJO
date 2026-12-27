# A streamed answer is whole only when it says so

When the connection to an AI closed in the middle of an answer, the OpenAI SDK ended the stream quietly and FLUJO took
half an answer for the whole one. Every client of `src/backend/services/model/openaiClient.ts` notices it now: the end is
a finish reason or `[DONE]`, anything else is the error `provider_stream_incomplete`.

Enforced by:
- `__tests__/model/wholeAnswer.test.ts`
- `noticingHalfAnswers` in `src/backend/services/model/wholeAnswer.ts`
