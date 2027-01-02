# Names side by side become one choice field where they have no room, and nobody has to scroll a row sideways to find the rest

The big buttons of a guided window for the parts of an automation were wider
than the window on a phone and in a narrow browser, so half of them stood
outside of what one could see. `useRowOrField` measures the row and the room it
has. Tabs and guided windows both use it, and so does every new row of names.
What is measured lives in a component that stands inside the window: the content
of a window comes into the page one step after the window itself.

Enforced by:
- `__tests__/frontend/setup/setupWindow.test.tsx`
- `__tests__/frontend/components/uiParts.test.tsx`

Verified by:
- `e2e/features/automations.spec.mjs`
