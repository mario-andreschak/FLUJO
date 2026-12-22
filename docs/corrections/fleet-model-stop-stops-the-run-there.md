# Stop on a Fleet model stops the run on the other machine

Pressing Stop in a chat with a Fleet model ended the stream here, but the run
on the other machine went on calling its tools and spending tokens, and the
next message started a second run beside it (review of #1954). The other
machine now stops a Fleet run as soon as the machine that asked stops
listening before the run ended, and its conversation keeps what it did. A run
someone stopped there is reported as stopped, not as an error.

Enforced by:
- `__tests__/chat/fleetAgentStream.test.ts`
- `createStreamingResponse` in `src/app/v1/chat/completions/chatCompletionService.ts`
