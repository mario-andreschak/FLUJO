# Keep work off the event loop: code that answers requests never starts a synchronous child process

Enforced by:
- `flujo/no-sync-child-process`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
