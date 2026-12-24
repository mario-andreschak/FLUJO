# A message that stays on screen covers nothing a person uses

The note about the daily activity count stood for 20 seconds at the bottom of
the page. On a phone it covered the lower buttons of an open dialog, for example
"Configure manually" while connecting an app. On the new chat page it covered
the message box. A tap there did nothing.

- In the new frame (`AppFrame`) such a message has its own place between the frame
  and the page, like `StorageNotice`: the page gets smaller, nothing is covered,
  and it stays until it is closed.
- On a page with the old navigation it asks `useBehindDialog` in
  `src/frontend/hooks/useBehindDialog.ts`: it goes away while a dialog is in
  front, and is shown again for its full time when the dialog closes.

Enforced by:
- `__tests__/frontend/components/TelemetryNotice.test.tsx`
- `e2e/features-first-use/connect.spec.mjs`
- `e2e/features/first-visit.spec.mjs`
