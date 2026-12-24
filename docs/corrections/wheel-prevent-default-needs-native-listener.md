# A wheel handler that stops the browser from scrolling is added with addEventListener and passive: false, not React's onWheel

React registers wheel handlers as passive, so `preventDefault()` inside
`onWheel` is ignored and the element scrolls anyway. A bar in the old chat
scrolled up and down inside itself and ended up half hidden (#1499).

Enforced by:
- `__tests__/frontend/components/Fleet/FleetPage.test.tsx`
- `zoomAround` in `src/frontend/components/Fleet/FleetMap.tsx`
