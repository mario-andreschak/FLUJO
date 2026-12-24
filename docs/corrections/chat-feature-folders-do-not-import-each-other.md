# Chat feature folders do not import one another

The new chat page keeps requests, state, reading, writing, the list, details and
setup in separate owners. A feature reads shared page state through `store`;
server contracts may be imported from `api` as types. The `api` folder knows
only the server and shared contracts, and `store` is the only folder that uses
the page API.

Enforced by:
- `flujo/chat-folder-imports`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
