# Communication between agents in one family

A running agent can send instructions to its child agents, a child can send progress, questions, or replies to its parent, and children of the same parent (helpers included) can talk to each other. An agent can also message its whole family at once. The communication tools are available automatically to orchestrators, subflows and helpers. No experimental setting or communication flag is required.

Configure a Subflow node with the child flow and connect it to the calling process. The model receives `call_subflow_*`, `start_subflow_*`, and graph handoff tools for that target. There is no invocation-mode toggle to set, and older experimental switches are ignored. The suffix comes from the target's name; use the actual tool name offered to the model.

## Choose how the parent waits

A direct Subflow node, a synchronous handoff, and `call_subflow_*` wait for the child to return. The child can queue a message for the parent, but the parent cannot answer while it is waiting inside that synchronous call. Discovery and send receipts report `replyAvailability: "after_child_returns"`; trying to wait for that parent returns an explanation instead of deadlocking.

For an ongoing exchange, use `start_subflow_*`. It starts the child in the background and immediately returns a task handle with `taskId`, `childConversationId`, and `parentConversationId`. The parent can keep working, send a follow-up instruction, and use `subflow_wait` to wait for a reply. If the parent tries to finish while its background children are still working, FLUJO keeps it available and brings their next message or result back to the model automatically. This avoids needing a special orchestration prompt just to receive replies.

Background children never get "limit reached" (#1706). When as many already work as there are places (it grows with the computer; Settings → Running and limits), a new one waits for a free place: its task status is still `working` and its `statusMessage` (and `subflow_list`) says "waiting for a free place". It starts by itself when a place frees, and the chat with the fewest running children goes first. A background child has no fixed time limit any more: one that shows no progress for 20 minutes (Settings) is continued once, and if it stalls again it ends as `failed` with a message that says so. Time spent waiting for a person never counts.

## Tools

| Tool | Arguments | Purpose |
| --- | --- | --- |
| `call_subflow_*` | `task`: task text; optional `checklist`, `todoItem` | Run a configured child inline and return its result. |
| `start_subflow_*` | `task`: task text, required when the target requires an explicit task; optional `checklist`, `todoItem` | Start a configured child in the background. |
| `subflow_list` | `{}` | Discover your family: the parent, your children and your siblings (other children of your parent, helpers included), their names, conversation IDs, task IDs where available, status, and whether your last message to each reached it (`lastMessage`). |
| `subflow_send_message` | `target`, `message` | Queue an instruction, progress update, question, or reply for one family member, or for everyone with `"family"`. `message` must be nonempty and at most 32,000 characters. |
| `subflow_wait` | Optional `target`, optional `timeoutMs` | Wait for incoming input or a selected child's terminal status. The default wait is 30,000 ms; the supported range is 0–60,000 ms. |
| `subflow_task_get` | `taskId` | Read a background task's status and terminal result. |
| `subflow_task_cancel` | `taskId` | Cancel a background task. |

For `subflow_send_message` and `subflow_wait`, `target` is `"parent"`, or a child or sibling by name (as `subflow_list` shows it), conversation ID or task ID. Two members with the same name are told apart by ID. Recipients must belong to the caller's family (parent, children, siblings) in the same workspace. `subflow_send_message` also takes `"family"`: the message goes to every running member of the family, each gets its own receipt, and a member named with `@name` in the text sees "mentioning you" in the message header. Omitting `target` from `subflow_wait` watches incoming messages and child status; `timeoutMs: 0` checks without waiting. A child or helper with no children of its own still waits for messages while its parent or a sibling runs; it answers `no_children` at once only when no one in its family is left who could write.

## Example exchange

1. The parent calls its offered `start_subflow_research` tool with `{"task":"Check the migration and report any blockers."}` and keeps the returned child ID.
2. The parent calls `subflow_send_message` with `{"target":"<childConversationId>","message":"Also check whether existing workspaces need a backup."}`.
3. The child calls `subflow_send_message` with `{"target":"parent","message":"The migration needs a backup. Should I also check rollback instructions?"}`.
4. The parent uses `subflow_wait`, reads the child's message on its next model turn, and sends its answer to the same child.
5. The child finishes. Its completion notice is queued for an active parent; the parent can also inspect the task with `subflow_task_get` before writing its final answer.

## Handing down a to-do list

`start_subflow_*`, `call_subflow_*` and helpers take an optional `checklist`: short to-do items for the child. The child's `todo` list starts with them, and every step of the child offers `todo` and shows the list, also without the step's `enableTodoTool`. One item of the parent's own `todo` list follows the child: the item named by `todoItem` (its text or its number), or a new item for the child; from then on the parent's steps offer `todo` and show its list as well. The parent's list shows the child's progress on it ("Research the market (2 of 4 done by researcher)" to the parent agent, and "Research the market" with "researcher: 2 of 4 done" in **Details → Progress**), and the item is ticked once the child finished everything. Items the child leaves open come back with its result: "Unfinished checklist items: …" in the background result, and `unfinishedChecklist` in a `call_subflow_*` answer.

## Delivery and conversation display

A successful send returns `status: "queued"` and `delivery: "next_safe_boundary"`. This means the runtime accepted the message for the next safe model boundary. It does **not** mean the recipient has already read or answered it. Once the recipient took the message into its conversation, the sender's `subflow_list` shows `lastMessage.status: "delivered"` with the time for that agent; a message to an agent that ended before reading it shows `"not_delivered"`. A child's task record keeps its latest receipts (`messageReceipts`). A paused recipient must resume before it can process the message. `subflow_wait` reports incoming input without consuming it; the execution loop adds it to the conversation after the tool returns.

Agent messages are shown as **Message from _sender_**, and completion notices as **Result from _sender_**, in both the normal chat and the expanded conversation-chain preview. Every child's final answer reaches its parent this way when the child ends, helpers included. The sender's conversation ID is used if no name is available. Nested subflow and lane attribution remain visible. Model input also contains a textual sender header, so the delivery is not presented as a new instruction from the human user.

A child or sibling that has ended goes on with a message it gets. The send returns `delivery: "starts_again"`, `subflow_list` shows the agent as `working`, `subflow_wait` waits for it, and its answer arrives in the sender's chat as a **Result from** message, also when the sender has ended meanwhile. Such a message is on the disk before the tool answers, so it also survives a restart of FLUJO ([Sending a message](architecture/chat-sending.md)). An agent that was stopped stays stopped, and a parent that ended is not started by its child: both return an error.

A wait timeout is not a reply: continue independent work, wait again, or inspect the task status. Task records are persisted; a message to an agent that is running is handled by the active runtime, so its queue receipt is not a guarantee of delivery after the process exits.

See [Flows](features/flows/README.md) for creating and running a flow.
