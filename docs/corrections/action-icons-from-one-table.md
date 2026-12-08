# Buttons for the same action show the same icon on every page, taken from the ActionIcon table

Pages used to pick their own icons, so one circular arrow meant "restart
server", "retry connection" and "refresh allowance", and delete had three
different trash cans (#1565). Icons for actions now come from `ActionIcon` in
`src/frontend/components/shared/actionIcons.ts`: Refresh loads the latest data
again, Retry tries a failed step or turn again, Resume continues something
that was paused or stopped, Restart restarts a server or process, Reset goes
back to the default, Reopen takes back a "done", Stop stops a run (and marks a
stopped one), Enable and Disable switch something on or off. A new action gets
its own row in that table.

Enforced by:
- `flujo/action-icons-from-table`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
