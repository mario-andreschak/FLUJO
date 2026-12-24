# Chat history

Routes: `/`, `/v1/chat/conversations/{conversationId}`, `/v1/chat/conversations/{conversationId}/messages`, `/v1/chat/conversations/{conversationId}/truncate`, `/v1/chat/conversations/{conversationId}/fork`

A chat of any length opens at its newest messages. Older ones are read a page at a time.

## Sub-features

- `chat-history-last-page`: `GET /v1/chat/conversations/{conversationId}?messageLimit=<count>` returns the newest messages, and in `transcriptWindow` how many there are.
- `chat-history-before`: `GET /v1/chat/conversations/{conversationId}/messages?before=<message id>&limit=<count>` returns the messages before one.
- `chat-history-after`: the same with `after` returns the messages after one.
- `chat-history-around`: the same with `around` returns a page with the message in it.
- `chat-history-live-answer`: while a model is writing, both answers include `openMessage`, the text so far.
- `chat-history-truncate`: `POST .../truncate` with `messageId` takes that message and everything after it out of the chat.
- `chat-history-fork`: `POST .../fork` with `messageId`, `half` (`head` or `tail`) and `title` copies one side into a new chat.

## Gotchas

- Use only one of `before`, `after` and `around`.
- `GET /v1/chat/conversations/{conversationId}` without `messageLimit` still returns every message.
- Truncating waits until a run in the chat has ended.
