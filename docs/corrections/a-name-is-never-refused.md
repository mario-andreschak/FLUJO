# A name is never refused, and takes two lines at most in a list

People call things as they like: with a slash, quotation marks, emoji or from
right to left, and as long as they want. Where a name also has to work in an
address, FLUJO makes an address of it and keeps the name beside it (`freeNames`
in `src/backend/services/mcp/appNames.ts`, `workspaceFolderName` for workspaces). When
something cannot be saved, the field itself says why.

In a list, `ItemRow` cuts a name after two lines and shows all of it on hover,
focus and touch. A row with a star uses `RowName`, any other place `CutText`.

Enforced by:
- `__tests__/mcp/mcpRestApi.test.ts`
- `__tests__/frontend/components/AppsPage/appsPage.test.tsx`
- `__tests__/frontend/components/uiParts.test.tsx`
