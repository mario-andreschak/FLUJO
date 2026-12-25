# The hint of a button lets clicks through to what it lies on

A hint opens below its button, or above it where the window ends. There it lies
on other buttons or on the message box and caught the clicks: "Run options" did
nothing on a narrow screen until the mouse moved away. Give the `Tooltip` of a
button `disableInteractive`. `CutText` does so by itself inside a button.

Enforced by:
- `__tests__/frontend/components/uiFoundation.test.tsx`
- `__tests__/frontend/chat/talk/places.test.tsx`
