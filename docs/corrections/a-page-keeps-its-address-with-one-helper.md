# A page keeps its address with one helper

Three pages with details beside their list each wrote the browser's history by
hand, and each had its own mistake: "Back" left the page, or closing the details
led to the thing that had just been removed. What a page has open is changed
through `usePageAddress`: `open` for what "Back" closes again, `exchange` for
another one in its place, `close` for the way back. An answer that comes after the
person went to another page changes nothing there.

Enforced by:
- `usePageAddress` in `src/frontend/hooks/usePageAddress.ts`
- `__tests__/frontend/hooks/usePageAddress.test.tsx`
- `__tests__/frontend/components/Fleet/MachinesPage.test.tsx`
