# Text in a small form survives Escape

Escape in "Add task" threw the text away and closed the page behind it as well.

A small form inside a panel closes with `closeOnEscape`, which stops at the form. What a person writes there is kept with
`useKeptHere` until it was sent: after Escape, after a look at another page and after a reload.

Enforced by:
- `src/frontend/hooks/useKeptHere.ts` and `src/frontend/utils/closeOnEscape.ts`
- `__tests__/frontend/components/UltrateamTeamView.test.tsx` (closes only the small form with Escape)
