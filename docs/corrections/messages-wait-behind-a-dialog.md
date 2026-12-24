# A message that stays on screen waits while a dialog is open

The note about the daily activity count stays for 20 seconds at the bottom of
the page. On a phone it covered the lower buttons of an open dialog, for example
"Configure manually" while connecting an app, and a tap did nothing. Such a
message now asks `useBehindDialog` in `src/frontend/hooks/useBehindDialog.ts`:
it goes away while a dialog is in front, and is shown again for its full time
when the dialog closes, so nobody misses it.

Enforced by:
- `__tests__/frontend/components/TelemetryNotice.test.tsx`
- `e2e/features-first-use/connect.spec.mjs`
