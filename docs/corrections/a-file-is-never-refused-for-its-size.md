# A file, text or list is never refused or cut because of its size

A file goes to FLUJO in parts and only the free disk space limits it. A long
text is kept whole and passed as an address plus its first part. A long list is
read to its end or handed out page by page.

Enforced by:
- `__tests__/api/uploadsRoute.test.ts`, `__tests__/api/chatAttachmentsRoute.test.ts`
- `__tests__/flow/storedResultSearch.test.ts`, `__tests__/flow/mcpResourceTools.test.ts`, `__tests__/mcp/mcpSkillTools.test.ts`
- `__tests__/packages/importManifest.test.ts`
