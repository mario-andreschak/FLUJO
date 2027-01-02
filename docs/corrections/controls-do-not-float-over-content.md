# Controls do not float over page content

Controls fixed to the window covered text or other controls at small window
sizes. Page actions now stay in the page. A message with Undo uses `UndoToast`,
a side panel `Sheet` and a question `Question`; they are the only parts that
stand above a page by themselves. The view of an app does so only where somebody
put it into a window or made it large (`docs/architecture/app-views.md`).

The rule finds `position: 'fixed'` (also inside conditions and responsive
values) and the components `Fab` and `SpeedDial`. It does not look at
`sticky`: a sticky bar is fine when it keeps its own room in the page.

Enforced by:
- `flujo/no-floating-over-content`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
