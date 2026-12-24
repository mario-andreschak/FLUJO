# Chat history

Routes: `/`, `/v1/chat/conversations/{conversationId}`, `/v1/chat/conversations/{conversationId}/messages`

Chat history has no message-count limit. Finished messages are stored in bounded files, and opening a chat with `messageLimit` reads only its newest files. A running chat response also includes `openMessage`, the answer text written so far.

## Sub-features

- `chat-history-last-page`: `GET /v1/chat/conversations/{conversationId}?messageLimit=<count>` returns the newest messages and a `transcriptWindow` count without loading older message files.
- `chat-history-before`: `GET /v1/chat/conversations/{conversationId}/messages?before=<message id>&limit=<count>` returns the nearest earlier messages.
- `chat-history-after`: the same route with `after` returns the nearest later messages.
- `chat-history-around`: the same route with `around` returns a page containing the named message.
- `chat-history-live-answer`: while a model is writing, conversation and message-page responses include its current `openMessage`. The field disappears after the finished message is published.

## Gotchas

- Use only one of `before`, `after`, or `around` in one request.
- An old chat without segment ID locators still opens correctly. Its first anchored page may inspect older segment files until the next save writes current descriptors.
- Full conversation reads without `messageLimit` keep the compatibility response and durable-log projection used by outside programs.
