# The hints of the buttons around the message box let clicks through

The message box sits at the bottom edge of the window. A button's hint often has
no room there and lies on the button itself. It caught the clicks, so "Run
options" did nothing on a narrow screen until the mouse moved away. Give the
`Tooltip` of a button in or under the message box `disableInteractive`.

Enforced by:
- `__tests__/frontend/components/ChatInputMobile.test.tsx`
- `scripts/first-journey/chat-model-check.mjs`
