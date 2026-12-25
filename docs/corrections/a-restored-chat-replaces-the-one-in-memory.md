# A restored chat replaces the one FLUJO still has in memory

A chat that was just renamed was still open in memory. The restore saved the older one from the backup, but FLUJO went
on showing the newer one and would have saved it over the restored chat with the next change.
`restoreConversationFile` saves the chat and lets go of the one in memory, while nothing else changes it. A chat that is
being answered keeps going, and the restored one is added beside it. The restore takes the chat's place in line in the
same moment it looks whether somebody answers it, so a message sent meanwhile is answered in the restored chat.

Enforced by:
- `__tests__/settings/backupRestoreRoutes.test.ts`

Verified by:
- `scripts/operator-runbook.mjs` (restores right after a change, without a restart in between)
