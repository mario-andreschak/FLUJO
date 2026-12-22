# A tool check reports what really happened

The model card's tool check passes only after a real tool call came back with the
tool's result. It has no special case for any kind of model: it once passed Fleet
models without a call, which hid that tools did not work (#1975). For models that run
their own tool loop it checks the chat path and the path of an app that calls FLUJO,
and says which one failed. A fix for a failing check changes how tools work, never
the check or its warning.

Enforced by:
- `__tests__/model/testToolConnection.test.ts`
- `testModelToolConnection` in `src/backend/services/model/testToolConnection.ts`
