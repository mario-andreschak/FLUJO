# A call to an A2A agent ends with an answer or a reason, never with nothing

The first client took any reply as an answer: a task that was still working, had
failed or came back empty reached the meeting as an empty answer that looked like
success. `invokeA2AEndpoint` now asks again until the task is finished, returns
only a non-empty answer or question, and otherwise fails with a sentence the person
can act on. Stopping or running out of time asks the other side to cancel once its
task id is known, and an answer larger than 4 MB is not read to its end.

Streaming follows A2A 0.3: submitted and working Task events identify ongoing
work, non-final status text is progress rather than the answer, and final text
already delivered as artifacts is not repeated. Artifact pieces themselves pass
through unchanged, including repeated words, digits and punctuation. The one
exception is a piece that says `append: false` and repeats all text of its artifact
so far: only what is new in it is added. Only a whole final answer is compared with
the text already delivered, ignoring whitespace. When an agent asks something back,
its draft and its question both arrive. When a completed stream ends without text, the client reads that task
once for a final artifact. Conversation-history fallback accepts an agent answer
only after the latest user message, never an older question. A terminal event stops
the reader immediately, even if the peer leaves the stream open. Failure text stays
the reason for the error and is never appended to partial answer text. The A2A
transport has no hidden five-minute inactivity cutoff; the caller's bounded timeout
remains authoritative.

The bearer token goes only to the origin the agent's card came from: a card that
names another origin, and a redirect, are refused before the token is sent there.

Enforced by:
- `__tests__/a2a/a2aClient.test.ts`
- `invokeA2AEndpoint` in `src/backend/services/a2a/client.ts`
