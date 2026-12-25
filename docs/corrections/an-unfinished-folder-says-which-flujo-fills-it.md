# A folder that counts only once it is complete says which FLUJO fills it, so a killed FLUJO leaves none behind

A FLUJO killed while it copied a sign-in or restored a workspace left
`.credential-transfer-…` and `.worker-restore-…` folders forever; the first kind
holds encrypted copies of keys. Such a folder is made with
`createUnfinishedFolder`, which writes the number of the process into its name.
`sweepUnfinishedFolders` looks at the start and every hour, and removes a folder
only when no living FLUJO fills it. A process number alone proves nothing: after
a restart of the computer another program can have it, and in a container FLUJO
always has the same one.

Enforced by:
- `__tests__/workspace/unfinishedFolders.test.ts`
- `__tests__/encryption/credentialTransfer.test.ts` (a killed FLUJO, and a second one at work)
