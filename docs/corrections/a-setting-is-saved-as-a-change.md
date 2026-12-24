# A setting is saved as a change

A page saved a setting as a whole copy of all settings, made when the person
clicked. When that save failed and was tried again seconds later, the old copy
took back whatever had been changed in between. `updateSettings` therefore
takes a function: it gets the settings saved by then and returns them with the
one change. A whole copy cannot be passed any more.

Enforced by:
- `__tests__/frontend/components/StorageContextDefaults.test.tsx`
- `updateSettings` in `src/frontend/contexts/StorageContext.tsx`
