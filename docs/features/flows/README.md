# Flow node types

FlowBuilder flows follow execution edges between steps. App and resource connections supply tools or data to those steps. Use this reference to choose the node type that best fits each purpose.

| Node type | Purpose | Reference |
|---|---|---|
| Start | Defines where a flow begins. | — |
| Process | Sends conversation context to a model. | [What FLUJO tells the AI](./system-prompt.md) |
| MCP | Connects an MCP server's tools to an AI step. | [Connected apps](../mcp/overview.md) |
| Resource | Shares a temporary result within a run or reads a resource exposed by an MCP server. | — |
| Subflow | Runs another flow as a child step. | — |
| Static | Injects authored messages or synthetic tool exchanges into a conversation. | [Static node](./static-node.md) |
| Human step | Waits until a person approves, fills in answers or edits a result. | [Human step](./human-step.md) |
| Finish | Ends a flow and returns its result. | — |
| Signal | Emits a notification that can activate another automation. | — |
| Trigger | Starts a flow on a configured schedule or event. | [Running agents](running-flows.md) |

More node references will be added here as they become available.

## Check a message before any model sees it

Open an edge that leaves a Start or a Static node and turn on **Conditional edge**. The flow takes the first edge whose condition matches. An edge without a condition is the fallback. If nothing matches and there is no fallback, the run ends without calling a model.

To answer certain questions with a fixed text, connect Start to a Static node that holds the text, put the condition on that edge, and connect Start to your Process step with a plain edge. A matching message never reaches the model.

| Edge leaves | Message tested by default |
|---|---|
| Start | The last user message |
| Static | The last message, which is this node's own result if it produced one |
| Process | The step's last reply |

A condition can also test a run variable rather than a message. Choose **Run variable** and name it, with a dotted path to read into a captured JSON result, such as `status.items.0.code`. The comparisons **Greater than**, **At least**, **Less than**, **At most** and **Exists** are there for this. A variable that is missing never matches a comparison, even a negated one. See [branching on a tool result](./static-node.md#branch-on-a-tool-result).

A flow with a condition before its first Process step goes back to Start on every user turn, including follow-ups, edited messages and retries. This restarts the flow at its first step each turn, so use it for flows where that is what you want.

Keep these limits in mind:

- A condition reads the text of one message. It does not read attached files, and it does not understand meaning, so a reworded question can pass a word list.
- An earlier message stays in the conversation history. If a question was blocked, a later "answer my last question" passes the check and the model can still see the old text. Set the Process step to receive only the latest message if the model must never see earlier turns.
- A regular expression that does not compile never matches. The flow check warns about this. If a blocking condition relies on such a pattern, messages take the fallback route.

## Limit a flow to certain models

Anyone who points a client at FLUJO's address only sees FLUJO, not the model behind it. FLUJO offers three things for this.

**See what a flow can reach.** `GET /api/flow/{id}/models` lists the models a flow can send data to, through its steps, its subflows and the members of fallback policies. Each entry names the provider and the host of the base URL, with no credentials. If `complete` is `false`, a model or subflow could not be found, so the list may be too short.

**Limit a flow.** `allowedModels` is a list on the flow, in FlowSpec or through `PUT /api/flow/{id}`:

```json
{ "name": "Handles personal data", "allowedModels": ["Checked model"], "nodes": [], "edges": [] }
```

FLUJO checks the model against this list before a run starts and again before every model turn. No request goes out for anything else. A run that FLUJO can see will break does not start, and ends with `flow_invalid`. A model that only turns up later, for example because someone changes a step while a conversation is open, ends the run with `model_not_allowed`.

- A fallback policy is allowed only if every member is on the list.
- A subflow is held to its own list and its parent's. It cannot widen the limit.
- An empty list allows no model at all. A flow without the list has no limit.
- There is no editor for the list yet. The Flow Builder keeps it when it saves.

**See what a run used.** A `/v1/chat/completions` response for a flow includes `flujo_models`, the ids of every model this turn sent a request to or tried to. The streamed form does not include it.

The list limits which FLUJO models are used. It cannot see past a model entry: a router such as `openrouter/auto` picks a provider itself, so do not list one if the destination matters.

## A run that reaches Finish always answers

A model sometimes hands off to Finish after thinking only, without writing an answer. FLUJO then does not reply with empty text. In this order, it:

1. uses the answer when the model put it into the hand-off call itself,
2. asks the same step once more for its answer as plain text. That step offers none of its tools, only `read_resource` when the conversation points at a stored result. The person's chat shows just the answer,
3. if the model still writes nothing, replies "The model finished without writing an answer. Please ask again." The chat shows the same note under the empty message, and the `/v1/chat/completions` response has `flujo_no_answer: true`, also in its streamed form.

This costs one extra model request, and only for a hand-off to Finish without an answer. Some models answer with an empty reply instead. FLUJO retries that as it does for any model call, then reports an error.

## A step can only use the tools it offers

A Process step offers the model the tools of its connected apps, its routes to other steps, and any built-in tools switched on for that step. FLUJO checks that same list again when the model calls a tool. A call to anything else returns an error to the model and does not run, including a tool that an earlier step of the same run was allowed to use.

In a saved chat, every step offers `read_resource` and `list_mcp_resources` from its first turn, so it can read results and earlier turns FLUJO has stored. Offering them from the start keeps the tool list the same for the whole chat: a changed list would make Claude, Codex and Antigravity start a new session and send the whole conversation again. A run without a saved chat offers them once a step has offered tools or the conversation refers to a stored result, and a step with tool-free routing never does. These two tools are part of the offered list and can be called. `read_resource` can be called in any step, because FLUJO can offer it at the last moment when a conversation refers to a stored result.
