# Chat commands and dynamic tool parameters

Use `@current` for a value from the executing conversation. These commands do not
open an entity hitlist. The server resolves them before sending text to the model
or dispatching a fixed tool parameter.

| Command | Value |
| --- | --- |
| `@current.conversation.id` | This conversation's ID |
| `@current.flow.id` | This flow's ID |
| `@current.node.id` | The node consuming the reference |
| `@current.model.id` | That Process node's bound model |
| `@current.app.id` | The MCP app/server in this execution context |
| `@current.folder.id` | This flow's folder |
| `@current.date.id` | Current date on the executing server, `YYYY-MM-DD` |
| `@current.time.id` | Current time on the executing server, `HH:MM:SS` |

The supported fields are `.id`, `.name`, `.created`, and `.updated`. Names and
timestamps come from the referenced entity when available. Date/time timestamps
are the current clock time in milliseconds. If current context or a requested
field is unavailable, the command stays literal instead of disappearing. There
is no implicit current file; select a file explicitly. `@current.flows` is accepted
as an alias for `@current.flow`.

## Select a specific entity

In step instruction and tool parameter editors, `@conversation:`, `@flow:`, `@node:`,
`@model:`, and `@app:` (or a field suffix such as `@flow.name`) open their respective
pickers. Choose an item by name; the stored reference includes its stable ID. Selected
chips show the item's name; hover over a chip to see the stored reference. `@app:`
includes both MCP servers and discovered MCP UI apps. (In the chat message box, `@`
searches files in the chat's folder, chats, agents, apps, tools, resources, and global
variables by name and inserts text directly.)

Use `@conversation:budget`, `@flow:report`, `@file:README`, or `@folder:reports`
to search. `@@README` is the file/folder search shortcut. `@c:`, `@f:`, `@m:`, and
`@a:` remain supported as search shortcuts, and full command names take precedence.

Existing serialized references such as `@conversation.id`, `@flows[id].name`,
and `@file[path].updated` still resolve. Use `@current` in new flows to make
the distinction explicit. Current commands cannot contain a selected entity ID.

## Other references in the `@` picker

Typing `@` also searches the references available to the current editor. Selecting
one inserts its `${…}` expression. These are references, not extra named `@` commands.

| Reference | Stored form | Availability |
| --- | --- | --- |
| MCP tool | `${tool:SERVER__TOOL}` | Tools enabled on the connected MCP node |
| MCP resource | `${resource:SERVER__URI}` | Resources enabled on the connected MCP node |
| Global variable | `${global:NAME}` | Editors supplied with global variable names |
| Temporary run data | `${res:NAME}` | Prompt editors supplied with run resource names |

FLUJO fills in global variables only for what you or your agents send. Text that an
MCP App sends stays as written. So does text that another program or a linked machine
sends to your tool servers: a linked FLUJO fills in its own variables before it sends.
Protected local servers (isolated, or trusted by the owner) never get variables: write
the value itself.

Choosing a tool reference does not immediately execute the tool. Resource references
are expanded through the flow's resource resolver. Secret globals can fill fixed
tool parameters; their values are not expanded into model-visible prompts.

## Execution and hidden parameters

Ordinary chat messages use the same Process-node resolver. The model
receives resolved text; canonical conversation history retains the authored
reference. Static messages resolve when injected. Real Static calls also apply
server and node presets, with node values taking precedence.

Fixed parameters are removed from the model's tool schema and applied immediately
before dispatch. They override attempted model values and stay out of the
assistant tool-call history. An enabled empty-string preset is still fixed;
disable the preset to allow a model-selected test value.

These references provide context, not customer authorization. The existing
protected banking profile retains its separate authority restrictions.
`@_meta.fieldname` is a proposed follow-up for private run metadata; it is not
implemented by this change.
