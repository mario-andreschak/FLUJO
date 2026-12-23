# A stored chat file that can run scripts is downloaded, never opened as a FLUJO page

A model or tool can save a web page or an SVG picture. Opened from FLUJO's own
address, its scripts could use FLUJO as the signed-in person (#1970). Routes that
send stored files build their headers with `storedFileHeaders(mimeType, name)`
from `@/shared/contentDisposition`; pictures, PDF and text still open in place.

Enforced by:
- `__tests__/shared/contentDisposition.test.ts`
- `__tests__/chat/personaResourceRoutes.test.ts`
- `__tests__/chat/modelTurnArchiveReadRoutes.test.ts`
