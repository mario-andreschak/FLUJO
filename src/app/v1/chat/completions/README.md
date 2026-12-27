# Chat Completions API Bridge

This directory contains the implementation of an OpenAI-compatible Chat Completions API that bridges external requests to the internal Flow execution system.

## Features

- OpenAI-compatible API endpoint for chat completions
- Support for both GET and POST request methods
- Flow-based execution using the `flow-[FlowName]` model format
- Direct calls to one saved model using the `model-[name]` format (see below)
- Rate limiting to prevent abuse
- Detailed logging for monitoring and debugging
- Error handling with appropriate status codes
- Support for streaming responses using Server-Sent Events (SSE) (Note: Streaming implementation needs review with current step-by-step logic)
- Token usage tracking and reporting
- Stateful conversation handling via `conversationId` in metadata
- Asking a person before tools run, via `requireApproval` and `approvalLevel` in metadata
- Debugger support via `flujodebug` in metadata

## Architecture

The Chat Completions API Bridge consists of several main components:

```
route.ts               - HTTP route handlers and rate limiting
├── requestParser.ts   - Parses and validates incoming requests, including metadata flags
└── chatCompletionService.ts - Core service for processing requests, managing state, and executing flow steps
```

The service interacts with the `FlowExecutor` and backend storage (`db/conversations`) to manage and persist conversation state (`SharedState`).

### Component Responsibilities

1. **route.ts**: Handles HTTP routing, rate limiting, and high-level error handling
2. **requestParser.ts**: Parses and validates request parameters from both GET and POST requests, extracting flags like `flujo`, `conversationId`, `requireApproval`, `approvalLevel`, and `flujodebug` from the `metadata` object in POST requests.
3. **chatCompletionService.ts**: Processes chat completion requests step-by-step using `FlowExecutor`. It handles state loading/saving, internal tool processing, pausing before a tool a person has to allow (docs/architecture/approval-levels.md), pausing for debugging (if `flujodebug=true`), and formatting the final OpenAI-compatible response or intermediate state responses.

## Usage

### Basic Request

```typescript
// Example POST request to the chat completions endpoint
const response = await fetch('/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    model: 'flow-MyCustomFlow',
    messages: [
      { role: 'user', content: 'Hello, how can you help me today?' }
    ],
    temperature: 0.7
  })
});

const result = await response.json();
```

### Streaming Request

```typescript
// Example streaming request
const response = await fetch('/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    model: 'flow-MyCustomFlow',
    messages: [
      { role: 'user', content: 'Write a story about a space adventure.' }
    ],
    stream: true,
    temperature: 0.7
  })
});

// Process the streaming response
const reader = response.body.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  
  const chunk = decoder.decode(value);
  // Process each SSE chunk
  // Format: data: {...}\n\n
}
```

### Simple GET Request

```typescript
// Example GET request (simplified interface)
const response = await fetch('/v1/chat/completions?model=flow-MyCustomFlow&message=Hello&temperature=0.7');
const result = await response.json();
```

## Calling a saved model directly

`model: "model-<name>"` sends the messages straight to one saved model, without
a flow. FLUJO looks the name up the same way every time:

1. the model's **display name** (for example `model-Video Reviewer`);
2. if no display name matches, its **technical name** (for example
   `model-google/gemini-4-argon`).

Upper and lower case do not matter. The model's `id` is not used here. Two
models may have the same display name; the second one is called with `-2` at the
end (`model-Video Reviewer-2`). `GET /v1/models` lists that name. Agents with equal names work the same way
(`flow-<name>-2`). A name stays with its model or agent until that one is
renamed. When a
technical name belongs to more than one model, the call fails with
`model_ambiguous`; use the display name instead. An Antigravity model without
an API key runs on the Google sign-in of the computer running FLUJO, which
Google does not allow other apps to use: it is not listed, and `model-<name>`,
`policy/<name>` or a `flow-<name>` request without `metadata.flujo` that
reaches it answers status 403 with code `antigravity_sign_in_not_for_outside_apps`
([details](../../../../../docs/features/models/antigravity-runtime.md#staying-within-googles-terms)).
`metadata.flujo` is a label FLUJO trusts, not a check: FLUJO ignores it when a
web page of another site sends it, but cannot tell a program on this computer
that sends it on purpose from its own chat. Such a program would run on the
Google sign-in, which Google's terms do not allow.
`GET /v1/models` lists the
names you can use.

## Request Format

### POST Request

```typescript
interface ChatCompletionRequest {
  model: string;           // Required: Format 'flow-[FlowName]'
  messages: Array<{        // Required: Array of message objects
    role: string;          // 'user', 'assistant', or 'system'
    content: string;       // The message content
    name?: string;         // Optional: Name of the sender
  }>;
  stream?: boolean;        // Optional: Whether to stream the response
  temperature?: number;    // Optional: Controls randomness (0-1)
  max_tokens?: number;     // Optional: Maximum tokens to generate
  top_p?: number;          // Optional: Controls diversity via nucleus sampling
  frequency_penalty?: number; // Optional: Reduces repetition of token sequences
    presence_penalty?: number;  // Optional: Reduces repetition of topics
    user?: string;           // Optional: User identifier
    metadata?: {           // Optional: For Flujo-specific features
      flujo?: "true";        // Indicates an internal call from the Flujo UI; ignored from a web page of another site
      conversationId?: string; // ID for resuming or continuing a conversation state
      requireApproval?: "true" | "false"; // Ask a person before every tool, or never. Left out: as the chat is set
      approvalLevel?: "matters"; // With requireApproval "true": ask only when it matters
      flujodebug?: "true";    // If true, enables step-by-step debugging mode
    };
}
```

### GET Request

The GET endpoint accepts the following query parameters:

- `model`: The flow model to use (format: 'flow-[FlowName]')
- `message`: The user message content
- `stream`: Whether to stream the response ('true' or 'false')
- `temperature`: Controls randomness (0-1)
- `max_tokens`: Maximum tokens to generate

## Response Format

### Standard Response

```typescript
interface ChatCompletionResponse {
  id: string;              // Response identifier
  object: "chat.completion";
  created: number;         // Unix timestamp
  model: string;           // The model used
  choices: Array<{
    index: number;
    message: {
      role: string;        // 'assistant'
      content: string;     // The generated response
    };
    finish_reason: string; // Reason for finishing ('stop', 'length', etc.)
  }>;
  usage: {
    prompt_tokens: number; // Number of tokens in the prompt
    completion_tokens: number; // Number of tokens in the completion
    total_tokens: number;  // Total tokens used
  };
  conversation_id?: string; // The conversation that answered (flows only; also in the X-Flujo-Conversation-Id header)

  // --- Non-standard fields returned for internal (flujo=true) calls ---
  messages?: Array<any>; // Full message history (including timestamps) from SharedState
  status?: 'running' | 'awaiting_tool_approval' | 'paused_debug' | 'completed' | 'error'; // Current execution status
  pendingToolCalls?: Array<any>; // Tool calls awaiting approval (if status='awaiting_tool_approval')
  debugState?: any; // Full SharedState object when paused for debugging (if status='paused_debug')
}
```

**Note:** The non-standard fields (`messages`, `status`, `pendingToolCalls`, `debugState`) are only returned when the `metadata.flujo` flag is set to `"true"` in the request. These are used by the Flujo frontend to manage the chat UI and state. External applications should primarily rely on the standard OpenAI fields (`id`, `choices`, `created`, `model`, `object`, `usage`).

### Which conversation answered

A flow request without `metadata.conversationId` starts a new conversation, and
FLUJO chooses its id. Every flow answer names its conversation, streamed or not:

- the `X-Flujo-Conversation-Id` response header (a website that may use
  FLUJO can read it too);
- `conversation_id` in the JSON answer, or on the first chunk of a streamed
  answer, next to `id`, `object` and `choices`.

Send that id as `metadata.conversationId` to continue the same conversation. An
id you chose yourself that a header cannot carry (for example one with spaces)
is left out of the header, but still arrives in the body. `model-<name>` and
`policy/<name>` answers keep no conversation, so they name none.

### Streaming Response

Streaming responses use Server-Sent Events (SSE) format with the following structure:

```
data: {
  "id": "chatcmpl-123",
  "object": "chat.completion.chunk",
  "created": 1677858242,
  "model": "flow-MyCustomFlow",
  "choices": [{
    "index": 0,
    "delta": {
      "role": "assistant"
    },
    "finish_reason": null
  }],
  "conversation_id": "7f6c2b1e-3f4a-4c2d-9a51-0d6e8b2c4f10"
}

data: {
  "id": "chatcmpl-123",
  "object": "chat.completion.chunk",
  "created": 1677858242,
  "model": "flow-MyCustomFlow",
  "choices": [{
    "index": 0,
    "delta": {
      "content": "Hello"
    },
    "finish_reason": null
  }]
}

data: {
  "id": "chatcmpl-123",
  "object": "chat.completion.chunk",
  "created": 1677858242,
  "model": "flow-MyCustomFlow",
  "choices": [{
    "index": 0,
    "delta": {
      "content": " world"
    },
    "finish_reason": null
  }]
}

data: {
  "id": "chatcmpl-123",
  "object": "chat.completion.chunk",
  "created": 1677858242,
  "model": "flow-MyCustomFlow",
  "choices": [{
    "index": 0,
    "delta": {},
    "finish_reason": "stop"
  }],
  "usage": {
    "prompt_tokens": 10,
    "completion_tokens": 20,
    "total_tokens": 30
  }
}

data: [DONE]
```

## Conversations From Other Chat Apps

Apps such as Open WebUI and Msty keep the chat themselves. Each message arrives with the whole history and no conversation id. FLUJO recognizes that history and continues the same conversation, so one chat in the app is one conversation in FLUJO. The app needs no setup.

- After each finished reply, FLUJO stores a fingerprint of the chat so far. It holds only a hash and ids, never the text.
- A request continues a conversation only when its history matches and the conversation has not moved on since.
- Otherwise, for example after regenerating a reply or editing an earlier message, the request starts a new conversation from the history it sent. Existing conversations are never overwritten.
- An app that shortens the history it sends will not match. Such a client can pass `metadata.conversationId` to pick the conversation itself.

Requests that pass `metadata.conversationId` skip this matching entirely.

## Error Handling

The API returns appropriate HTTP status codes and error messages:

- `400 Bad Request`: Invalid request format or parameters, a flow that does not exist, or a model whose address leads back to this FLUJO in a circle
- `404 Not Found`: Requested model not found
- `429 Too Many Requests`: Rate limit exceeded
- `500 Internal Server Error`: Server-side error

Error response format:

```typescript
interface ErrorResponse {
  error: {
    message: string;       // Human-readable error message
    type: string;          // Error type (e.g., 'invalid_request_error')
    code: string;          // Error code (e.g., 'invalid_model')
    param?: string;        // Parameter that caused the error (if applicable)
    status?: number;       // HTTP status, also in a stream, where the answer itself was already 200
    transient?: boolean;   // Whether asking again can help
    details?: any;         // Additional error details (if available)
  };
}
```

## Rate Limiting

The API implements a simple rate limiting mechanism:

- Default limit: 60 requests per minute per IP address
- Rate limit window: 1 minute (resets at minute boundaries)
- Rate limit exceeded response: 429 status code with error message

## Debugging

The module uses the application's logging system for detailed logging:

```typescript
import { createLogger } from '@/utils/logger';

const log = createLogger('app/v1/chat/completions/component');
```

Log levels used:
- `debug`: Detailed information for debugging
- `info`: General operational information
- `warn`: Warning conditions
- `error`: Error conditions

## Best Practices

1. **Use POST for Complex Requests**: While GET is supported for simple queries, POST is recommended for complex requests with multiple messages or special parameters.

2. **Handle Rate Limits**: Implement exponential backoff and retry logic for rate-limited requests.

3. **Validate Model Format**: Ensure the model parameter follows the `flow-[FlowName]` format.

4. **Implement Proper Error Handling**: Check for error responses and handle them appropriately.

5. **Monitor Token Usage**: Keep track of token usage to optimize requests and manage costs.

6. **Use Streaming for Long Responses**: For long responses, use streaming to provide a better user experience.

7. **Include Appropriate Temperature**: Adjust the temperature parameter based on the desired creativity vs. determinism of responses.
