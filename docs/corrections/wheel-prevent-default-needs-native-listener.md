# A wheel handler that stops the browser from scrolling is added with addEventListener and passive: false, not React's onWheel

React registers wheel handlers as passive, so `preventDefault()` inside
`onWheel` is ignored and the element scrolls anyway. The model turn bar in the
chat history view scrolled up and down inside itself and ended up half hidden
(#1499).

Enforced by:
- `__tests__/frontend/components/ModelTurnTimeline.test.tsx`
- `revealHorizontally` in `src/frontend/components/Chat/ModelTurnTimeline.tsx`
