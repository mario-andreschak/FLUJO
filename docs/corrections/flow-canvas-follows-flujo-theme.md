# Flow canvases follow FLUJO's light or dark choice, not the computer's

xyflow 13 colours every canvas from the computer's light/dark setting unless a
canvas forces a mode, so a light FLUJO on a dark computer showed a dark agent
builder. `src/app/globals.css` lets every canvas that forces no mode inherit
the scheme FLUJO sets on the page root.

Enforced by:
- `__tests__/frontend/flowCanvasColorScheme.test.ts`
- `src/app/globals.css`
