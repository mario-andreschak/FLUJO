# A window gives the page back the moment it closes

MUI hides the page from screen readers while a window or a sheet is open, and by itself takes that back only at the end
of the closing animation. A window that closes before it was ever drawn has no such end: in the tour on a phone, a quick
"Next" left the whole page hidden. The theme therefore lets every window and sheet close for screen readers at once.

Enforced by:
- `__tests__/frontend/components/uiFoundation.test.tsx`
- `windowDefaults` in `src/frontend/components/ui/ModalRoot.tsx`
