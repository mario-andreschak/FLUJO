# An app that no chat uses holds no chat up

Every step of a chat with the app FLUJO asks for the skills of all apps. An app that is
updated, does not start or hangs is left out of that list and goes on starting beside it;
its skills are in the next list. Ask only apps that answer now (`answersNow` in
`src/backend/services/mcp/standaloneSkillPages.ts`), and never let the error of one app
hide the skills of the others.

Enforced by:
- `__tests__/mcp/flujoSkillsCatalogRoute.test.ts`
