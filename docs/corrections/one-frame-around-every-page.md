# One frame stands around every page

The app had a bar at the top, a second row of tabs, a menu for experiments, a
dock, and pages that calculated their height with the height of each of them.
Now the left column is the only frame. It is mounted once and stays when the
page changes, and no page has a bar of its own.

- A new place belongs into `src/frontend/components/ui/places.ts`.
- A page as high as the window uses `var(--page-height)`. What sticks at its top
  uses `var(--page-top)`. Both already count the lines above the page and docked
  apps.
- What concerns every page is a line in `above` of the frame in
  `src/frontend/components/AppWrapper.tsx`, not something that floats.
- What fills the window carries `data-fullscreen="true"`, which lifts it above
  the column.
- An app beside the page tells the frame the size it is drawn at, not the one it
  wished for. Its limits stand only in the style of `DevCanvasDock`.

Enforced by:
- `flujo/one-frame-around-pages`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/architecture/oneFrame.test.ts`
- `__tests__/frontend/components/FloatingMcpPanel.test.tsx`
- `e2e/features/app-frame.spec.mjs`
