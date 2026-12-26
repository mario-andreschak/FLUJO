# A phone stays a phone when it is turned

An app that covered the page of a phone became a loose panel as soon as the
phone was turned, because only the width was asked. Whether something gets the
window to itself is asked with `useIsSmallWindow`
(`src/frontend/hooks/useIsSmallWindow.ts`): narrow or low, never width alone.

Enforced by:
- `__tests__/frontend/components/GlobalMcpAppsHost.test.tsx`
