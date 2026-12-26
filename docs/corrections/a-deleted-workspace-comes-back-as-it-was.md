# A deleted workspace comes back as it was

Deleting a workspace asked a question, took the files for good and left other
windows alone with errors. It works like every other delete: at once, never
refused because something in it runs or holds a file, with "Undo" and 30 days
under "Recently deleted". The chats that worked go on afterwards. A window that
still shows it says what happened and offers to bring it back; it never changes
to another workspace by itself. One that an earlier FLUJO had open again is never
removed, and nothing new is put into the folder of a deleted one.

Enforced by:
- `__tests__/workspace/deletedWorkspace.test.ts`
- `__tests__/encryption/credentialTransfer.test.ts`
- `__tests__/frontend/components/access/accessEnded.test.tsx`
- `__tests__/frontend/components/WorkspaceBootstrap.test.tsx`
- `__tests__/frontend/components/WorkspaceMenu.test.tsx`

Verified by:
- `__tests__/enduringAgents/personaRecoveryRestore.test.ts`
