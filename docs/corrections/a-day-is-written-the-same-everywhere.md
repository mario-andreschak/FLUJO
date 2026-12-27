# A day is written the same everywhere

One page said "Dec 24, 2026", the next "24/12/2026" and a third "2026-12-24". Use `formatDay`, `formatDayAndTime` or
`formatNearTime` of the language; the year stands there only where it is another one.

Enforced by:
- lint rule `flujo/date-time-through-helper`
- `__tests__/i18n.test.ts`
