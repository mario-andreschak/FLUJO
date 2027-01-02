# What is pressed in a menu pulls nothing

The head of a window of a view and of a tile can be pulled, and its menu belongs
to it. A menu is drawn at the end of the page, but React still tells the head
what is pressed in it. So every press on an entry began to pull the window, which
took the pointer, and the entry was never chosen. Rows with played clicks were
green all the time.

`startPointerDrag` in `src/frontend/appViews/pulling.tsx` now leaves everything
alone that is not inside the pulled element. Whoever lets something be pulled in
another way asks the same: `event.currentTarget.contains(event.target)`.

Enforced by:
- `__tests__/chat/everydayViewsFurther.test.tsx`

Verified by:
- `e2e/features/app-views.spec.mjs` (entries of windows and of tiles are chosen with the mouse)
