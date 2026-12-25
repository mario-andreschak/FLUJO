# A press counts for the button it began on

Lists and messages arrive a moment after the rest of a page and move what stands below them. When that happened
between press and release, the button slid away from under the pointer. The browser then sends the click to what the
old and the new place have in common, and the press did nothing. On December 25, 2026 this hit "Others may use it" on
the page of an app and "Select this folder" in the window that adds one.

`useMovedPresses` in `AppWrapper` gives such a click to the button it began on, on every page. Somebody who moves the
pointer away on purpose still presses nothing. A page needs no repair of its own for this.

Enforced by:
- `__tests__/frontend/hooks/useMovedPresses.test.tsx`

Verified by:
- `e2e/features/apps.spec.mjs` (the lists of an app arrive while the button is down)
