# Controls do not float over page content

Fixed and sticky controls could cover text or other controls at small window
sizes. Page actions now stay in the page layout. A fixed or sticky control must
use a shared shell that reserves the space it needs.

Enforced by:
- `flujo/no-floating-over-content`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
